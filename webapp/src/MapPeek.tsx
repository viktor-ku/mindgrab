import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { makeEventListener } from "@solid-primitives/event-listener";
import { Node } from "./App";
import { CloseIcon, EyeIcon, OpenMapIcon } from "./icons";
import { MapLinks } from "./MapLinks";
import { placePeek } from "./map-peek-place";
import type { MapIdeaLook } from "./map-thumb";
import {
  layoutMindMap,
  type LinkStyle,
  type MindMapNode,
  NODE_MIN_HEIGHT,
  type NodeSize,
  nodeDetails,
} from "./mind-map";
import {
  type DocumentView,
  ProjectDocument,
  projectMindMap,
} from "./project-document";
import { press } from "./press";
import { transientLayer } from "./transient-layer";

export {
  PEEK_HEIGHT,
  PEEK_SHEET_BELOW,
  PEEK_WIDTH,
} from "./map-peek-place";

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 2;
// Smaller than this, a fitted map is a smudge; a bigger map starts here at its
// central idea instead, to pan around.
const FIT_MIN = 0.4;
// Room around the map when it is fitted to the panel.
const FIT_PADDING = 20;

// A look into a linked map from the map that links to it: the map drawn as it
// is, to pan around and zoom, and nothing else. Changing anything, or even
// selecting an idea, takes opening the map.
export function MapPeek(props: {
  // The linked map's name.
  name: string;
  // Undefined while the map loads.
  view: DocumentView | undefined;
  // The map could not be read, so there is nothing to open either.
  unavailable?: boolean;
  // The map idea's rect on screen; the peek stands beside it.
  anchor: { left: number; top: number; right: number; bottom: number };
  // How the map ideas inside the peeked map show their own maps.
  mapLook?: (mapId: string) => MapIdeaLook;
  // How the lines to children are drawn, as on the map behind.
  linkStyle?: LinkStyle;
  // What opened the peek. A press on it is left to it.
  trigger?: () => HTMLElement | null | undefined;
  // Where focus goes when Esc closes the peek.
  returnFocus?: () => HTMLElement | null | undefined;
  onOpen: () => void;
  onClose: () => void;
}): JSX.Element {
  let panel!: HTMLDivElement;
  let body!: HTMLElement;
  // Ideas only use their document while being written in, which a peek
  // never does, so an empty one stands in for the map's.
  const standIn = new ProjectDocument("map-peek");

  const [windowSize, setWindowSize] = createSignal({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  makeEventListener(window, "resize", () =>
    setWindowSize({ width: window.innerWidth, height: window.innerHeight }),
  );
  const place = () => placePeek(props.anchor, windowSize());

  const forest = createMemo(() =>
    props.view ? projectMindMap(props.view) : [],
  );
  const viewNodes = createMemo(
    () => new Map((props.view?.nodes ?? []).map((node) => [node.id, node])),
  );
  const details = createMemo(() => nodeDetails(forest()));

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

  const layout = createMemo(() => layoutMindMap(forest(), nodeSizes()));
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

  // The view, from the middle of the body, where the map's origin sits.
  const [left, setLeft] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [fitted, setFitted] = createSignal(false);
  const [panning, setPanning] = createSignal(false);
  const [bodySize, setBodySize] = createSignal({ width: 0, height: 0 });
  const viewOrigin = () => ({
    x: (layout().nodes[0]?.width ?? 0) / 2,
    y: NODE_MIN_HEIGHT / 2,
  });

  // The whole map, as large as fits up to its real size. The peek keeps it
  // fitted, through loading and resizing, until the viewer moves it.
  let moved = false;
  createEffect(() => {
    const nodes = layout().nodes;
    const sizes = nodeSizes();
    const box = bodySize();
    // Moving a map not yet shown, while it loads, still lets it fit once.
    if (
      (moved && untrack(fitted)) ||
      !box.width ||
      !nodes.length ||
      !nodes.every((node) => sizes.has(node.id))
    )
      return;
    const minX = Math.min(...nodes.map((node) => node.x));
    const minY = Math.min(...nodes.map((node) => node.y));
    const maxX = Math.max(...nodes.map((node) => node.x + node.width));
    const maxY = Math.max(...nodes.map((node) => node.y + node.height));
    const fit = Math.min(
      (box.width - 2 * FIT_PADDING) / Math.max(1, maxX - minX),
      (box.height - 2 * FIT_PADDING) / Math.max(1, maxY - minY),
    );
    const next = Math.min(1, Math.max(FIT_MIN, fit));
    const origin = viewOrigin();
    // Too big to read whole: the central idea, in the middle.
    const root = nodes[0];
    const [centerX, centerY] =
      fit < FIT_MIN
        ? [root.x + root.width / 2, root.y + root.height / 2]
        : [(minX + maxX) / 2, (minY + maxY) / 2];
    // Moving it before it was shown no longer counts: it keeps fitting until
    // the viewer moves the map they can see.
    moved = false;
    batch(() => {
      setZoom(next);
      setLeft(-next * (centerX - origin.x));
      setTop(-next * (centerY - origin.y));
      setFitted(true);
    });
    // A drag or pinch begun before the fit carries on from the fitted map,
    // not from where it was, so the map does not jump.
    if (gesture) startGesture();
  });

  // Zooms to `next` around a point given from the body's middle, which
  // stays where it was when the view was `from`.
  function zoomAround(
    next: number,
    point: { x: number; y: number },
    from = { left: left(), top: top(), zoom: zoom() },
  ) {
    const value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    const ratio = value / from.zoom;
    batch(() => {
      setZoom(value);
      setLeft(point.x - (point.x - from.left) * ratio);
      setTop(point.y - (point.y - from.top) * ratio);
    });
  }
  const fromMiddle = (clientX: number, clientY: number) => {
    const bounds = body.getBoundingClientRect();
    return {
      x: clientX - bounds.left - bounds.width / 2,
      y: clientY - bounds.top - bounds.height / 2,
    };
  };

  // The keys move the map as the wheel and a drag do: the arrows pan (Shift
  // pans further), Page Up and Page Down pan a screen, + and − zoom about
  // the middle.
  const KEY_STEP = 60;
  function keyboardMove(e: KeyboardEvent) {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    const page = body.clientHeight * 0.8;
    const pans: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
      PageUp: [0, page],
      PageDown: [0, -page],
    };
    const pan = pans[e.key];
    if (pan) {
      e.preventDefault();
      moved = true;
      batch(() => {
        setLeft(left() + pan[0]);
        setTop(top() + pan[1]);
      });
    } else if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      moved = true;
      zoomAround(zoom() * (e.key === "-" ? 1 / 1.25 : 1.25), { x: 0, y: 0 });
    }
  }

  // Drag to pan with a mouse or one finger; pinch with two.
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture:
    | { kind: "pan"; x: number; y: number; left: number; top: number }
    | {
        kind: "pinch";
        distance: number;
        x: number;
        y: number;
        left: number;
        top: number;
        zoom: number;
      }
    | undefined;
  function startGesture() {
    const points = [...pointers.values()];
    if (points.length === 1) {
      gesture = { kind: "pan", ...points[0], left: left(), top: top() };
    } else if (points.length >= 2) {
      const [a, b] = points;
      const middle = fromMiddle((a.x + b.x) / 2, (a.y + b.y) / 2);
      gesture = {
        kind: "pinch",
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        ...middle,
        left: left(),
        top: top(),
        zoom: zoom(),
      };
    } else gesture = undefined;
    setPanning(!!gesture);
  }
  function endPointer(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    startGesture();
  }

  onMount(() => {
    transientLayer(panel, {
      trigger: () => props.trigger?.(),
      returnFocus: () => props.returnFocus?.(),
      close: () => props.onClose(),
    });
    panel.focus({ preventScroll: true });
    // Tab goes round the peek's own buttons: past them is the map, where Tab
    // would add an idea to a map the peek has just closed over.
    makeEventListener(panel, "keydown", (e) => {
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      // The header's buttons; the drawing's are inert.
      const buttons = [
        ...panel.querySelectorAll<HTMLElement>(
          ".map-peek-actions button:not(:disabled)",
        ),
      ];
      if (!buttons.length) return;
      e.preventDefault();
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      const step = e.shiftKey ? -1 : 1;
      const next =
        at < 0
          ? e.shiftKey
            ? buttons.length - 1
            : 0
          : (at + step + buttons.length) % buttons.length;
      buttons[next].focus();
    });

    // The map behind sees none of what happens here: no pan, no context menu,
    // no shortcuts. Native listeners, so they stop the map's own native ones;
    // the peek's buttons press on mousedown and click, which pass.
    for (const type of ["pointerdown", "keydown", "dblclick"] as const)
      makeEventListener(panel, type, (e) => e.stopPropagation());
    // The map idea's own shortcuts still work here: Ctrl/Cmd+Enter opens the
    // map, Alt+P closes the peek.
    makeEventListener(panel, "keydown", (e) => {
      if (e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        if (!props.unavailable) props.onOpen();
      } else if (
        e.altKey &&
        !mod &&
        !e.shiftKey &&
        (e.key.toLowerCase() === "p" || e.code === "KeyP")
      ) {
        e.preventDefault();
        props.onClose();
      } else if (!e.altKey && !mod) keyboardMove(e);
    });
    makeEventListener(panel, "contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    makeEventListener(
      panel,
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!(e.target instanceof Element) || !body.contains(e.target)) return;
        moved = true;
        const unit =
          e.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? body.clientHeight
              : 1;
        // Pinches arrive as ctrl+wheel; plain scrolling pans.
        if (e.ctrlKey || e.metaKey)
          zoomAround(
            zoom() *
              Math.exp(-Math.max(-30, Math.min(30, e.deltaY * unit)) * 0.01),
            fromMiddle(e.clientX, e.clientY),
          );
        else
          batch(() => {
            setLeft(
              left() - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit,
            );
            setTop(top() - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit);
          });
      },
      { passive: false },
    );

    makeEventListener(body, "pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      body.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      startGesture();
    });
    makeEventListener(body, "pointermove", (e) => {
      const current = gesture;
      if (!current || !pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (current.kind === "pan") {
        const dx = e.clientX - current.x;
        const dy = e.clientY - current.y;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        batch(() => {
          setLeft(current.left + dx);
          setTop(current.top + dy);
        });
        return;
      }
      // The point under the fingers' middle when the pinch began follows
      // their middle now.
      const [a, b] = [...pointers.values()];
      const middle = fromMiddle((a.x + b.x) / 2, (a.y + b.y) / 2);
      moved = true;
      const scale = Math.hypot(b.x - a.x, b.y - a.y) / current.distance;
      batch(() => {
        zoomAround(current.zoom * scale, current, current);
        setLeft(left() + middle.x - current.x);
        setTop(top() + middle.y - current.y);
      });
    });
    makeEventListener(body, "pointerup", endPointer);
    makeEventListener(body, "pointercancel", endPointer);
    makeEventListener(body, "lostpointercapture", endPointer);

    const observer = new ResizeObserver(([entry]) => {
      const size = entry.contentBoxSize[0];
      setBodySize({ width: size.inlineSize, height: size.blockSize });
    });
    observer.observe(body);
    onCleanup(() => observer.disconnect());
  });

  const placeStyle = () => {
    const current = place();
    return current.kind === "card"
      ? {
          left: `${current.left}px`,
          top: `${current.top}px`,
          width: `${current.width}px`,
          height: `${current.height}px`,
        }
      : undefined;
  };
  // A map idea in the peeked map shows its own map, as on any map.
  const mapLook = (mapId: string | undefined): MapIdeaLook | undefined =>
    mapId ? (props.mapLook?.(mapId) ?? { kind: "loading" }) : undefined;

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={`${props.name}, view only`}
      class="map-peek"
      data-place={place().kind}
      data-no-pan
      style={placeStyle()}
    >
      <div class="map-peek-header">
        <h2 class="map-peek-name" title={props.name}>
          {props.name}
        </h2>
        <span
          class="map-peek-mode"
          title="Drag or use the arrow keys to look around; + and − zoom"
        >
          <EyeIcon class="size-3.5" />
          <span class="map-peek-mode-label">View only</span>
        </span>
        <div class="map-peek-actions">
          <button
            type="button"
            class="map-peek-open"
            disabled={props.unavailable}
            {...press(() => props.onOpen())}
          >
            Open
            <OpenMapIcon class="size-3.5" />
          </button>
          <button
            type="button"
            class="map-peek-close"
            aria-label="Close peek"
            {...press(() => props.onClose())}
          >
            <CloseIcon class="size-4" />
          </button>
        </div>
      </div>
      <section
        ref={body}
        class="map-peek-body"
        aria-label={`The ${props.name} map`}
        aria-busy={!props.view && !props.unavailable}
        data-panning={panning() || undefined}
      >
        <Show
          when={props.view}
          fallback={
            <Show
              when={props.unavailable}
              fallback={<div class="map-peek-loading" aria-hidden="true" />}
            >
              <p class="map-peek-empty">This map can't be shown here</p>
            </Show>
          }
        >
          <Show
            when={nodeIds().length}
            fallback={<p class="map-peek-empty">This map is empty</p>}
          >
            {/* What the drawing shows, for screen readers: its ideas as a
                nested list. */}
            <ul class="sr-only">
              <For each={forest()}>{(node) => <IdeaItem node={node} />}</For>
            </ul>
            {/* Inert: nothing in it takes focus or a press, so every press
                lands on the body and pans. */}
            <div
              class="absolute w-full h-full origin-top-left"
              inert
              style={{
                left: "50%",
                top: "50%",
                visibility: fitted() ? undefined : "hidden",
                transform: `translate(${left()}px, ${top()}px) scale(${zoom()}) translate(${-viewOrigin().x}px, ${-viewOrigin().y}px)`,
              }}
            >
              <MapLinks
                ids={nodeIds()}
                connection={(id) => connections().get(id)}
                style={props.linkStyle}
                color={(connection) => connection.to.color}
              />
              <For each={nodeIds()}>
                {(id) => {
                  const node = () => positioned().get(id)!;
                  const source = () => viewNodes().get(id);
                  return (
                    <Node
                      doc={standIn}
                      readOnly
                      id={id}
                      text={source()?.text ?? ""}
                      color={node().color}
                      x={node().x}
                      y={node().y}
                      selected={false}
                      writing={false}
                      dragging={false}
                      root={!details().get(id)?.parent}
                      note={!!source()?.note?.trim()}
                      descendants={details().get(id)?.descendants ?? 0}
                      collapsed={false}
                      map={mapLook(source()?.map)}
                      onToggleCollapse={() => {}}
                      onSize={(size) => measureNode(id, size)}
                      onSelect={() => {}}
                      onWrite={() => {}}
                      onFinish={() => {}}
                      onTab={() => {}}
                      onSelectionChange={() => {}}
                      onPointerDown={() => {}}
                    />
                  );
                }}
              </For>
            </div>
          </Show>
        </Show>
      </section>
    </div>
  );
}

// One idea in the list screen readers read, with the ideas under it.
function IdeaItem(props: { node: MindMapNode }) {
  return (
    <li>
      {props.node.text || "New idea"}
      <Show when={props.node.next?.length}>
        <ul>
          <For each={props.node.next}>
            {(child) => <IdeaItem node={child} />}
          </For>
        </ul>
      </Show>
    </li>
  );
}
