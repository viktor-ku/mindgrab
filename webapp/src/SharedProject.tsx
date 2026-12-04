import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { makeEventListener } from "@solid-primitives/event-listener";
import { debounce } from "@solid-primitives/scheduled";
import {
  createMutation,
  createQueries,
  createQuery,
} from "@tanstack/solid-query";
import { type HistoryState, useRouter } from "@tanstack/solid-router";
import {
  cachedData,
  QUICK_RETRIES,
  queryClient,
  saveRetryDelay,
} from "./query-client";
import { Node } from "./App";
import { track } from "./analytics";
import {
  ArrowLeftIcon,
  BrandMark,
  FitMapIcon,
  MinusIcon,
  OpenMapIcon,
  OutlineIcon,
  PlusIcon,
} from "./icons";
import { decodeBase64 } from "./loro-api";
import {
  layoutMindMap,
  NODE_MIN_HEIGHT,
  nodeDetails,
  visibleMindMap,
} from "./mind-map";
import type { MindMapNode, NodeSize } from "./mind-map";
import { MapLinks } from "./MapLinks";
import {
  type MapIdeaLook,
  type MapShape,
  mapIdeaCue,
  mapShape,
} from "./map-thumb";
import { NoteHeading, NoteView } from "./NotesPanel";
import { Outline } from "./Outline";
import { createPresence } from "./presence";
import {
  openProjectDocument,
  type ProjectDocument,
  readProject,
} from "./project-document";
import { createReplaceableProjectView } from "./project-view";
import {
  fetchSharedMaps,
  fetchSharedProject,
  type SharedMap,
  SharedProjectError,
  sharedProjectSocket,
} from "./shared-project";
import { readSharedEntry } from "./shared-trail";
import { type SideTab, SidePanel } from "./SidePanel";
import { panelEdges, panelInsets } from "./view-insets";
import { press } from "./press";
import { MOD_LABEL } from "./ShortcutsSettings";

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 2.5;

// A shared map read through its own link, drawn small on a map idea.
async function sharedMapShape(token: string, signal: AbortSignal) {
  const data = await fetchSharedProject(token, signal);
  const doc = openProjectDocument(data.projectId, [decodeBase64(data.data)]);
  try {
    const state = readProject(doc);
    return state.status === "ready" ? mapShape(state.view) : null;
  } finally {
    doc.destroy();
  }
}

// A read-only, live view of a project opened from its share link. It keeps
// the document in memory only: nothing touches the viewer's own projects, and
// local changes are impossible because nothing here dispatches commands.
// The most linked maps a shared view draws the shape of.
const MAX_DRAWN_MAPS = 24;

export function SharedProject(props: { token: string }) {
  const router = useRouter();
  // The shared maps opened on the way here, and how this map looked when it
  // was left for a linked one. Each link opens its own history entry, so
  // this view starts afresh for each and reads its entry once.
  const entry = readSharedEntry(router.history.location.state);
  const trail = entry.sharedTrail;
  const [doc, setDoc] = createSignal<ProjectDocument>();
  // Revoked links stay revoked for this page; a new link is a new URL.
  const [revoked, setRevoked] = createSignal(false);
  // Assume a live socket until one closes, so the first load does not poll.
  const [live, setLive] = createSignal(true);
  const [broken, setBroken] = createSignal(false);

  // The query dedupes and cancels overlapping loads. While the socket is down
  // it polls, which both catches up on edits and notices a revoked link.
  const snapshot = createQuery(() => ({
    queryKey: ["shared-project", props.token],
    queryFn: ({ signal }) => fetchSharedProject(props.token, signal),
    enabled: !revoked(),
    staleTime: 0,
    // Kept a while, so Back and the trail show the map just seen at once
    // while it is read again, instead of a blank page.
    gcTime: 5 * 60_000,
    structuralSharing: false,
    refetchInterval: live() ? false : 5000,
    // A busy server (429) or a dropped connection is worth another try; a
    // revoked link is not.
    retry: (failures, error) =>
      failures < QUICK_RETRIES &&
      error instanceof SharedProjectError &&
      error.kind === "retry",
    retryDelay: saveRetryDelay,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  }));
  const snapshotData = () =>
    cachedData<Awaited<ReturnType<typeof fetchSharedProject>>>(snapshot, [
      "shared-project",
      props.token,
    ]);
  const refetch = () => {
    if (!untrack(revoked)) void snapshot.refetch();
  };
  createEffect(() => {
    const error = snapshot.error;
    if (error instanceof SharedProjectError && error.kind === "missing")
      setRevoked(true);
  });

  // One view across revisions, so ideas that did not change keep their place
  // in the outline and on the map.
  const shown = createReplaceableProjectView();
  function replace(next?: ProjectDocument) {
    const previous = untrack(doc);
    // An idea or its Open map that the owner deleted takes the keys with
    // it: the map keeps them.
    const held = canvas?.contains(document.activeElement);
    shown.show(next);
    setDoc(next);
    if (previous && previous !== next) previous.destroy();
    if (held && next) keepFocus();
  }
  onCleanup(() => replace(undefined));

  // Show each newer committed revision. Viewers get the map without its edit
  // history, so revisions share none and each one replaces the document.
  let revision = -1n;
  // The revision on screen, so what depends on it is read again with it.
  const [shownRevision, setShownRevision] = createSignal<string>();
  createEffect(
    on(snapshotData, (data) => {
      if (!data || untrack(revoked)) return;
      const next = BigInt(data.revision);
      if (untrack(doc) && next <= revision) return;
      try {
        replace(openProjectDocument(data.projectId, [decodeBase64(data.data)]));
        revision = next;
        batch(() => {
          setShownRevision(data.revision);
          setBroken(false);
        });
      } catch {
        setBroken(true);
      }
    }),
  );
  // A revoked link stops showing the project, even in an open tab.
  createEffect(() => {
    if (revoked()) replace(undefined);
  });

  const status = () =>
    revoked()
      ? "missing"
      : doc()
        ? "ready"
        : snapshot.isError || broken()
          ? "error"
          : "loading";
  createEffect(
    on(
      () => status() === "ready",
      (ready) => ready && track("shared_project_viewed"),
      { defer: true },
    ),
  );

  // The socket only says when to refetch. Every successful fetch while it is
  // down (polling, focus, reconnect) opens it again.
  let socket: WebSocket | undefined;
  function closeSocket() {
    const current = socket;
    socket = undefined;
    current?.close();
  }
  onCleanup(closeSocket);
  createEffect(() => {
    void snapshot.dataUpdatedAt;
    if (revoked()) {
      closeSocket();
      return;
    }
    if (status() !== "ready" || socket) return;
    const current = sharedProjectSocket(props.token);
    socket = current;
    current.onopen = () => {
      setLive(true);
      // Catch up on changes made while disconnected.
      refetch();
    };
    current.onmessage = (event) => {
      try {
        const value = JSON.parse(String(event.data)) as { revision?: string };
        if (!value.revision || BigInt(value.revision) > revision) refetch();
      } catch {
        refetch();
      }
    };
    current.onclose = (event) => {
      if (socket !== current) return;
      socket = undefined;
      if (event.code === 1008) setRevoked(true);
      else setLive(false);
    };
  });

  const view = () => (doc() ? shown.view : undefined);
  const name = () => view()?.name() || "Shared map";
  createEffect(() => {
    document.title =
      status() === "ready" ? `${name()} · Mindgrab` : "Shared map · Mindgrab";
  });

  // The maps this map's ideas link to that viewers may open: the owner's
  // maps that are shared too. Asked again with each revision shown (the
  // links may have changed), every minute, and on focus and reconnect, so a
  // link the owner turns on or off shows without a reload. Every other linked
  // map shows as private.
  const linkedIds = () => view()?.maps() ?? [];
  type SharedAnswer = { asked: Set<string>; maps: SharedMap[] };
  const followableKey = () =>
    ["shared-maps", props.token, shownRevision(), linkedIds()] as const;
  const followable = createQuery(() => {
    const asked = linkedIds();
    return {
      queryKey: followableKey(),
      queryFn: async ({ signal }: { signal: AbortSignal }) => ({
        asked: new Set(asked),
        maps: await fetchSharedMaps(props.token, signal),
      }),
      enabled: !revoked() && asked.length > 0,
      // Starts from the latest answer for this link, so cards keep their
      // look while a newer one is read, or an empty one before the first.
      // It is never without an answer: reading none suspends the page, which
      // takes the map, and the keys on it, away while a lookup is retried.
      initialData: (): SharedAnswer =>
        (queryClient
          .getQueryCache()
          .findAll({ queryKey: ["shared-maps", props.token] })
          .filter((query) => query.state.data !== undefined)
          .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0]
          ?.state.data as SharedAnswer | undefined) ?? {
          asked: new Set<string>(),
          maps: [],
        },
      initialDataUpdatedAt: 0,
      refetchInterval: 60_000,
      retry: (failures: number, error: Error) =>
        failures < QUICK_RETRIES &&
        error instanceof SharedProjectError &&
        error.kind === "retry",
      // Quicker than a save's: a pressed Retry waits on these before it
      // says the check failed again.
      retryDelay: (attempt: number) => 500 * 2 ** Math.min(attempt, 2),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
  });
  // A failed lookup stays said, with its Retry, until one succeeds: a
  // lookup that never succeeded goes back to pending while it is retried,
  // which would take Retry, and the keys on it, away mid-check.
  const lookupFailed = createMemo<boolean>(
    (failed) =>
      followable.isError ||
      // The query's fields change one at a time: only a finished answer
      // clears it.
      (failed && (followable.isFetching || !followable.isSuccess)),
    false,
  );
  // When and where a pointer last went down, so a focus loss it caused
  // elsewhere is left be.
  let lastPointerDown = Number.NEGATIVE_INFINITY;
  let lastPointerTarget: Element | null = null;
  makeEventListener(
    window,
    "pointerdown",
    (e) => {
      lastPointerDown = performance.now();
      lastPointerTarget = e.target instanceof Element ? e.target : null;
    },
    { capture: true },
  );
  // A control that takes itself away (Retry once it worked, Open map when
  // Esc clears the selection, Expand) hands the keys to the map.
  const keepFocus = () => {
    const refocus = () => {
      if (document.activeElement === document.body)
        canvas.focus({ preventScroll: true });
    };
    // At once when the control has gone already, else once it has.
    queueMicrotask(refocus);
    requestAnimationFrame(refocus);
  };
  const answer = () => cachedData<SharedAnswer>(followable, followableKey());
  const followableMaps = createMemo(
    () => new Map((answer()?.maps ?? []).map((map) => [map.projectId, map])),
  );
  // Each followable map's shape, read through its own link, for the first
  // few: each read is a whole map. The rest, and a shape that can't be read,
  // show a faint stand-in beside the map's name.
  // The first ones as the map reads, top to bottom, so the stand-ins fall
  // on the last cards rather than wherever the server listed them.
  const drawn = createMemo(() => {
    const maps = followableMaps();
    const order: SharedMap[] = [];
    const seen = new Set<string>();
    const visit = (nodes: readonly MindMapNode[]) => {
      for (const node of nodes) {
        if (order.length >= MAX_DRAWN_MAPS) return;
        const id = view()?.map(node.id);
        const map = id ? maps.get(id) : undefined;
        if (map && !seen.has(map.projectId)) {
          seen.add(map.projectId);
          order.push(map);
        }
        visit(node.next ?? []);
      }
    };
    visit(view()?.forest() ?? []);
    return order;
  });
  const shapes = createQueries(() => ({
    queries: drawn().map((map) => ({
      queryKey: ["shared-map-shape", map.token],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        sharedMapShape(map.token, signal),
      enabled: !revoked(),
      // The owner may change a linked map while it is watched.
      refetchInterval: 120_000,
      refetchOnWindowFocus: true,
    })),
  }));
  const shapeOf = createMemo(() => {
    const byToken = new Map<string, MapShape>();
    drawn().forEach((map, index) => {
      const result = shapes[index];
      const shape =
        result && cachedData<MapShape>(result, ["shared-map-shape", map.token]);
      if (shape) byToken.set(map.token, shape);
    });
    return byToken;
  });
  function mapLook(id: string): MapIdeaLook | undefined {
    const map = view()?.map(id);
    if (!map) return;
    const followed = followableMaps().get(map);
    if (followed)
      return {
        kind: "ready",
        name: followed.name ?? "",
        shape: shapeOf().get(followed.token),
      };
    // A map the last answer covered and left out is private; one linked
    // since is not known until an answer covers it. A lookup that failed has
    // not said, and the toolbar offers to ask again.
    return answer()?.asked.has(map) ? { kind: "private" } : { kind: "loading" };
  }

  const forest = () => view()?.forest() ?? [];
  const details = createMemo(() => nodeDetails(forest()));
  const [collapsedIds, setCollapsedIds] = createSignal(
    new Set(entry.sharedLook?.collapsed),
  );
  const visibleForest = createMemo(() =>
    visibleMindMap(forest(), collapsedIds()),
  );
  function toggleCollapse(id: string) {
    setCollapsedIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    keepFocus();
  }

  // Node sizes arrive from ResizeObservers; publish them once per frame.
  const [nodeSizes, setNodeSizes] = createSignal(new Map<string, NodeSize>());
  const measured = new Map<string, NodeSize>();
  let sizeFrame: number | undefined;
  function measureNode(id: string, size: NodeSize) {
    measured.set(id, size);
    if (sizeFrame !== undefined) return;
    sizeFrame = requestAnimationFrame(() => {
      sizeFrame = undefined;
      setNodeSizes((current) => {
        let next = current;
        for (const [id, size] of measured) {
          const previous = current.get(id);
          if (
            previous?.width === size.width &&
            previous?.height === size.height
          )
            continue;
          if (next === current) next = new Map(current);
          next.set(id, size);
        }
        return next;
      });
      measured.clear();
    });
  }
  onCleanup(() => {
    if (sizeFrame !== undefined) cancelAnimationFrame(sizeFrame);
  });

  const layout = createMemo(() => layoutMindMap(visibleForest(), nodeSizes()));
  const positioned = createMemo(
    () => new Map(layout().nodes.map((node) => [node.id, node])),
  );
  const nodeIds = createMemo(() => layout().nodes.map((node) => node.id));
  const connections = createMemo(
    () =>
      new Map(
        layout().connections.map((connection) => [
          connection.to.id,
          connection,
        ]),
      ),
  );

  const [selectedId, setSelectedId] = createSignal<string>();
  // The side panel, as in the editor: the outline or the selected idea's
  // notes. Selecting an idea with notes opens it on its notes.
  const [sideTab, setSideTab] = createSignal<SideTab>();
  // The idea whose outline row is under the pointer, pointed out on the map.
  const [hintedId, setHintedId] = createSignal<string>();
  const sideOpen = () => sideTab() !== undefined;
  // The tab on screen: the last one open, kept while the panel slides out.
  const shownTab = createMemo<SideTab>((last) => sideTab() ?? last, "outline");
  const outlineOpen = () => sideTab() === "outline";
  // The panel stays while it slides out.
  const sidePanel = createPresence(sideOpen, {
    restoreFocus: () => canvas.focus({ preventScroll: true }),
  });
  const selectedNote = () => {
    const id = selectedId();
    return id && details().has(id) ? (view()?.note(id).trim() ?? "") : "";
  };
  function select(id?: string) {
    batch(() => {
      setSelectedId(id);
      if (selectedNote() && !sideOpen()) setSideTab("notes");
    });
  }
  // The map the selected idea links to, when viewers may open it.
  const selectedMap = () => {
    const id = selectedId();
    const map = id ? view()?.map(id) : undefined;
    return map ? followableMaps().get(map) : undefined;
  };
  // Ideas the owner deletes stop being selected.
  createEffect(() => {
    const id = selectedId();
    if (id && !details().has(id)) setSelectedId(undefined);
  });

  let canvas!: HTMLElement;
  const [left, setLeft] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [easing, setEasing] = createSignal(false);
  const [panning, setPanning] = createSignal(false);
  const stopEasing = debounce(() => setEasing(false), 160);
  function moveView(next: { left: number; top: number; zoom?: number }) {
    batch(() => {
      setEasing(true);
      setLeft(next.left);
      setTop(next.top);
      if (next.zoom !== undefined) setZoom(next.zoom);
    });
    stopEasing();
  }
  const viewOrigin = () => ({
    x: (layout().nodes[0]?.width ?? 0) / 2,
    y: NODE_MIN_HEIGHT / 2,
  });

  // Fit map and outline picks work in the room beside the open panel, as in
  // the editor.
  const viewInsets = () => panelInsets(canvas.clientWidth, sideOpen());
  // A panel that opens over the selected idea moves the map aside.
  createEffect(
    on(
      sideOpen,
      (open) => {
        const id = selectedId();
        const node = id ? positioned().get(id) : undefined;
        if (!open || !id || !node || canvas.clientWidth < 640) return;
        // Both from the canvas centre, where the map's origin sits.
        const right = left() + zoom() * (node.x + node.width - viewOrigin().x);
        const room =
          canvas.clientWidth / 2 - panelEdges(canvas.clientWidth, true).right;
        if (right > room) centerOn(id);
      },
      { defer: true },
    ),
  );
  // "Show on map" in the notes. On phones the panel covers the map, so it
  // closes first.
  // The idea, unfolded and centred beside the panel, as in the editor.
  function showOnMap(id: string) {
    if (canvas.clientWidth < 640) setSideTab(undefined);
    const next = new Set(collapsedIds());
    for (
      let parent = details().get(id)?.parent;
      parent;
      parent = details().get(parent)?.parent
    )
      next.delete(parent);
    if (next.size !== collapsedIds().size) setCollapsedIds(next);
    queueMicrotask(() => centerOn(id));
  }
  function fitMap() {
    const nodes = layout().nodes;
    if (!nodes.length) return;
    const insets = viewInsets();
    const bounds = {
      minX: Math.min(...nodes.map((node) => node.x)),
      minY: Math.min(...nodes.map((node) => node.y)),
      maxX: Math.max(...nodes.map((node) => node.x + node.width)),
      maxY: Math.max(...nodes.map((node) => node.y + node.height)),
    };
    const width = canvas.clientWidth - insets.left - insets.right;
    const height = canvas.clientHeight - insets.top - insets.bottom;
    const next = Math.min(
      1,
      Math.max(
        ZOOM_MIN,
        Math.min(
          width / Math.max(1, bounds.maxX - bounds.minX),
          height / Math.max(1, bounds.maxY - bounds.minY),
        ),
      ),
    );
    const origin = viewOrigin();
    moveView({
      zoom: next,
      left:
        (insets.left - insets.right) / 2 -
        next * ((bounds.minX + bounds.maxX) / 2 - origin.x),
      top:
        (insets.top - insets.bottom) / 2 -
        next * ((bounds.minY + bounds.maxY) / 2 - origin.y),
    });
  }
  // Fit once, after every idea on the first load has measured itself. A
  // map come back to shows as it was left instead.
  let fitted = false;
  createEffect(() => {
    if (fitted || status() !== "ready") return;
    const ids = nodeIds();
    const sizes = nodeSizes();
    if (!ids.length || !ids.every((id) => sizes.has(id))) return;
    fitted = true;
    const look = entry.sharedLook;
    if (!look) return untrack(fitAgain);
    untrack(() =>
      batch(() => {
        setLeft(look.left);
        setTop(look.top);
        setZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, look.zoom)));
        if (look.selected && details().has(look.selected))
          setSelectedId(look.selected);
      }),
    );
  });

  // Ideas that settle after the first fit (a linked map's name and picture
  // arriving) are fitted in too, until the view is moved.
  let fittedView: { left: number; top: number; zoom: number } | undefined;
  function fitAgain() {
    fitMap();
    fittedView = { left: left(), top: top(), zoom: zoom() };
  }
  createEffect(
    on(
      nodeSizes,
      () => {
        const view = fittedView;
        if (!view) return;
        if (left() !== view.left || top() !== view.top || zoom() !== view.zoom)
          fittedView = undefined;
        else fitAgain();
      },
      { defer: true },
    ),
  );

  // Opens a linked shared map in a new history entry, after keeping this
  // map's look in its own entry for the way back.
  // The linked map is read before its page opens, so it shows at once
  // rather than after an empty frame; one that can't be read opens to say
  // why.
  const openMutation = createMutation(() => ({
    mutationKey: ["shared-open", props.token],
    mutationFn: (map: SharedMap) =>
      queryClient.prefetchQuery({
        queryKey: ["shared-project", map.token],
        queryFn: ({ signal }) => fetchSharedProject(map.token, signal),
        staleTime: 5000,
        gcTime: 5 * 60_000,
      }),
  }));
  // Counts changes of selection, so an open the viewer moved on from stays
  // stale even once its idea is selected again.
  const [selections, setSelections] = createSignal(0);
  createEffect(
    on(selectedId, () => setSelections((count) => count + 1), {
      defer: true,
    }),
  );
  const [openAskedAt, setOpenAskedAt] = createSignal(-1);
  // The map being read to open, which its Open button shows, until the
  // viewer moves on from it.
  const openingMap = () =>
    openMutation.isPending && selections() === openAskedAt()
      ? openMutation.variables?.token
      : undefined;
  function openShared(map: SharedMap) {
    if (map.token === props.token) return;
    const here = router.history.location;
    const asked = untrack(selections);
    setOpenAskedAt(asked);
    openMutation.mutate(map, {
      // Only the open asked for last gets here: an earlier, slower read
      // gives way to it.
      onSuccess: () => {
        // Moved on meanwhile (Back, another map, another idea): this open
        // is stale.
        if (router.history.location.href !== here.href) return;
        if (untrack(selections) !== asked) return;
        go(map, here);
      },
    });
  }
  function go(map: SharedMap, here: typeof router.history.location) {
    router.history.replace(here.href, {
      sharedTrail: trail,
      sharedLook: {
        left: left(),
        top: top(),
        zoom: zoom(),
        selected: selectedId(),
        collapsed: [...collapsedIds()],
      },
    } as HistoryState);
    // History writes wait for a microtask and the last one wins; the look
    // has to reach this entry before the next one is pushed.
    router.history.flush();
    router.history.push(`/s/${map.token}`, {
      sharedTrail: [
        ...trail,
        { token: props.token, name: name(), index: here.state.__TSR_index },
      ],
    } as HistoryState);
  }
  // Back to the map this one was opened from. Right after its entry, that is
  // the browser's Back, so the trail and history agree.
  function backAlongTrail() {
    const step = trail.at(-1);
    if (!step) return;
    if (router.history.location.state.__TSR_index === step.index + 1)
      router.history.back();
    else
      router.history.push(`/s/${step.token}`, {
        sharedTrail: trail.slice(0, -1),
      } as HistoryState);
  }

  function centerOn(id: string) {
    const node = positioned().get(id);
    if (!node) return;
    const origin = viewOrigin();
    const insets = viewInsets();
    moveView({
      left:
        (insets.left - insets.right) / 2 -
        zoom() * (node.x + node.width / 2 - origin.x),
      top: -zoom() * (node.y + node.height / 2 - origin.y),
    });
  }

  function changeZoom(value: number, clientX?: number, clientY?: number) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
    const bounds = canvas.getBoundingClientRect();
    const x =
      clientX === undefined ? 0 : clientX - bounds.left - bounds.width / 2;
    const y =
      clientY === undefined ? 0 : clientY - bounds.top - bounds.height / 2;
    const ratio = next / zoom();
    const target = {
      left: x - (x - left()) * ratio,
      top: y - (y - top()) * ratio,
      zoom: next,
    };
    if (clientX === undefined) moveView(target);
    else
      batch(() => {
        setLeft(target.left);
        setTop(target.top);
        setZoom(next);
      });
  }

  // Dragging anywhere, including over an idea, pans. A press that barely
  // moves stays a click, so ideas remain selectable.
  let pointer:
    | { id: number; x: number; y: number; left: number; top: number }
    | undefined;
  let suppressClick = false;
  function startPointer(e: PointerEvent) {
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      pointer ||
      (e.target instanceof Element && e.target.closest("[data-toolbar]"))
    )
      return;
    suppressClick = false;
    pointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: left(),
      top: top(),
    };
  }
  function movePointer(e: PointerEvent) {
    if (!pointer || e.pointerId !== pointer.id) return;
    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    if (!panning()) {
      if (Math.hypot(dx, dy) < 4) return;
      canvas.setPointerCapture(e.pointerId);
      setPanning(true);
      suppressClick = true;
    }
    setLeft(pointer.left + dx);
    setTop(pointer.top + dy);
  }
  function stopPointer(e: PointerEvent) {
    if (!pointer || e.pointerId !== pointer.id) return;
    pointer = undefined;
    setPanning(false);
  }

  // Each shared map mounts afresh (a new link, Back, the trail): the keys
  // go to it, as they went to the map it replaced, unless something else
  // has them.
  onMount(() => {
    const active = document.activeElement;
    // The map it replaces may still be on the page, keys and all, and this
    // one not yet: it takes them once it is there.
    const other = active?.closest("[data-shared-canvas]");
    if (active && active !== document.body && !(other && other !== canvas))
      return;
    const take = () => {
      const now = document.activeElement;
      if (
        canvas.isConnected &&
        (!now || now === document.body || now === active)
      )
        canvas.focus({ preventScroll: true });
    };
    take();
    queueMicrotask(take);
    requestAnimationFrame(take);
  });
  onMount(() => {
    const wheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-toolbar]"))
        return;
      e.preventDefault();
      const unit =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? canvas.clientHeight
            : 1;
      // Pinches arrive as ctrl+wheel; plain scrolling pans.
      if (e.ctrlKey || e.metaKey)
        changeZoom(
          zoom() *
            Math.exp(-Math.max(-30, Math.min(30, e.deltaY * unit)) * 0.01),
          e.clientX,
          e.clientY,
        );
      else
        batch(() => {
          setLeft(
            left() - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit,
          );
          setTop(top() - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit);
        });
    };
    makeEventListener(canvas, "wheel", wheel, { passive: false });
  });

  // The trail keeps clear of the open side panel.
  const trailRight = () => {
    const edge = panelEdges(canvas.clientWidth, sideOpen()).right;
    return edge ? edge + 8 : 12;
  };

  const centered = (content: () => unknown) => (
    <div class="absolute top-1/2 left-1/2 flex w-[22rem] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 text-center">
      {content() as never}
    </div>
  );

  // The Notes tab: the selected idea's title and its notes, read only.
  const notesTab = () => (
    <Show
      when={selectedId()}
      fallback={
        <p class="p-4 text-sm text-stone-500">
          Select an idea to read its notes.
        </p>
      }
    >
      {(id) => (
        <>
          <NoteHeading onShowOnMap={() => showOnMap(id())}>
            <h2 class="note-title">
              {view()?.text(id()).trim() || "New idea"}
            </h2>
          </NoteHeading>
          <Show
            when={selectedNote()}
            fallback={
              <p class="p-4 text-sm text-stone-500">This idea has no notes.</p>
            }
          >
            <NoteView note={selectedNote()} />
          </Show>
        </>
      )}
    </Show>
  );

  return (
    <section
      ref={canvas}
      tabIndex={-1}
      data-shared-canvas
      // Named for its map, so the keys landing on it after an open, Back or
      // the trail say which map they reached.
      aria-label={`Shared mind map: ${name()}`}
      onPointerDown={startPointer}
      onPointerMove={movePointer}
      onPointerUp={stopPointer}
      onPointerCancel={stopPointer}
      // biome-ignore lint/plugin: A press on the background may start a pan, so only a release without one clears the selection.
      onClick={(e) => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        if (
          e.target instanceof Element &&
          !e.target.closest("[data-node-id], [data-toolbar]")
        )
          select(undefined);
      }}
      onKeyDown={(e) => {
        // The side panel closes on Esc from inside it, as in the editor.
        // On the map, Esc closes the notes that opened with the selection,
        // then clears the selection.
        if (e.key === "Escape") {
          if (sideTab() === "notes") setSideTab(undefined);
          else select(undefined);
          keepFocus();
        }
        // Opens the idea's map, as in the editor, when viewers may: the
        // card that has the keys, which it selects, or else the selected
        // idea (from the Outline). A card with no map to open changes
        // nothing.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          const card =
            e.target instanceof Element
              ? e.target.closest<HTMLElement>("[data-node-id]")
              : null;
          const id = card?.dataset.nodeId;
          const linked = id ? view()?.map(id) : undefined;
          const map = id
            ? linked && followableMaps().get(linked)
            : selectedMap();
          if (!map) return;
          e.preventDefault();
          if (id && id !== selectedId()) select(id);
          openShared(map);
        }
      }}
      // An idea Tab reaches off screen comes into view: the canvas clips,
      // so the browser would not scroll to it.
      onFocusIn={(e) => {
        const card =
          e.target instanceof Element
            ? e.target.closest<HTMLElement>("[data-node-id]")
            : null;
        const id = card?.dataset.nodeId;
        if (!card || !id) return;
        const box = card.getBoundingClientRect();
        const room = canvas.getBoundingClientRect();
        // Or one the toolbars cover.
        const covered = [
          ...canvas.querySelectorAll<HTMLElement>("[data-toolbar]"),
        ].some((bar) => {
          const over = bar.getBoundingClientRect();
          return (
            over.width > 0 &&
            over.left < box.right &&
            over.right > box.left &&
            over.top < box.bottom &&
            over.bottom > box.top
          );
        });
        if (
          covered ||
          box.left < room.left ||
          box.right > room.right ||
          box.top < room.top ||
          box.bottom > room.bottom
        )
          centerOn(id);
      }}
      class="map-canvas overflow-clip w-screen h-screen text-stone-900 relative touch-none select-none outline-none"
      style={{ cursor: panning() ? "grabbing" : "grab" }}
    >
      <Show when={status() === "ready"}>
        <div
          class="map-layer absolute w-full h-full origin-top-left"
          classList={{ "map-layer-easing": easing() }}
          style={{
            left: "50%",
            top: "50%",
            transform: `translate(${left()}px, ${top()}px) scale(${zoom()}) translate(${-(layout().nodes[0]?.width ?? 0) / 2}px, ${-NODE_MIN_HEIGHT / 2}px)`,
          }}
        >
          <MapLinks
            ids={nodeIds()}
            connection={(id) => connections().get(id)}
            style={snapshotData()?.linkStyle}
            color={(connection) => connection.to.color}
          />
          <For each={nodeIds()}>
            {(id) => {
              const node = () => positioned().get(id)!;
              return (
                <Show when={doc()}>
                  {(current) => (
                    <Node
                      doc={current()}
                      readOnly
                      id={id}
                      text={view()?.text(id) ?? ""}
                      color={node().color}
                      x={node().x}
                      y={node().y}
                      selected={selectedId() === id}
                      hinted={hintedId() === id}
                      writing={false}
                      dragging={false}
                      root={!details().get(id)?.parent}
                      note={!!view()?.note(id).trim()}
                      descendants={details().get(id)?.descendants ?? 0}
                      collapsed={collapsedIds().has(id)}
                      map={mapLook(id)}
                      onToggleCollapse={() => toggleCollapse(id)}
                      onSize={(size) => measureNode(id, size)}
                      onSelect={() => {
                        if (!suppressClick) select(id);
                      }}
                      onWrite={() => {}}
                      onFinish={() => {}}
                      onTab={() => {}}
                      onSelectionChange={() => {}}
                      onPointerDown={() => {}}
                    />
                  )}
                </Show>
              );
            }}
          </For>
        </div>
        <Show when={!forest().length}>
          {centered(() => (
            <p class="font-display text-xl font-semibold">This map is empty</p>
          ))}
        </Show>
      </Show>

      <Show when={status() === "loading"}>
        {centered(() => (
          <p role="status" class="text-sm text-stone-500">
            Opening shared map…
          </p>
        ))}
      </Show>
      <Show when={status() === "missing"}>
        {centered(() => (
          <>
            {/* An alert, so the failure is announced like the loading text
                it replaces. It lays out as the column around it does. */}
            <div role="alert" class="flex flex-col items-center gap-3">
              <p class="font-display text-2xl font-semibold">
                This link isn’t shared anymore
              </p>
              <p class="text-sm leading-6 text-stone-600">
                The owner turned off sharing or removed the map. Ask them for a
                new link.
              </p>
            </div>
            {/* Opened from another shared map: the way back stays. */}
            <Show
              when={trail.at(-1)}
              fallback={
                <a href="/" class="primary-button">
                  Open Mindgrab
                </a>
              }
            >
              {(step) => (
                <button
                  type="button"
                  class="primary-button inline-flex items-center gap-1.5"
                  {...press(backAlongTrail)}
                >
                  <ArrowLeftIcon class="size-4 shrink-0" />
                  <span class="max-w-56 truncate">Back to “{step().name}”</span>
                </button>
              )}
            </Show>
          </>
        ))}
      </Show>
      <Show when={status() === "error"}>
        {centered(() => (
          <>
            <div role="alert" class="flex flex-col items-center gap-3">
              <p class="font-display text-2xl font-semibold">
                Couldn’t open this map
              </p>
              <p class="text-sm leading-6 text-stone-600">
                Check your connection and try again.
              </p>
            </div>
            <button
              type="button"
              class="primary-button"
              disabled={snapshot.isFetching}
              {...press(() => {
                refetch();
                // This button disables itself and then goes away.
                canvas.focus({ preventScroll: true });
              })}
            >
              Retry
            </button>
          </>
        ))}
      </Show>

      <div class="pointer-events-none absolute top-3 right-3 left-3 z-30 flex items-start justify-between gap-2">
        <section
          data-toolbar
          aria-label="Shared map"
          class="map-toolbar pointer-events-auto flex min-h-11 min-w-0 items-center gap-1 cursor-default"
        >
          <a
            href="/"
            class="shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label="Mindgrab"
            title="Mindgrab"
          >
            <BrandMark class="mx-1 size-6" />
          </a>
          <Show when={status() === "ready"}>
            {/* The editor's phone cap on the name leaves room for its tools;
                the viewer has few, so the name takes the room left. */}
            <h1 class="project-name truncate hover:bg-transparent! max-sm:max-w-none!">
              {name()}
            </h1>
            {/* A phone gives its room to the map's name while Retry shows. */}
            <span
              class="shrink-0 rounded-md bg-stone-100 px-1.5 py-0.5 text-[11px] font-semibold text-stone-600"
              classList={{ "max-sm:hidden": lookupFailed() }}
            >
              View only
            </span>
            <Show when={!live()}>
              <span
                role="status"
                class="shrink-0 px-1 text-[11px] text-stone-500"
              >
                Reconnecting…
              </span>
            </Show>
            <Show when={lookupFailed()}>
              <span
                role="alert"
                class="flex shrink-0 items-center gap-1 px-1 text-[11px] text-stone-500"
              >
                {/* A phone keeps the room for Retry, which says the rest. */}
                {/* Says when a check is on, so one that fails again is
                    announced again. */}
                <span class="grid max-sm:sr-only">
                  {/* As wide as the longer text, so Retry stays put. */}
                  <span aria-hidden="true" class="invisible [grid-area:1/1]">
                    Couldn’t check linked maps.
                  </span>
                  <span class="text-right [grid-area:1/1]">
                    {followable.isFetching
                      ? "Checking linked maps…"
                      : "Couldn’t check linked maps."}
                  </span>
                </span>
                <button
                  type="button"
                  class="min-h-8 rounded px-1 font-semibold text-stone-700 underline hover:bg-stone-100 aria-disabled:opacity-50 max-sm:min-h-10"
                  // Not disabled, which would drop the keys while it checks.
                  aria-disabled={followable.isFetching}
                  title="Check linked maps again"
                  // Its row redraws while it checks, which drops focus to
                  // the page: the keys come back, unless a press moved on.
                  onFocusOut={(e) => {
                    if (e.relatedTarget) return;
                    const retry = e.currentTarget;
                    queueMicrotask(() => {
                      if (
                        document.activeElement === document.body &&
                        retry.isConnected &&
                        (performance.now() - lastPointerDown > 100 ||
                          retry.contains(lastPointerTarget))
                      )
                        retry.focus({ preventScroll: true });
                    });
                  }}
                  {...press(() => {
                    if (followable.isFetching) return;
                    void followable.refetch().then(keepFocus);
                  })}
                >
                  Retry<span class="sm:sr-only"> links</span>
                </button>
              </span>
            </Show>
            <span class="toolbar-divider" />
            <button
              type="button"
              class="icon-button"
              aria-label="Outline"
              title={outlineOpen() ? "Close outline" : "Outline"}
              aria-expanded={outlineOpen()}
              {...press(() =>
                setSideTab(outlineOpen() ? undefined : "outline"),
              )}
            >
              <OutlineIcon open={outlineOpen()} />
            </button>
            <Show when={selectedMap()}>
              {(map) => (
                <button
                  type="button"
                  class="map-control inline-flex shrink-0 items-center justify-center gap-1.5 max-sm:min-h-10 max-sm:min-w-10"
                  title={`Open “${map().name?.trim() || "this map"}” (${MOD_LABEL}Enter)`}
                  aria-busy={openingMap() === map().token}
                  {...press(() => openShared(map()))}
                >
                  <OpenMapIcon
                    class={
                      openingMap() === map().token
                        ? "size-4 animate-pulse"
                        : "size-4"
                    }
                  />
                  {/* A phone keeps the room for the map's name. */}
                  <span class="max-sm:sr-only">
                    {openingMap() === map().token ? "Opening…" : "Open map"}
                  </span>
                </button>
              )}
            </Show>
          </Show>
        </section>
        <a
          href="/"
          data-toolbar
          class="primary-button account-signin pointer-events-auto inline-flex shrink-0 items-center max-sm:hidden"
        >
          Make your own map
        </a>
      </div>

      {/* The way back to the map this one was opened from, as in the
            editor, between the toolbar and the open panel. */}
      <Show when={status() === "ready" && trail.at(-1)}>
        {(step) => (
          <div
            class="pointer-events-none absolute top-16 z-20 flex flex-col items-center gap-2"
            style={{ left: "12px", right: `${trailRight()}px` }}
          >
            <nav
              data-toolbar
              aria-label="Map trail"
              class="map-toolbar pointer-events-auto flex max-w-full items-center gap-0.5 text-sm cursor-default"
            >
              <button
                type="button"
                class="map-control flex h-9 min-w-0 items-center gap-1.5 max-sm:h-10"
                title={`Back to “${step().name}”, where this map was opened from`}
                {...press(backAlongTrail)}
              >
                <ArrowLeftIcon class="size-4 shrink-0" />
                <span class="max-w-56 truncate">{step().name}</span>
              </button>
            </nav>
          </div>
        )}
      </Show>

      {/* The side panel, a drawer over the map's right edge, as in the
            editor. */}
      <Show when={status() === "ready" && sidePanel.mounted()}>
        <div
          ref={sidePanel.ref}
          data-closing={sidePanel.closing() ? "" : undefined}
          inert={sidePanel.closing()}
          class="side-drawer pointer-events-none absolute top-[4.5rem] right-3 bottom-[4.5rem] z-20 flex w-96 max-w-[calc(100%-1.5rem)] flex-col xl:w-[28rem] max-sm:inset-3 max-sm:z-40 max-sm:w-auto max-sm:max-w-none"
        >
          <SidePanel
            tab={shownTab()}
            onTab={setSideTab}
            onClose={() => {
              setSideTab(undefined);
              canvas.focus({ preventScroll: true });
            }}
            // The shared view has no shortcuts, so its tooltips name none.
            closeTitle={(tab) =>
              tab === "outline" ? "Close outline" : "Close notes"
            }
            outline={
              <Outline
                roots={forest()}
                text={(id) => view()?.text(id) ?? ""}
                cue={(id) => {
                  const look = mapLook(id);
                  return look
                    ? mapIdeaCue(look, view()?.text(id).trim() || "New idea")
                    : "";
                }}
                selectedId={selectedId()}
                collapsed={collapsedIds()}
                onSelect={(id, via) => {
                  select(id);
                  centerOn(id);
                  if (via === "pointer" && canvas.clientWidth < 640)
                    setSideTab(undefined);
                }}
                onToggle={toggleCollapse}
                onEdit={centerOn}
                hasNote={(id) => !!view()?.note(id).trim()}
                onHover={setHintedId}
                onOpenNotes={(id) => {
                  select(id);
                  setSideTab("notes");
                }}
              />
            }
            notes={notesTab()}
          />
        </div>
      </Show>

      <Show when={status() === "ready"}>
        <fieldset
          data-toolbar
          aria-label="Canvas zoom"
          class="map-toolbar absolute right-3 bottom-3 z-20 flex items-center gap-0.5 text-sm cursor-default"
        >
          <button
            type="button"
            class="icon-button"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={zoom() <= ZOOM_MIN}
            {...press(() => changeZoom(zoom() / 1.2))}
          >
            <MinusIcon />
          </button>
          <button
            type="button"
            class="map-control h-9 min-w-14 px-1! tabular-nums max-sm:hidden"
            aria-label="Zoom to 100%"
            title="Zoom to 100%"
            {...press(() => changeZoom(1))}
          >
            {Math.round(zoom() * 100)}%
          </button>
          <button
            type="button"
            class="icon-button"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={zoom() >= ZOOM_MAX}
            {...press(() => changeZoom(zoom() * 1.2))}
          >
            <PlusIcon />
          </button>
          <span class="toolbar-divider" />
          <button
            type="button"
            class="icon-button"
            aria-label="Fit map"
            title="Fit map"
            disabled={!forest().length}
            {...press(fitMap)}
          >
            <FitMapIcon />
          </button>
        </fieldset>
      </Show>
    </section>
  );
}
