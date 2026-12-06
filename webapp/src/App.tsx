import { makeEventListener } from "@solid-primitives/event-listener";
import { useKeyDownEvent } from "@solid-primitives/keyboard";
import { debounce } from "@solid-primitives/scheduled";
import { Dialog } from "./Dialog";
import { PreferencesDialog } from "./PreferencesDialog";
import { ShareDialog } from "./ShareDialog";
import { ExportImageDialog } from "./ExportImageDialog";
import type { MapImageScope } from "./ExportImageDialog";
import { MAP_IMAGE_PADDING } from "./map-image";
import {
  createMutation,
  createQuery,
  queryOptions,
  useQueryClient,
} from "@tanstack/solid-query";
import {
  getRouteApi,
  type HistoryState,
  useRouter,
} from "@tanstack/solid-router";
import type { PreferenceTab } from "./app-search";
import { catalogKey, QUICK_RETRIES, saveRetryDelay } from "./query-client";
import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createRoot as createReactiveRoot,
  createSignal,
  For,
  mapArray,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import type { ProjectDocument } from "./project-document";
import { EditHistory } from "./undo-history";
import {
  branchIds,
  dropTargetAt,
  findNode,
  layoutMindMap,
  navigationTarget,
  NODE_MIN_HEIGHT,
  newIdeaSpace,
  nodeDetails,
  slotSpace,
  translateSubtree as translatePreview,
  visibleMindMap,
} from "./mind-map";
import {
  clearGaps,
  clearPositions,
  createChild,
  createNodeAt,
  createProjectDocument,
  createRoot,
  createSibling,
  DEFAULT_NODE_COLOR,
  deleteSubtree,
  forgetLegacyPreferences,
  isPristineSeed,
  LIMITS,
  moveNode,
  ORIGIN,
  projectForest,
  projectName,
  setNodeMap,
  setNodeNote,
  renameProject,
  reorderNode,
  setNodeColor,
  translateSubtree,
} from "./project-document";
import type { ForestNode } from "./project-document";
import { collapsedLabel, IDEA_CLASS, ideaKey, measureIdeas } from "./idea-size";
import type { IdeaShape } from "./idea-size";
import { createProjectView } from "./project-view";
import {
  adoptLegacyPreferences,
  applyPreferenceChanges,
  colorPreferences,
  levelRows,
  NO_PREFERENCES,
  preferenceRow,
  resolvePreferences,
  sameQuickColors,
  savingOf,
  syncAccountPreferences,
} from "./preferences";
import type {
  ColorPreferences,
  LegacyPreferences,
  LinkStyle,
  PreferenceChanges,
  PreferenceLevel,
  PreferenceLevels,
  PreferenceName,
  PreferenceScope,
  SavingPreferences,
} from "./preferences";
import { bindTextarea, composing } from "./text-binding";
import { applyTheme, seedTheme, theme } from "./theme";
import type { Theme } from "./theme";
import {
  ProjectRepository,
  accountNamespace,
  ANONYMOUS_NAMESPACE,
} from "./project-repository";
import type {
  CatalogEntry,
  ProjectHandle,
  RepositoryScope,
} from "./project-repository";
import type { ViewportPreference } from "./project-import-export";
import { MapLinks } from "./MapLinks";
import { nodeLook } from "./node-colors";
import type { NodeColor } from "./node-colors";
import { generateProjectName } from "./project-names";
import {
  exportProjectDocument,
  parseProjectFile,
  prepareProjectImport,
  PROJECT_FILE_MAX_BYTES,
  PROJECT_FILE_MAX_DEPTH as MAX_DEPTH,
  ProjectFileError,
  projectMarkdown,
  readProjectFile,
  writeMarkdownFile,
  writeProjectFile,
} from "./project-import-export";
import { closeOnEscape } from "./escape-key";
import { inOpenMenu, menuArrowKeys, transientLayer } from "./transient-layer";
import {
  ALT_LABEL,
  DELETE_LABEL,
  MOD_LABEL,
  SHIFT_LABEL,
} from "./ShortcutsSettings";
import { Outline } from "./Outline";
import { NotesPanel } from "./NotesPanel";
import {
  BRANCH_MIME,
  branchEntry,
  branchOutline,
  outlineSize,
  parseBranchEntries,
  parseOutline,
} from "./outline-text";
import type { OutlineEntry } from "./outline-text";
import {
  ArrowLeftIcon,
  BrandMark,
  ChevronDownIcon,
  ChevronRightIcon,
  ChildIcon,
  CloseIcon,
  EyeIcon,
  FitMapIcon,
  FocusIcon,
  FoldIcon,
  MinusIcon,
  MoreIcon,
  NoteIcon,
  LinkIcon,
  OpenMapIcon,
  OutlineIcon,
  PlusIcon,
  RedoIcon,
  SearchIcon,
  MenuIcon,
  SiblingIcon,
  UndoIcon,
  UnfoldIcon,
} from "./icons";
import { searchNodes } from "./search";
import { shareUrl } from "./shared-project";
import { AccountControls } from "./AccountControls";
import {
  analyticsEnabled,
  consent,
  consentOpen,
  identify,
  setConsent,
  track,
} from "./analytics";
import { AnalyticsConsent } from "./AnalyticsConsent";
import { AuthSession } from "./auth-session";
import type { SessionState } from "./auth-session";
import {
  claimAnonymousProjects,
  claimCandidates,
  flagLateEdits,
  waitingToCopy,
} from "./anonymous-claims";
import {
  importedHere,
  importReroutes,
  relinkContent,
  relinkImported,
} from "./import-reroutes";
import { LoroApi, SyncError } from "./loro-api";
import type {
  DropTarget,
  LayoutAnchor,
  MindMapNode,
  NodePosition,
  NodeSize,
  NodeSizes,
} from "./mind-map";
import { backendDeployment } from "./backend";
import {
  CloudWorkspace,
  fetchCloudProject,
  openLatestCloudProject,
} from "./project-sync";
import type { CloudStatus } from "./project-sync";
import { createLocalSave } from "./local-save";
import { SaveErrorDialog } from "./SaveErrorDialog";
import { saveIndicator } from "./save-indicator";
import { createPresence } from "./presence";
import { type SideTab, SidePanel } from "./SidePanel";
import {
  panelEdges,
  panelInsets,
  STYLE_PANEL_LEFT,
  STYLE_PANEL_WIDTH,
} from "./view-insets";
import { StylePanel } from "./StylePanel";
import type { ColorScope } from "./StylePanel";
import { press } from "./press";
import {
  MapIdeaThumb,
  mapIdeaCue,
  mapIdeaSubtitle,
  mapShape,
} from "./map-thumb";
import { LinkMapPicker } from "./LinkMapPicker";
import { clipName, truncate, twinLabel } from "./link-map-picker";
import type { LinkMapChoice } from "./LinkMapPicker";
import { MapPeek, PEEK_SHEET_BELOW } from "./MapPeek";
import type { MapIdeaLook } from "./map-thumb";

const ARROW_DIRECTIONS: ReadonlyMap<string, "left" | "right" | "up" | "down"> =
  new Map([
    ["ArrowLeft", "left"],
    ["ArrowRight", "right"],
    ["ArrowUp", "up"],
    ["ArrowDown", "down"],
  ]);

// Letter shortcuts follow the typed character, falling back to the physical key
// when the active layout does not type Latin letters (for example Cyrillic).
// A finger rather than a mouse; the palette's colors are larger for it.
const COARSE_POINTER =
  typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

function matchesLetter(event: KeyboardEvent, letter: string) {
  const key = event.key.toLowerCase();
  return (
    key === letter ||
    (!/^[a-z]$/.test(key) && event.code === `Key${letter.toUpperCase()}`)
  );
}

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 2.5;
// How long a new browser waits for the account's cloud maps before falling
// back to this device's own projects.
const CLOUD_CATALOG_TIMEOUT_MS = 10_000;
const CLOUD_LOOKUP_KEY = ["latest-cloud-project"] as const;
// How long a failed migration waits between the slow retries that follow
// its quick ones.
const MIGRATION_RETRY_INTERVAL_MS = 30_000;
const newestFirst = (a: CatalogEntry, b: CatalogEntry) =>
  b.createdAt.localeCompare(a.createdAt);
// A device-wide input preference: what a plain scroll wheel does on the canvas.
type WheelMode = "pan" | "zoom";
const WHEEL_MODE_KEY = "mindgrab:wheel-mode";
function storedWheelMode(): WheelMode {
  try {
    return localStorage.getItem(WHEEL_MODE_KEY) === "zoom" ? "zoom" : "pan";
  } catch {
    return "pan";
  }
}
function storeWheelMode(mode: WheelMode) {
  try {
    localStorage.setItem(WHEEL_MODE_KEY, mode);
  } catch {
    // Storage may be unavailable; the choice then lasts for this tab only.
  }
}

function storedFlag(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function storeFlag(key: string, value: boolean) {
  try {
    if (value) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Without storage the flag lasts for this tab only.
  }
}

const OUTLINE_KEY = "mindgrab:outline-open";

// Text with the part a search matched marked, when it matched there.
function Marked(props: { text: string; match?: [number, number] }) {
  return (
    <Show when={props.match} fallback={props.text}>
      {(match) => (
        <>
          {props.text.slice(0, match()[0])}
          <mark>{props.text.slice(match()[0], match()[1])}</mark>
          {props.text.slice(match()[1])}
        </>
      )}
    </Show>
  );
}

function NodeEditor(props: {
  doc: ProjectDocument;
  id: string;
  onFinish: () => void;
  onTab: (shift: boolean) => void;
  onSelectionChange: (selection: TextSelection) => void;
}) {
  let input!: HTMLTextAreaElement;
  const reportSelection = () =>
    props.onSelectionChange({
      id: props.id,
      start: input.selectionStart,
      end: input.selectionEnd,
      direction: input.selectionDirection,
      writing: true,
    });
  const [value, setValue] = createSignal("");
  // The doc changes under an open editor when the placeholder is adopted;
  // the merged doc holds everything typed so far, so only the binding moves.
  createEffect(
    on(
      () => props.doc,
      (doc) => {
        const { selectionStart, selectionEnd, selectionDirection } = input;
        onCleanup(bindTextarea(input, doc, props.id, setValue));
        input.setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection,
        );
      },
    ),
  );
  onMount(() => {
    const canvas = input.closest<HTMLElement>("[aria-label='Mind map canvas']");
    const scrollLeft = canvas?.scrollLeft ?? 0;
    const scrollTop = canvas?.scrollTop ?? 0;
    input.focus({ preventScroll: true });
    input.select();
    if (canvas) {
      canvas.scrollLeft = scrollLeft;
      canvas.scrollTop = scrollTop;
    }
  });

  return (
    <div class="relative min-w-px flex-1">
      <span
        class="block whitespace-pre-wrap wrap-anywhere invisible"
        aria-hidden="true"
      >
        {value() + "\u200b"}
      </span>
      <textarea
        ref={input}
        aria-label="Node text"
        rows={1}
        maxLength={LIMITS.text}
        class="absolute inset-0 w-full h-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap wrap-anywhere bg-transparent p-0 text-left outline-none select-text cursor-text"
        onBlur={props.onFinish}
        onInput={reportSelection}
        onSelect={reportSelection}
        onKeyUp={reportSelection}
        onKeyDown={(e) => {
          // Keys still reach the window so app shortcuts (search, undo, F6)
          // work while writing; the canvas handler ignores text fields.
          if (e.isComposing) return;
          if (
            e.key === "Escape" ||
            (e.key === "Enter" &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey)
          ) {
            e.preventDefault();
            props.onFinish();
          } else if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
            // Keep capturing: Tab adds a child and Shift+Tab a parent, both
            // already in writing mode, instead of moving focus away.
            e.preventDefault();
            props.onTab(e.shiftKey);
          }
        }}
      />
    </div>
  );
}

interface TextSelection {
  id: string;
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
  writing: boolean;
}

interface UndoSelection {
  id?: string;
  // Where a run of selected siblings started, or every idea selected in the
  // branch then in focus (none for the whole map).
  runAnchor?: string;
  all?: { focus?: string };
  writing: boolean;
  text?: TextSelection;
}

export function Node(props: {
  doc: ProjectDocument;
  // Shared views only select and read ideas.
  readOnly?: boolean;
  id: string;
  text: string;
  color?: NodeColor;
  x: number;
  y: number;
  selected: boolean;
  // Pointed out from elsewhere, such as its outline row under the pointer.
  hinted?: boolean;
  writing: boolean;
  dragging: boolean;
  root: boolean;
  note: boolean;
  descendants: number;
  collapsed: boolean;
  // Set when the idea stands for another map: how that map shows on it.
  map?: MapIdeaLook;
  onToggleCollapse: () => void;
  onSize: (size: NodeSize) => void;
  onSelect: () => void;
  onWrite: () => void;
  onFinish: () => void;
  onTab: (shift: boolean) => void;
  onSelectionChange: (selection: TextSelection) => void;
  onPointerDown: (event: PointerEvent) => void;
}) {
  let container!: HTMLDivElement;
  const look = () => nodeLook(props.color, props.root);
  const subtitle = () =>
    props.map && mapIdeaSubtitle(props.map, props.text || "New idea");
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Layout sizes stay in canvas units even when the viewport is zoomed.
      const size = entry.borderBoxSize[0];
      props.onSize({ width: size.inlineSize, height: size.blockSize });
    });
    observer.observe(container);
    onCleanup(() => observer.disconnect());
  });

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: The child button provides keyboard activation through event bubbling.
    // biome-ignore lint/a11y/noStaticElementInteractions: The wrapper handles pointer dragging and bubbled clicks from its button.
    <div
      ref={container}
      class={`${IDEA_CLASS.node} cursor-pointer select-none`}
      classList={{
        "map-node-dragging": props.dragging,
        [IDEA_CLASS.root]: props.root,
        [IDEA_CLASS.plain]: !props.map,
        [IDEA_CLASS.map]: !!props.map,
      }}
      data-map-link={props.map?.kind}
      data-no-pan
      data-node-id={props.id}
      data-selected={props.selected}
      data-collapsed={props.collapsed}
      onPointerDown={props.onPointerDown}
      // biome-ignore lint/plugin: A press already selects through onPointerDown; this click is Enter or Space on the idea's button.
      onClick={props.onSelect}
      onDblClick={props.onWrite}
      style={{
        transform: `translate(${props.x}px, ${props.y}px)`,
      }}
      title={
        props.readOnly
          ? undefined
          : `Click to select · Double-click to write · Drag to move${props.descendants ? ` · ${ALT_LABEL}G to collapse or expand children` : ""}`
      }
    >
      <Show when={props.collapsed}>
        <span
          aria-hidden="true"
          class={`absolute inset-0 translate-x-2 translate-y-2 map-node-stack border pointer-events-none ${look().class}`}
          style={look().style}
        />
        <span
          aria-hidden="true"
          class={`absolute inset-0 translate-x-1 translate-y-1 map-node-stack border pointer-events-none ${look().class}`}
          style={look().style}
        />
      </Show>
      <div
        // One class string: Solid rewrites it when the fill changes, which
        // would drop a class added through classList.
        class={`${IDEA_CLASS.card} ${look().class}${props.selected ? " map-node-selected" : props.hinted ? " map-node-hinted" : ""}`}
        style={{ ...look().style, "min-height": `${NODE_MIN_HEIGHT}px` }}
      >
        <Show
          when={props.writing}
          fallback={
            <button
              type="button"
              // The editor picks ideas with the arrow keys: as tab stops they
              // would add a child at every Tab. Shared views only have Tab.
              tabIndex={props.readOnly ? undefined : -1}
              aria-pressed={props.selected}
              aria-expanded={props.descendants ? !props.collapsed : undefined}
              aria-keyshortcuts={
                props.descendants && !props.readOnly ? "Alt+G" : undefined
              }
              // Image export finds an idea's text by this.
              data-idea-text={props.map ? undefined : ""}
              class={`${IDEA_CLASS.text} cursor-pointer ${
                props.readOnly
                  ? "rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                  : "outline-none"
              }`}
            >
              <Show when={props.map} fallback={props.text || "New idea"}>
                <span class="map-idea-label">
                  <span data-idea-text>{props.text || "New idea"}</span>
                  <Show
                    when={subtitle()}
                    // A map named as its idea shows no subtitle; a screen
                    // reader still hears that the idea stands for a map.
                    fallback={<span class="sr-only"> (map)</span>}
                  >
                    {(name) => (
                      <>
                        {/* The other states say "map" themselves. */}
                        <Show when={props.map?.kind === "ready"}>
                          <span class="sr-only"> map:</span>
                        </Show>
                        <small class="map-idea-subtitle">{name()}</small>
                      </>
                    )}
                  </Show>
                </span>
              </Show>
            </button>
          }
        >
          <NodeEditor
            doc={props.doc}
            id={props.id}
            onFinish={props.onFinish}
            onTab={props.onTab}
            onSelectionChange={props.onSelectionChange}
          />
        </Show>
        <Show when={props.note && !props.writing}>
          {/* An indicator only: short ideas are mostly badge, so a clickable
              badge would open notes when people meant to select the idea. */}
          <span
            role="img"
            class="note-badge"
            aria-label="Has notes"
            title={
              props.readOnly
                ? "Has notes"
                : `Has notes · open them with ${ALT_LABEL}N`
            }
          >
            <NoteIcon class="size-3.5" />
          </span>
        </Show>
        <Show when={props.collapsed}>
          <button
            type="button"
            tabIndex={props.readOnly ? undefined : -1}
            class={`${IDEA_CLASS.collapse} cursor-pointer hover:bg-current/16 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current`}
            aria-label={`Expand ${props.descendants} ${props.descendants === 1 ? "idea" : "ideas"}`}
            title={
              props.readOnly
                ? "Expand children"
                : `Expand children (${ALT_LABEL}G)`
            }
            onPointerDown={(e) => e.stopPropagation()}
            {...press((e) => {
              e.stopPropagation();
              props.onToggleCollapse();
            })}
          >
            {collapsedLabel(props.descendants)}
          </button>
        </Show>
        <Show when={props.map}>{(look) => <MapIdeaThumb look={look()} />}</Show>
      </div>
    </div>
  );
}

interface Notice {
  message: string;
  action?: { label: string; run: () => void };
  // The history position the notice describes; later edits or undo make it
  // stale, so it is dismissed rather than offering the wrong Undo.
  revision?: number;
}

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "earlier"
    : date.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        ...(date.getFullYear() !== new Date().getFullYear() && {
          year: "numeric",
        }),
      });
};

// A map's ideas as an outline to paste, keeping notes, colors and links.
const forestEntry = (node: ForestNode): OutlineEntry => ({
  text: node.text,
  ...(node.note && { note: node.note }),
  color: node.color,
  ...(node.map && { map: node.map }),
  children: node.children.map(forestEntry),
});

interface ContextMenuState {
  x: number;
  y: number;
  nodeId?: string;
  rootPosition?: NodePosition;
  // Opens upward from (x, y), for menus anchored to the bottom toolbar.
  above?: boolean;
  // Opened from the keyboard, so its first item takes the focus and shows it.
  keyboard?: boolean;
}

// The editor is the "/" route; its search carries the open map, `?map=<id>`,
// and what is open over it.
const editorRoute = getRouteApi("/");

const MAP_NOT_HERE = "That map isn't here. It was deleted or is out of reach.";

export function App(props: { onDocument?: (doc: ProjectDocument) => void }) {
  // The map the address named when the page loaded; the first open takes it.
  let requestedMap = untrack(editorRoute.useSearch()).map;
  const deployment = backendDeployment();
  const queryClient = useQueryClient();
  const auth = new AuthSession(deployment, queryClient);
  const [account, setAccount] = createSignal(auth.state);
  // The signed-in user's id, as a plain accessor for props (see pickerMaps).
  const signedInId = () =>
    account().status === "authenticated" ? account().user?.id : undefined;
  let activeUserId = auth.state.user?.id;
  let repository = new ProjectRepository({
    deployment,
    namespace: activeUserId
      ? accountNamespace(activeUserId)
      : ANONYMOUS_NAMESPACE,
  });
  const [workspace, setWorkspace] = createSignal(repository);
  // While an account is signed in, this tab's one anonymous repository: it
  // owns the maps made before sign-in until each has migrated.
  const [anonymousRepo, setAnonymousRepo] = createSignal<ProjectRepository>();
  // Which repository owns the open map; everything owner-sensitive follows it.
  const [activeOwner, setActiveOwner] = createSignal(repository);
  // Reading the data of a query that has none (a new key, still loading, or
  // failed before any arrived) suspends the route and detaches the canvas,
  // which ends an edit in progress; the previous list stands in until the new
  // one arrives.
  const keepList = (previous: CatalogEntry[] | undefined) => previous ?? [];
  const catalog = createQuery(() => {
    const owner = workspace();
    return {
      queryKey: catalogKey(owner.names.catalog),
      queryFn: () => owner.list(),
      placeholderData: keepList,
      structuralSharing: false,
    };
  });
  // Nothing durable keeps this project: local saving is off and cloud saving
  // is off or cannot run without an account. An anonymous map kept open under
  // an account never attaches to that account's cloud.
  const memoryOnly = () =>
    !saving().local &&
    (!saving().cloud ||
      account().status !== "authenticated" ||
      activeOwner() !== workspace());
  let handleRepository = repository;
  let activeHandle: ProjectHandle | undefined;
  let stopCatalog: (() => void) | undefined;
  let stopAnonymousCatalog: (() => void) | undefined;
  let cloud: CloudWorkspace | undefined;
  const [authNavigationPending, setAuthNavigationPending] = createSignal(false);
  let disposed = false;
  let activation = 0;
  // The placeholder's version when it was made; any other version is an edit.
  let draftVersion = "";
  // Work that could not be saved when it left the screen, held with the
  // repository it belongs to until a retry gets it stored.
  const parked = new Set<{
    repository: ProjectRepository;
    save: () => Promise<void>;
  }>();
  const saveAndClose = (handle: ProjectHandle) => async () => {
    await handle.flush();
    await handle.close();
  };
  // A draft keeps its own account: it is stored under the scope it was written
  // in, never under whoever signs in next. A retired workspace refuses to open
  // anything, so this goes through a repository of its own.
  const saveDraft =
    (scope: RepositoryScope, id: string, snapshot: Uint8Array) => async () => {
      const owner = new ProjectRepository(scope);
      try {
        const handle = await owner.open(id, { remember: false });
        try {
          handle.doc.merge(snapshot, ORIGIN.import);
          await handle.flush();
          await handle.refreshMetadata();
        } finally {
          await handle.close();
        }
      } finally {
        await owner.close();
      }
    };
  const [cloudStatus, setCloudStatus] = createSignal<CloudStatus>();
  const [recoveryPending, setRecoveryPending] = createSignal(false);
  const owned = (owner: ProjectRepository) =>
    owner === repository || owner === anonymousRepo();
  const migrationKey = ["anonymous-migration", deployment] as const;
  // The anonymous repository lives as long as the signed-in session. Its
  // catalog channel brings other tabs' claim markers, which drive the
  // candidates.
  function keepAnonymous(source: ProjectRepository) {
    stopAnonymousCatalog?.();
    stopAnonymousCatalog = source.onCatalogChange(() => {
      void queryClient.invalidateQueries({
        queryKey: ["anonymous-claims", deployment],
      });
      void leaveIfDeleted(source);
    });
    setAnonymousRepo(source);
  }
  if (activeUserId)
    keepAnonymous(
      new ProjectRepository({ deployment, namespace: ANONYMOUS_NAMESPACE }),
    );

  const initializeMutation = createMutation(() => ({
    mutationKey: ["workspace", "initialize"],
    mutationFn: performInitializeWorkspace,
  }));
  const initializeWorkspace = () => initializeMutation.mutateAsync();
  const accountMutation = createMutation(() => ({
    mutationKey: ["workspace", "account"],
    mutationFn: performAccountChanged,
  }));
  const accountChanged = (state: SessionState) => {
    if (state.status === "authenticated" || state.status === "anonymous")
      identify(state.user);
    return accountMutation.mutateAsync(state);
  };
  const swapMutation = createMutation(() => ({
    mutationKey: ["workspace", "swap"],
    mutationFn: performSwap,
  }));
  const switchMutation = createMutation(() => ({
    mutationKey: ["workspace", "switch"],
    mutationFn: performSwitch,
  }));
  const openMutation = createMutation(() => ({
    mutationKey: ["project", "open"],
    mutationFn: performOpenProject,
  }));
  const createMutationState = createMutation(() => ({
    mutationKey: ["project", "create"],
    mutationFn: performCreateNewProject,
  }));
  const createNewProject = () => {
    if (!createMutationState.isPending) createMutationState.mutate();
  };
  const saveMutation = createMutation(() => ({
    mutationKey: ["project", "save"],
    mutationFn: performSave,
  }));
  const save = () => {
    if (!saveMutation.isPending) saveMutation.mutate();
  };
  const recoveryMutation = createMutation(() => ({
    mutationKey: ["workspace", "recover"],
    mutationFn: performRetryLocalSaving,
  }));
  const retryLocalSaving = () => recoveryMutation.mutateAsync();
  const retryLocal = () =>
    void retryLocalSaving().catch(() =>
      setStorageMessage(
        "Browser storage is still unavailable. Free up space and retry.",
      ),
    );
  const retryCloud = () => {
    if (account().status === "expired") void auth.check();
    else cloud?.retry();
  };
  const loadMutation = createMutation(() => ({
    mutationKey: ["project", "load-menu"],
    mutationFn: performOpenLoad,
  }));
  const openLoad = () => {
    if (!loadMutation.isPending) loadMutation.mutate();
  };
  const exportMutation = createMutation(() => ({
    mutationKey: ["project", "export"],
    mutationFn: performExportCurrentProject,
  }));
  const exportCurrentProject = () => {
    if (!fileBusy()) exportMutation.mutate();
  };
  const importMutation = createMutation(() => ({
    mutationKey: ["project", "import"],
    mutationFn: performImportProjectFromFile,
  }));
  const importProjectFromFile = () => {
    if (!fileBusy()) importMutation.mutate();
  };
  const viewportMutation = createMutation(() => ({
    mutationKey: ["project", "viewport"],
    scope: { id: "viewport" },
    mutationFn: ({
      owner,
      id,
      value,
    }: {
      owner: ProjectRepository;
      id: string;
      value: ViewportPreference;
    }) => owner.setPreference(`project/${id}/view`, value),
  }));

  function startCloud() {
    if (
      auth.state.status !== "authenticated" ||
      cloud ||
      disposed ||
      authNavigationPending()
    )
      return;
    const owner = repository;
    cloud = new CloudWorkspace(
      owner,
      (status) => {
        if (repository !== owner || disposed) return;
        setCloudStatus(status);
        if (status?.status === "auth") {
          auth.expire();
          // A cookie may now belong to another account. Only /me can decide
          // whether to switch workspaces or keep this account expired.
          void auth.check();
        }
      },
      () => {
        void queryClient.invalidateQueries({
          queryKey: catalogKey(owner.names.catalog),
        });
      },
      undefined,
      queryClient,
      {
        // The open map's kept copy is announced as it takes the screen.
        onKept: (name, kept, foreign) => {
          if (repository !== owner || disposed) return;
          showNotice({
            message: foreign
              ? sameIdMessage(name, kept.name)
              : `Changes to “${truncate(name, 24)}”, deleted on another device, are in a copy, “${keptLabel(kept.name)}”.`,
          });
        },
        // A new name being typed is a change, kept with the map's copy, as
        // is an idea being written.
        drafting: () => {
          const name = projectNameDraft()?.trim();
          return (!!name && name !== view().name()) || typedSinceWriting();
        },
      },
    );
    if (activeHandle && handleRepository === owner)
      cloud.activate(activeHandle);
  }

  // One of the account's maps this browser has not downloaded yet, such as
  // one just made on another device, comes down before it is called
  // missing. Whether it is here now. A miss is asked again after a moment,
  // as the map may reach the cloud just after the link to it, then only
  // once a minute.
  function fetchAccountMap(owner: ProjectRepository, id: string) {
    const ownerId = Number(owner.scope.namespace.replace("account-", ""));
    if (owner.scope.namespace !== accountNamespace(ownerId))
      return Promise.resolve(false);
    return queryClient
      .fetchQuery({
        queryKey: ["cloud-map", owner.names.catalog, id],
        queryFn: ({ signal }) =>
          fetchCloudProject(
            owner,
            new LoroApi(undefined, undefined, ownerId, queryClient),
            id,
            AbortSignal.any([
              signal,
              AbortSignal.timeout(CLOUD_CATALOG_TIMEOUT_MS),
            ]),
          ),
        staleTime: (query) =>
          query.state.dataUpdateCount < 5 ? 2_000 : 60_000,
        gcTime: 120_000,
        retry: false,
      })
      .catch(() => false);
  }

  function ephemeralDocument() {
    const draft = createProjectDocument(
      crypto.randomUUID(),
      generateProjectName([]),
      { text: "New idea" },
    );
    draftVersion = draft.version();
    return draft;
  }

  // The one commit point for putting a map on screen. Nothing async runs
  // between the `unless` check, the merge and setDoc, so what the user sees
  // is never a moment behind what is saved. Returns whether it committed.
  async function activate(
    handle: ProjectHandle,
    owner = repository,
    {
      keepView = false,
      merge,
      unless,
      adopted = false,
    }: {
      // Keep selection, folds and viewport: the map on screen stays the same.
      keepView?: boolean;
      merge?: () => Uint8Array;
      unless?: () => boolean;
      adopted?: boolean;
    } = {},
  ): Promise<boolean> {
    const request = ++activation;
    if (disposed || !owned(owner)) {
      await handle.close();
      return false;
    }
    cloud?.detach();
    const previous = activeHandle;
    const previousOwner = handleRepository;
    // Set when this map is not going on screen after all. Checked before the
    // project name is touched, so a map that is turned away interrupts nothing.
    const declined = () => {
      if (unless?.()) {
        if (previous && previousOwner === repository) cloud?.activate(previous);
        return handle.close().then(() => false);
      }
      // An edited placeholder is the user's map: it is kept, and the map that
      // was about to open stays in the Load list. The adopted handle shares
      // the placeholder's UUID, which ends the recursion.
      if (
        !adopted &&
        !activeHandle &&
        doc().version() !== draftVersion &&
        handle.id !== doc().id
      )
        return handle.close().then(() => adoptDraft(repository));
    };
    const early = declined();
    if (early) return early;
    if (!keepView) finishProjectName();
    let unsaved = false;
    try {
      if (previous && previous !== handle) await previous.flush();
    } catch (error) {
      // A swap carries the edits through the merge below, so the old handle
      // is parked for recovery instead of giving up.
      if (!keepView) {
        await handle.close();
        if (previous && previousOwner === repository) cloud?.activate(previous);
        throw error;
      }
      unsaved = true;
    }
    if (composing()) await until(() => !composing());
    if (disposed || request !== activation || !owned(owner)) {
      await handle.close();
      return false;
    }
    // A name typed during the flush commits into the current map and counts
    // as an edit.
    if (!keepView) finishProjectName();
    const late = declined();
    if (late) return late;
    if (merge) handle.doc.merge(merge(), ORIGIN.import);
    // The session memo decides ownership of the new doc inside setDoc, so the
    // handle must already be the active one.
    handleRepository = owner;
    activeHandle = handle;
    batch(() => {
      setActiveOwner(owner);
      if (!keepView) resetProjectUi();
      setDoc(handle.doc);
      setStorageReady(true);
      if (owner === repository) cloud?.activate(handle);
      setSavingHandle(handle);
    });
    if (previous && previous !== handle) {
      if (unsaved) {
        parked.add({
          repository: previousOwner,
          save: saveAndClose(previous),
        });
        setRecoveryPending(true);
      } else await previous.close();
    }
    if (adopted) {
      await handle.flush();
      await handle.refreshMetadata();
    }
    if (keepView) return true;
    try {
      const preference = await queryClient.fetchQuery({
        queryKey: ["project-view", owner.names.catalog, handle.id],
        queryFn: async () =>
          (await owner.preference(`project/${handle.id}/view`)) ?? null,
        gcTime: 0,
      });
      if (request !== activation || disposed || !owned(owner)) return true;
      if (preference && typeof preference === "object") {
        const view = preference as ViewportPreference;
        setLayoutAnchor(view.anchor);
        setLeft(view.left);
        setTop(view.top);
        setZoom(view.zoom);
        if (Array.isArray(view.collapsed))
          setCollapsedIds(
            new Set(view.collapsed.filter((id) => typeof id === "string")),
          );
      }
    } catch {
      // A missing local viewport preference does not prevent opening content.
    }
    return true;
  }

  // Persists the placeholder under its own UUID and keeps it on screen. The
  // snapshot is taken at the commit point, so keystrokes typed while the
  // project opened are included.
  async function adoptDraft(owner: ProjectRepository, remember = true) {
    const current = doc();
    const handle = await owner.open(current.id, { remember });
    return activate(handle, owner, {
      adopted: true,
      keepView: true,
      merge: () => current.snapshot(),
      // A stored map that arrived meanwhile has already replaced the draft.
      unless: () => doc() !== current,
    });
  }

  // A new map opens with its first idea selected, ready for typing or Tab.
  function selectFirstIdea() {
    const root = forest()[0]?.id;
    if (root) setSelectedId(root);
  }

  // A new browser has no local projects for an account, so its cloud catalog
  // decides which map opens; otherwise every sign-in on a new device added an
  // empty map. Null means the account has no cloud maps; undefined, that the
  // lookup could not run.
  async function openLatestCloud(target: ProjectRepository) {
    const ownerId = activeUserId;
    if (
      target !== repository ||
      disposed ||
      !ownerId ||
      target.scope.namespace !== accountNamespace(ownerId) ||
      navigator.onLine === false
    )
      return;
    const deadline = AbortSignal.timeout(CLOUD_CATALOG_TIMEOUT_MS);
    try {
      return await queryClient.fetchQuery({
        queryKey: [...CLOUD_LOOKUP_KEY, target.names.catalog],
        queryFn: ({ signal }) =>
          openLatestCloudProject(
            target,
            new LoroApi(undefined, undefined, ownerId, queryClient),
            AbortSignal.any([signal, deadline]),
          ),
        retry: (count, error) =>
          count < 2 &&
          !deadline.aborted &&
          !(error instanceof SyncError && error.kind !== "retry"),
        retryDelay: (attempt) => 500 * 2 ** attempt,
        gcTime: 0,
      });
    } catch {
      return;
    }
  }

  // The first of these maps that can be read. One damaged map must not stand
  // between the user and the rest; only when none opens does the error surface.
  async function openFirstReadable(owner: ProjectRepository, ids: string[]) {
    let failure: unknown;
    for (const id of ids) {
      if (!owned(owner) || disposed) return;
      try {
        return await owner.open(id);
      } catch (error) {
        failure = error;
      }
    }
    if (failure && owned(owner) && !disposed) throw failure;
  }

  // The map that opens first replaces the whole screen, so it waits while the
  // user is busy on the placeholder. An edit ends the wait: the placeholder is
  // then the map, whether or not the user has left the editor.
  function untilFree() {
    const placeholder = untrack(doc);
    return until(() => {
      historyRevision();
      return (
        doc() !== placeholder || doc().version() !== draftVersion || !occupied()
      );
    });
  }
  // Save or another action may put the placeholder in storage while the first
  // map is still opening; that map then stays where it is.
  const adopted = () => !!activeHandle;
  async function arrive(handle: ProjectHandle, owner: ProjectRepository) {
    await untilFree();
    return activate(handle, owner, { unless: adopted });
  }

  // Opens one of this browser's anonymous maps under the account: the
  // remembered one when it is among them, else the first. The migration
  // swaps it to its account copy later.
  async function openAnonymous(
    source: ProjectRepository,
    entries: CatalogEntry[],
  ) {
    const remembered = await source.latestProject();
    const handle = await openFirstReadable(
      source,
      entries
        .map((entry) => entry.id)
        .sort((a, b) => +(b === remembered) - +(a === remembered)),
    ).catch(() => undefined);
    if (!handle) return false;
    if (!owned(source) || disposed) {
      await handle.close();
      return false;
    }
    setLookupArmed(true);
    await arrive(handle, source);
    return true;
  }

  // Which of this tab's repositories keeps the map `id`: the workspace, or
  // the anonymous one beside an account. Undefined when neither lists it, as
  // for a map deleted since or one kept by another account.
  async function ownerOf(id: string, target = repository) {
    const lists = async (owner: ProjectRepository) =>
      (await owner.list().catch(() => [])).some((entry) => entry.id === id);
    if (await lists(target)) return target;
    const source = anonymousRepo();
    if (source && source !== target && (await lists(source))) return source;
    if (await fetchAccountMap(target, id)) return target;
  }

  // The first map opens from the address when it names one this browser
  // keeps; otherwise the usual map opens and a notice says why.
  async function openLatestOrCreate(target = repository) {
    const requested = requestedMap;
    if (requested) {
      const owner = await ownerOf(requested, target);
      if (target !== repository || disposed) return;
      requestedMap = undefined;
      const handle = await owner?.open(requested).catch(() => undefined);
      if (handle && owner) {
        if (!owned(owner) || disposed) {
          await handle.close();
          return;
        }
        if (owner !== target) setLookupArmed(true);
        await arrive(handle, owner);
        return;
      }
    }
    await openUsualMap(target);
    if (requested && target === repository && !disposed)
      showNotice({ message: MAP_NOT_HERE });
  }

  async function openUsualMap(target: ProjectRepository) {
    const latest = await target.latestProject();
    if (target !== repository || disposed) return;
    const local = (await target.list()).sort(newestFirst);
    if (target !== repository || disposed) return;
    let unreadable = false;
    const stored = [
      ...new Set([...(latest ? [latest] : []), ...local.map(({ id }) => id)]),
    ];
    if (stored.length) {
      // None readable: the cases below still give the user a map to work in.
      const handle = await openFirstReadable(target, stored).catch(
        () => undefined,
      );
      if (handle) {
        await arrive(handle, target);
        return;
      }
      if (target !== repository || disposed) return;
      unreadable = true;
    }
    const source = anonymousRepo();
    const userId = activeUserId;
    if (source && userId) {
      // Pending anonymous work opens before anything is created: a reload
      // after sign-in lands here while the copy into the account is still
      // hidden.
      const candidates = await claimCandidates(source, userId);
      if (target !== repository || disposed || activeHandle) return;
      if (
        await openAnonymous(
          source,
          candidates.filter((entry) => entry.claim?.phase !== "complete"),
        )
      )
        return;
      const existing = await openLatestCloud(target);
      // A placeholder adopted during the lookup is the user's map now.
      if (target !== repository || disposed || activeHandle) {
        await existing?.close();
        return;
      }
      if (existing) {
        await arrive(existing, target);
        return;
      }
      // An untouched anonymous map is a better first map than another empty
      // one. It becomes the account's first if the cloud has none, and can
      // still be swapped for the latest if the lookup got no answer.
      if (
        await openAnonymous(
          source,
          (await source.list()).filter(
            (entry) => entry.saving?.local !== false,
          ),
        )
      )
        return;
      if (target !== repository || disposed || activeHandle) return;
    }
    await untilFree();
    if (activeHandle) return;
    // The placeholder is the first map, so nothing can race it into a second.
    const untouched = doc().version() === draftVersion;
    // Stored maps that did not open may only be slow, so an empty stand-in
    // does not take over as the map the next visit opens.
    await adoptDraft(target, !(unreadable && untouched));
    if (target !== repository || disposed) return;
    if (untouched && !occupied()) {
      focusMap();
      selectFirstIdea();
    }
    track("project_created", { trigger: "first_open" });
  }

  async function performInitializeWorkspace() {
    await auth.hydrate();
    if (disposed) return;
    try {
      if (auth.state.user?.id !== activeUserId)
        await accountChanged(auth.state);
      else {
        setAccount(auth.state);
        watchCatalog(repository);
        await openLatestOrCreate(repository);
      }
    } finally {
      // After the first open, so a sign-in finds the map it has to keep; but
      // a map that cannot open must not stop the session check.
      if (!disposed) auth.start();
    }
  }

  function watchCatalog(owner: ProjectRepository) {
    stopCatalog = owner.onCatalogChange(() => {
      void queryClient.invalidateQueries({
        queryKey: catalogKey(owner.names.catalog),
      });
      // A linked map renamed, deleted or changed elsewhere, also while the
      // picker lists the maps.
      void queryClient.invalidateQueries({
        queryKey: ["map-looks", owner.names.catalog],
      });
      void queryClient.invalidateQueries({
        queryKey: ["map-choices", owner.names.catalog],
      });
      void queryClient.invalidateQueries({
        queryKey: ["map-backlinks", owner.names.catalog],
      });
      void leaveIfDeleted(owner);
    });
    void queryClient.invalidateQueries({
      queryKey: catalogKey(owner.names.catalog),
    });
  }

  async function retireWorkspace(
    owner: ProjectRepository,
    save?: () => Promise<void>,
  ) {
    owner.detach();
    if (save)
      try {
        await save();
      } catch {
        parked.add({ repository: owner, save });
        if (!disposed) setRecoveryPending(true);
        return;
      }
    await owner.close();
  }

  function refreshClaims() {
    if (disposed) return Promise.resolve();
    return queryClient.invalidateQueries({
      queryKey: ["anonymous-claims", deployment],
    });
  }

  // Signing in from an untouched map opens the account's own latest map
  // instead of copying the seed: this device's newest, else the cloud's,
  // looked up in the background. Local state is read before discovery can
  // fill the catalog with imports, which would hide the most recent map.
  async function settleSignIn(target: ProjectRepository) {
    if (!openPristine()) return;
    const localLatest = await target.latestProject();
    const local = (await target.list()).sort(newestFirst);
    if (target !== repository || disposed || !openPristine()) return;
    const ids = [
      ...new Set([
        ...(localLatest ? [localLatest] : []),
        ...local.map(({ id }) => id),
      ]),
    ];
    if (!ids.length) {
      setLookupArmed(true);
      return;
    }
    // The commit waits for a pause in typing; cloud discovery need not.
    if (!switchMutation.isPending) switchMutation.mutate(ids);
  }

  // When the map was taken from under the keys by something the user didn't
  // do here (another tab or device deleting it, Back with the picker open):
  // an Enter meant for what was there makes no idea in what replaced it.
  let takenAt = Number.NEGATIVE_INFINITY;
  let takingMap = false;
  // A blank map giving way to the account's newest follows another tab's
  // account change: that switch takes the map from under the keys, whichever
  // switch makes it, even one started before, and however long the
  // account's maps take to read. A change made here, or the switch, ends it.
  let switchTakes = false;
  async function performAccountChanged(state: SessionState) {
    // Another tab's change reaches here twice, the second time as this
    // tab's own check: only a change of account made here ends the window.
    if (state.elsewhere) switchTakes = true;
    else if (state.user?.id !== activeUserId) switchTakes = false;
    if (disposed) return;
    setAccount(state);
    const nextUserId = state.user?.id;
    if (state.status !== "authenticated" || nextUserId !== activeUserId) {
      cloud?.destroy();
      cloud = undefined;
      setCloudStatus(
        state.status === "expired"
          ? { status: "auth", message: state.message ?? "Sign in again." }
          : undefined,
      );
    }
    if (nextUserId === activeUserId) {
      startCloud();
      void refreshClaims();
      return;
    }
    // A picker open over the old account's map would choose among, or make
    // a map in, the wrong account: it closes, and its Enter makes nothing.
    if (untrack(linking)) {
      takenAt = performance.now();
      finishLinking();
    }
    // So do the Share and Delete dialogs, which would act on the old
    // account's map, or hold back the map that takes its place.
    if (state.elsewhere)
      batch(() => {
        setShowShare(false);
        setDeleteOpen(false);
      });
    activation++;
    // Ends a new browser's cloud lookup and a running migration when their
    // account leaves; a key change alone would not stop them.
    void queryClient.cancelQueries({ queryKey: CLOUD_LOOKUP_KEY });
    void queryClient.cancelQueries({ queryKey: migrationKey });
    saveView.clear();
    stopCatalog?.();
    const previousRepository = repository;
    const previousHandle = activeHandle;
    const previousOwner = handleRepository;
    const previousAnonymous = anonymousRepo();
    activeUserId = nextUserId;
    const nextRepository = new ProjectRepository({
      deployment,
      namespace: nextUserId
        ? accountNamespace(nextUserId)
        : ANONYMOUS_NAMESPACE,
    });
    void queryClient.cancelQueries({
      queryKey: catalogKey(previousRepository.names.catalog),
    });
    queryClient.removeQueries({
      queryKey: catalogKey(previousRepository.names.catalog),
    });
    repository = nextRepository;
    setWorkspace(nextRepository);
    setStorageMessage("");
    setLookupNull(false);
    setLookupArmed(false);
    if (
      nextUserId &&
      previousHandle &&
      previousOwner.scope.namespace === ANONYMOUS_NAMESPACE
    ) {
      // Signing in keeps the map the user is looking at: it stays open and
      // saving locally while its copy into the account is made behind the
      // scenes, and the swap to that copy waits for a pause in typing.
      if (previousRepository !== previousOwner)
        void retireWorkspace(previousRepository);
      keepAnonymous(previousOwner);
      watchCatalog(nextRepository);
      await settleSignIn(nextRepository);
      if (repository === nextRepository && !disposed) {
        startCloud();
        void refreshClaims();
        announceOtherTab(state);
      }
      return;
    }
    finishWriting();
    finishProjectName();
    handleRepository = nextRepository;
    activeHandle = undefined;
    setActiveOwner(nextRepository);
    setSavingHandle(undefined);
    // An edited placeholder is the user's map. Signing in carries an anonymous
    // one into the account; any other change of account leaves it behind.
    const edited = !previousHandle && doc().version() !== draftVersion;
    const followsSignIn =
      edited &&
      !!nextUserId &&
      previousRepository.scope.namespace === ANONYMOUS_NAMESPACE;
    // Another tab signed out or in: the map goes from under the keys, and an
    // Enter meant for it makes nothing in the next one. Only an edited
    // placeholder stays, carried into the account.
    if (!followsSignIn && (previousHandle || state.elsewhere)) takingMap = true;
    const leftBehind =
      edited && !followsSignIn
        ? saveDraft(previousRepository.scope, doc().id, doc().snapshot())
        : undefined;
    if (!followsSignIn) {
      resetProjectUi();
      setDoc(ephemeralDocument());
    }
    setStorageReady(false);
    stopAnonymousCatalog?.();
    stopAnonymousCatalog = undefined;
    setAnonymousRepo(undefined);
    const saveOn = (owner: ProjectRepository) =>
      previousHandle && previousOwner === owner
        ? saveAndClose(previousHandle)
        : undefined;
    void retireWorkspace(
      previousRepository,
      saveOn(previousRepository) ?? leftBehind,
    );
    if (previousAnonymous && previousAnonymous !== previousRepository)
      void retireWorkspace(previousAnonymous, saveOn(previousAnonymous));
    if (nextUserId)
      keepAnonymous(
        new ProjectRepository({ deployment, namespace: ANONYMOUS_NAMESPACE }),
      );
    watchCatalog(nextRepository);
    try {
      await openLatestOrCreate(nextRepository);
    } catch {
      if (repository === nextRepository && !disposed)
        setStorageMessage(
          "Could not open this account’s local maps. Retry local saving.",
        );
    } finally {
      takingMap = false;
    }
    if (repository === nextRepository && !disposed) {
      startCloud();
      void refreshClaims();
      announceOtherTab(state);
    }
  }
  // A sign-in or sign-out in another tab, said here. It replaces an older
  // such notice.
  function announceOtherTab(state: SessionState) {
    if (!state.elsewhere) return;
    // A sign-in arrives first as a session still being checked.
    const user = state.status !== "expired" && state.user;
    if (!user && state.status !== "anonymous") return;
    showNotice({
      message: user
        ? `Signed in as ${truncate(user.name || user.email || "another account", 40)} in another tab`
        : "Signed out in another tab",
    });
  }

  function until(ready: () => boolean) {
    return new Promise<void>((resolve) => {
      createReactiveRoot((dispose) => {
        createEffect(() => {
          if (!ready()) return;
          dispose();
          resolve();
        });
      });
    });
  }
  // The swap waits for a pause in typing rather than interrupting the user.
  const typing = () => writing() || projectNameDraft() !== undefined;
  const untilIdle = () => until(() => !typing());
  // Opening another map replaces the whole screen, so it also waits for the
  // search or panel the user is in.
  const occupied = () =>
    typing() ||
    fieldFocused() ||
    searchOpen() ||
    showLoad() ||
    overlayOpen() ||
    composing();

  // Moves the screen from the anonymous map to its account copy without the
  // user noticing: between two keystrokes, keeping selection and viewport.
  // Edits made since the copy travel with the merge.
  async function performSwap({
    sourceId,
    targetId,
  }: {
    sourceId: string;
    targetId: string;
  }) {
    const source = anonymousRepo();
    const owner = repository;
    const anonymousHandle = activeHandle;
    if (
      !source ||
      !anonymousHandle ||
      anonymousHandle.id !== sourceId ||
      handleRepository !== source
    )
      return;
    // A sign-out being saved must not find the screen changed under it.
    const unchanged = () =>
      !disposed &&
      !authNavigationPending() &&
      repository === owner &&
      activeHandle === anonymousHandle &&
      handleRepository === source;
    while (unchanged()) {
      await untilIdle();
      if (!unchanged()) return;
      const target = await owner.open(targetId);
      if (
        await activate(target, owner, {
          keepView: true,
          merge: () => anonymousHandle.doc.snapshot(),
          unless: () => authNavigationPending() || typing(),
        })
      )
        return;
    }
  }

  // Opens the account's latest map in place of an untouched anonymous one,
  // between two keystrokes rather than never: a refusal while the user is
  // typing is retried at the next pause, as the swap does.
  async function performSwitch(ids: string[]) {
    // Asked for after another tab's change, the swap takes the map from
    // under the keys however long a dialog holds it back.
    const taking = switchTakes;
    const owner = repository;
    const source = anonymousRepo();
    const seed = activeHandle;
    const unchanged = () =>
      !disposed &&
      repository === owner &&
      activeHandle === seed &&
      handleRepository === source &&
      openPristine();
    while (unchanged()) {
      await until(() => !occupied());
      if (!unchanged()) return;
      const handle = await openFirstReadable(owner, ids).catch(() => undefined);
      // Nothing readable here: the seed stays, and only the cloud can decide.
      if (!handle) {
        setLookupArmed(true);
        return;
      }
      // activate closes the handle itself when it refuses.
      takingMap = taking || switchTakes;
      try {
        if (await activate(handle, owner, { unless: pristineUnless })) {
          switchTakes = false;
          return;
        }
      } finally {
        takingMap = false;
      }
    }
  }

  // The document is the only writable project content. Everything else here
  // (selection, viewport, measurements, drag previews) is local UI state.
  const [doc, setDoc] = createSignal(ephemeralDocument());
  const [historyRevision, setHistoryRevision] = createSignal(0);
  // Read synchronously, even inside a batch, to tie notices to history.
  let historyCount = 0;
  let editorSelection: TextSelection | undefined;
  // Whether a stored map is on screen. Until then the canvas shows a
  // placeholder that is a real draft: its first edit makes it the map.
  const [storageReady, setStorageReady] = createSignal(false);
  const [savingHandle, setSavingHandle] = createSignal<ProjectHandle>();
  const localSave = createLocalSave(savingHandle);
  const [storageMessage, setStorageMessage] = createSignal("");
  const saveDot = () =>
    saveIndicator({
      local: saving().local && storageReady(),
      localStatus: localSave.status(),
      cloud: cloudStatus(),
      recovering: recoveryPending(),
    });
  const cloudProblem = () => {
    const status = cloudStatus();
    return status && "message" in status ? status.message : "";
  };
  const [saveErrorOpen, setSaveErrorOpen] = createSignal(false);
  // The dialog that asks before the open map is deleted.
  const [deleteOpen, setDeleteOpen] = createSignal(false);
  // A retry that turns the dot yellow leaves the details open; a save closes them.
  createEffect(() => {
    if (saveDot().tone !== "error" && saveDot().tone !== "saving")
      setSaveErrorOpen(false);
  });
  const saveProblems = () =>
    [
      localSave.message() &&
        `${localSave.message()} Export a backup to keep your changes.`,
      cloudProblem(),
      recoveryPending() &&
        "Edits from the previous account could not be saved. They remain in memory; retry before leaving.",
    ].filter((problem) => !!problem) as string[];
  createEffect(
    on(
      localSave.status,
      (status) => {
        if (status === "done" && saving().local) setStorageMessage("");
      },
      { defer: true },
    ),
  );
  const session = createMemo(() => {
    const current = doc();
    const handle = activeHandle?.doc === current ? activeHandle : undefined;
    const view = createProjectView(current);
    const undo = new EditHistory<UndoSelection>(current);
    let selectionBefore: UndoSelection = { writing: false };
    const captureSelection = (): UndoSelection => ({
      id: selectedId(),
      ...(multiSelected() &&
        (allSelected()
          ? { all: { focus: focusId() } }
          : { runAnchor: runAnchor() })),
      writing: writing(),
      ...(editorSelection && { text: { ...editorSelection } }),
    });
    const beforeChange = () => {
      selectionBefore = captureSelection();
    };
    current.on("beforeChange", beforeChange);
    undo.onRecord((entry) => {
      historyCount++;
      setHistoryRevision((n) => n + 1);
      entry.before = selectionBefore;
      queueMicrotask(() => (entry.after = captureSelection()));
    });
    undo.onRestore(({ entry, direction }) => {
      historyCount++;
      setHistoryRevision((n) => n + 1);
      const selection = direction === "undo" ? entry.before : entry.after;
      if (!selection) return;
      // Undo from inside the notes panel keeps the person writing there
      // instead of reopening the idea's title editor on the map.
      const resumeWriting =
        selection.writing &&
        !document.activeElement?.matches(
          '[aria-label="Idea notes"], textarea[aria-label="Idea title"]',
        );
      batch(() => {
        setSelectedId(selection.id);
        // Select-all covered the view it was made in; another view would
        // stretch it over ideas that were never selected.
        if (selection.all) setAllSelected(selection.all.focus === focusId());
        else setRunAnchor(selection.runAnchor);
      });
      setWriting(resumeWriting);
      editorSelection = selection.text;
      if (resumeWriting && selection.text) {
        queueMicrotask(() => {
          const editor = canvas.querySelector<HTMLTextAreaElement>(
            '[aria-label="Node text"]',
          );
          if (!editor) return;
          editor.focus({ preventScroll: true });
          const start = Math.min(
            selection.text?.start ?? 0,
            editor.value.length,
          );
          const end = Math.min(
            selection.text?.end ?? start,
            editor.value.length,
          );
          editor.setSelectionRange(start, end, selection.text?.direction);
        });
      }
    });
    untrack(() => props.onDocument?.(current));
    onCleanup(() => {
      undo.destroy();
      current.off("beforeChange", beforeChange);
      // Handle lifetime belongs to the workspace; failed writes stay recoverable.
      if (!handle) current.destroy();
    });
    return { doc: current, view, undo };
  });
  const view = () => session().view;
  const forest = () => view().forest();

  // How the open map looks and where it is kept: what it sets for itself,
  // else what is set for all maps. They belong to the repository that owns
  // the map, and an account's also sync with the cloud. See preferences.ts.
  const preferencesKey = (owner: ProjectRepository) =>
    ["preferences", owner.names.catalog] as const;
  const preferencesSyncKey = (owner: ProjectRepository) =>
    ["preferences-sync", owner.names.catalog] as const;
  const preferenceQuery = createQuery(() => {
    const owner = activeOwner();
    const id = doc().id;
    return {
      queryKey: [...preferencesKey(owner), id],
      queryFn: () => owner.preferences.levels(id),
      // The previous values stand in while these load, so the canvas is
      // never suspended (see keepList).
      placeholderData: (previous?: PreferenceLevels) =>
        previous ?? NO_PREFERENCES,
    };
  });
  // The person's own preferences for all maps, such as the theme, belong to
  // the workspace: the signed-in account's, even while a map made before
  // sign-in is open.
  const ownQuery = createQuery(() => {
    const owner = workspace();
    return {
      queryKey: [...preferencesKey(owner), null],
      queryFn: () => owner.preferences.levels(),
      placeholderData: (previous?: PreferenceLevels) =>
        previous ?? NO_PREFERENCES,
    };
  });
  // Changes from other tabs, and from the cloud, come through the repository.
  createEffect(() => {
    for (const owner of new Set([activeOwner(), workspace()]))
      onCleanup(
        owner.onPreferenceChange(
          () =>
            void queryClient.invalidateQueries({
              queryKey: preferencesKey(owner),
            }),
        ),
      );
  });
  const preferenceLevels = () => preferenceQuery.data ?? NO_PREFERENCES;
  const preferences = createMemo(() => resolvePreferences(preferenceLevels()));
  const saving = () => savingOf(preferences());
  // The signed-in account's own repository sends what changed here and takes
  // what changed elsewhere; again on focus and when back online. It is the
  // workspace, whichever map is open.
  const syncedAccount = (owner: ProjectRepository) => {
    const state = account();
    const userId =
      state.status === "authenticated" ? state.user?.id : undefined;
    return userId !== undefined &&
      owner.scope.namespace === accountNamespace(userId)
      ? userId
      : undefined;
  };
  createQuery(() => {
    const owner = workspace();
    const userId = syncedAccount(owner);
    return {
      // Again when the open map moves into the account, bringing its own.
      queryKey: [
        ...preferencesSyncKey(owner),
        userId ?? null,
        activeOwner().names.catalog,
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (userId === undefined) return false;
        await syncAccountPreferences(
          owner.preferences,
          new LoroApi(undefined, undefined, userId, queryClient),
          signal,
          analyticsEnabled ? untrack(consent) : "pending",
          untrack(seedTheme),
        );
        return true;
      },
      enabled: userId !== undefined,
      // Quick retries, then focus and reconnect take over.
      retry: (count, error) =>
        count < QUICK_RETRIES &&
        !(error instanceof SyncError && error.kind === "auth"),
      retryDelay: saveRetryDelay,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
  });
  const refreshPreferences = (owner: ProjectRepository) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: preferencesKey(owner) }),
      queryClient.invalidateQueries({ queryKey: preferencesSyncKey(owner) }),
    ]);
  // Shows changes at once, before they are stored.
  async function showPreferenceChanges(
    owner: ProjectRepository,
    projectId: string | null,
    changes: PreferenceChanges,
  ) {
    const queryKey = [...preferencesKey(owner), projectId];
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<PreferenceLevels>(queryKey, (levels) =>
      applyPreferenceChanges(levels ?? NO_PREFERENCES, projectId, changes),
    );
  }
  const preferenceMutation = createMutation(() => ({
    mutationKey: ["preferences", "change"],
    scope: { id: "preferences" },
    mutationFn: ({
      owner,
      changes,
    }: {
      owner: ProjectRepository;
      projectId: string | null;
      changes: PreferenceChanges;
    }) => owner.preferences.change(changes),
    onMutate: ({ owner, projectId, changes }) =>
      showPreferenceChanges(owner, projectId, changes),
    onError: () =>
      setStorageMessage(
        "Could not save this preference. Free up browser storage and retry.",
      ),
    onSettled: (_data, _error, { owner }) => refreshPreferences(owner),
  }));
  function changePreferences(changes: PreferenceChanges) {
    preferenceMutation.mutate({
      owner: activeOwner(),
      projectId: doc().id,
      changes,
    });
  }
  // An older map keeps preferences in its document; they become its own the
  // first time it opens.
  const legacyMutation = createMutation(() => ({
    mutationKey: ["preferences", "legacy"],
    scope: { id: "preferences" },
    mutationFn: ({
      owner,
      current,
      legacy,
    }: {
      owner: ProjectRepository;
      current: ProjectDocument;
      legacy: LegacyPreferences;
    }) =>
      adoptLegacyPreferences(owner.preferences, current.id, legacy, () => {
        if (current.ready) forgetLegacyPreferences(current);
      }),
    onSettled: (_data, _error, { owner }) => refreshPreferences(owner),
  }));
  createEffect(
    on(
      () => [view().legacy(), activeOwner()] as const,
      ([legacy, owner]) => {
        if (legacy) legacyMutation.mutate({ owner, current: doc(), legacy });
      },
    ),
  );
  // The answer about analytics follows a signed-in account: one given on
  // another device applies here, and one given here goes to the account.
  // Signed out, the cookie keeps it.
  createEffect(() => {
    const owner = activeOwner();
    if (!analyticsEnabled || preferenceQuery.isPlaceholderData) return;
    if (syncedAccount(owner) === undefined) return;
    const stored = preferenceLevels().global.analyticsConsent;
    const chosen = untrack(consent);
    // Where the account has no answer yet, the preference sync gives it the
    // cookie's.
    if (stored && stored !== chosen) setConsent(stored);
  });
  createEffect(
    on(
      consent,
      (chosen) => {
        const owner = untrack(activeOwner);
        if (chosen === "pending" || syncedAccount(owner) === undefined) return;
        if (untrack(preferenceLevels).global.analyticsConsent !== chosen)
          changePreferences({
            set: [preferenceRow("global", null, "analyticsConsent", chosen)],
          });
      },
      { defer: true },
    ),
  );
  // The theme is the person's, on every map: one chosen on another device, or
  // by another tab, is worn here. Where none is chosen the browser keeps the
  // theme it has, and a signed-in account takes that one on its next sync if
  // it was chosen here signed out (see seedTheme).
  // While a choice made here is still being stored, what is read back may be
  // the one before it, and is not worn.
  // An account's workspace keeps its theme even while its session has
  // lapsed; only the anonymous one's is this browser's own.
  const themeFrom = () =>
    workspace().scope.namespace === ANONYMOUS_NAMESPACE ? "here" : "account";
  createEffect(() => {
    if (ownQuery.isPlaceholderData || preferenceMutation.isPending) return;
    const chosen = ownQuery.data?.global.theme;
    const from = themeFrom();
    // An account's theme already worn here becomes the account's too.
    const adopt = from === "account" && untrack(seedTheme) !== "system";
    if (chosen && (chosen !== untrack(theme) || adopt))
      applyTheme(chosen, from);
  });
  function chooseTheme(chosen: Theme) {
    const owner = workspace();
    applyTheme(chosen, themeFrom());
    preferenceMutation.mutate({
      owner,
      projectId: null,
      changes: { set: [preferenceRow("global", null, "theme", chosen)] },
    });
  }
  // Which maps the preferences dialog's Saving, Colors and Connections edit,
  // and the values it shows for them.
  const [preferenceScope, setPreferenceScope] =
    createSignal<PreferenceScope>("map");
  const scopedPreferences = () =>
    preferenceScope() === "map"
      ? preferences()
      : resolvePreferences({ global: preferenceLevels().global, map: {} });
  function setScopedPreferences(level: PreferenceLevel) {
    const scope = preferenceScope();
    const set = levelRows(scope, scope === "map" ? doc().id : null, level);
    if (set.length) changePreferences({ set });
  }
  // Only what changed is set, so a map can keep following the other one.
  function setColors(value: ColorPreferences) {
    const current = colorPreferences(scopedPreferences());
    setScopedPreferences({
      ...(!sameQuickColors(value.quick, current.quick) && {
        quickColors: value.quick,
      }),
      ...(value.newIdeas !== current.newIdeas && {
        newIdeaColor: value.newIdeas,
      }),
    });
  }
  function setLinks(style: LinkStyle) {
    setScopedPreferences({ linkStyle: style });
  }
  // The map stops setting these itself and follows the settings for all maps.
  function resetMapPreferences(names: PreferenceName[]) {
    changePreferences({
      clear: names.map((name) => ({
        scope: "map",
        projectId: doc().id,
        name,
      })),
    });
  }
  // The style panel adds to the quick colors where the map's come from.
  function addQuickColor(color: NodeColor) {
    const own = preferenceLevels().map.quickColors !== undefined;
    changePreferences({
      set: [
        preferenceRow(
          own ? "map" : "global",
          own ? doc().id : null,
          "quickColors",
          [...preferences().quickColors, color],
        ),
      ],
    });
  }

  // The map on screen while it is still the seed every map starts from. Node
  // edits change no catalog entry, so this memo on the live doc, not a catalog
  // event, is what re-evaluates the migration candidates.
  const openPristine = createMemo(() => {
    const source = anonymousRepo();
    if (!source || activeOwner() !== source) return false;
    const roots = forest();
    const [root] = roots;
    if (roots.length !== 1 || !root || root.next?.length) return false;
    return isPristineSeed(
      [
        {
          id: root.id,
          text: view().text(root.id),
          note: view().note(root.id),
          color: root.color ?? DEFAULT_NODE_COLOR,
          ...(root.position && { position: root.position }),
          ...(root.map && { map: root.map }),
          children: [],
        },
      ],
      view().name(),
      Object.keys(preferenceLevels().map).length > 0 || !!view().legacy(),
    );
  });
  // Set once the cloud lookup has said the account has no maps at all: the
  // seed then migrates to become its first one.
  const [lookupNull, setLookupNull] = createSignal(false);
  // Set when the account has no local maps, so only the cloud can decide.
  const [lookupArmed, setLookupArmed] = createSignal(false);
  const pristineUnless = () => !openPristine() || occupied();
  // The open map, when it is one of the anonymous maps.
  const openId = createMemo(() => {
    const source = anonymousRepo();
    return source && activeOwner() === source
      ? (savingHandle()?.id ?? null)
      : null;
  });
  const openInclude = () => !openPristine() || lookupNull();
  // The waiting maps are local, so listing them never depends on the account
  // check getting through; only copying them does.
  const claims = createQuery(() => {
    const userId = account().user?.id ?? activeUserId ?? null;
    const source = anonymousRepo();
    const id = openId();
    const include = openInclude();
    return {
      queryKey: ["anonymous-claims", deployment, userId, id, include],
      enabled: !!userId && !!source,
      placeholderData: keepList,
      queryFn: () =>
        userId && source
          ? claimCandidates(source, userId, id ? { open: { id, include } } : {})
          : [],
    };
  });
  createQuery(() => {
    const userId = account().user?.id;
    const source = anonymousRepo();
    return {
      queryKey: ["anonymous-late-edits", deployment, userId ?? null],
      enabled: account().status === "authenticated" && !!userId && !!source,
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: () => (userId && source ? flagLateEdits(source, userId) : false),
    };
  });
  const candidateCount = () => claims.data?.filter(waitingToCopy).length ?? 0;
  // Memory-only anonymous maps never migrate, but they stay reachable: leaving
  // one for another map must not strand it.
  const anonymousInMemory = createQuery(() => {
    const source = anonymousRepo();
    return {
      queryKey: ["anonymous-claims", deployment, "in-memory"],
      enabled: !!source,
      placeholderData: keepList,
      queryFn: async () =>
        (await source?.list())?.filter(
          (entry) => entry.saving?.local === false,
        ) ?? [],
    };
  });
  // While signed in, Load also lists the maps still waiting to migrate.
  const savedProjects = createMemo(() => {
    const own = catalog.data ?? [];
    const waiting = [
      ...(claims.data ?? []).filter(
        (entry) => entry.claim?.phase !== "complete",
      ),
      ...(anonymousInMemory.data ?? []),
    ].filter((entry) => !own.some((project) => project.id === entry.id));
    return waiting.length ? [...own, ...waiting] : own;
  });
  // Copies every anonymous map into the account, silently. The open map's
  // claim pauses before completing so this tab can swap to the copy; a
  // run repeats until it claims nothing, so a candidate that appeared mid-run
  // is not left for the next trigger.
  const migration = createQuery(() => {
    const userId = account().user?.id;
    const source = anonymousRepo();
    const destination = workspace();
    return {
      queryKey: [...migrationKey, userId ?? null],
      enabled:
        account().status === "authenticated" &&
        !!source &&
        !authNavigationPending() &&
        candidateCount() > 0,
      queryFn: async ({ signal }) => {
        if (!userId || !source) return 0;
        const api = new LoroApi(undefined, undefined, userId, queryClient);
        // A copy takes the account's preferences for all maps where they
        // match its own, so they must be the account's, not just this
        // browser's: a later pull could otherwise move a map kept out of
        // the cloud into it.
        await destination.preferences.sync(api, signal);
        let total = 0;
        // Maps the account had already, whose ones made here are copies.
        const held: string[] = [];
        for (;;) {
          const open = untrack(() => {
            const id = openId();
            return id ? { id, include: openInclude() } : undefined;
          });
          const ids = await claimAnonymousProjects(
            source,
            destination,
            userId,
            signal,
            api,
            open
              ? {
                  open: {
                    ...open,
                    beforeComplete: (sourceId, targetId) =>
                      swapMutation.mutateAsync({ sourceId, targetId }),
                  },
                  onHeld: (name) => held.push(name),
                }
              : { onHeld: (name) => held.push(name) },
          );
          total += ids.length;
          if (!ids.length) break;
        }
        if (held.length && !signal.aborted)
          showNotice({
            message:
              held.length === 1
                ? `“${truncate(held[0] || "Untitled map", 30)}” was already in your account, so the one made here is a copy.`
                : `${held.length} maps were already in your account, so the ones made here are copies.`,
          });
        return total;
      },
      // Quick retries, then the slow poll and focus refetch below take over.
      retry: (count, error) =>
        count < QUICK_RETRIES &&
        !(error instanceof SyncError && error.kind === "auth"),
      retryDelay: saveRetryDelay,
      refetchInterval: (state) =>
        state.state.status === "error" ? MIGRATION_RETRY_INTERVAL_MS : false,
      refetchOnWindowFocus: (state) => state.state.status === "error",
      refetchOnReconnect: true,
      gcTime: 0,
    };
  });
  // Candidates that appear later (another tab, an edit to the seed) start a
  // new run; a copy in progress is never cut short for them.
  createEffect(
    on(
      () => claims.data,
      (entries) => {
        if (!entries?.some(waitingToCopy)) return;
        void queryClient.invalidateQueries(
          { queryKey: migrationKey },
          { cancelRefetch: false },
        );
      },
      { defer: true },
    ),
  );
  // A tab that did not run the claim (it lost the lock, or signed in through
  // another tab) swaps once the marker says its open map is done.
  createEffect(
    on(
      () => [claims.data, authNavigationPending()] as const,
      ([entries, pending]) => {
        // A sign-out being saved leaves the screen alone; the swap follows
        // once that is abandoned.
        if (pending) return;
        const source = anonymousRepo();
        const userId = account().user?.id;
        const done = entries?.find(
          (entry) =>
            entry.id === activeHandle?.id &&
            handleRepository === source &&
            entry.claim?.phase === "complete" &&
            entry.claim.ownerId === userId,
        );
        const targetId = done?.claim?.targetId;
        if (done && targetId && !swapMutation.isPending)
          swapMutation.mutate({ sourceId: done.id, targetId });
      },
    ),
  );
  createEffect(
    on(
      () => migration.dataUpdatedAt,
      () => {
        const total = migration.data;
        if (!total) return;
        track("anonymous_maps_claimed", { count: total });
        void refreshClaims();
        cloud?.retry();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => migration.errorUpdatedAt,
      () => {
        const error = migration.error;
        if (!error) return;
        void refreshClaims();
        // The maps that did copy still have to sync.
        cloud?.retry();
        if (error instanceof SyncError && error.kind === "auth") {
          auth.expire();
          void auth.check();
        }
      },
      { defer: true },
    ),
  );
  // A new browser's cloud lookup, retried on reconnect: the account's most
  // recently changed map replaces the untouched seed, and a definite "none"
  // lets the seed become the account's first map.
  const latestLookup = createQuery(() => {
    const owner = workspace();
    const userId = account().user?.id;
    const source = anonymousRepo();
    return {
      queryKey: [...CLOUD_LOOKUP_KEY, owner.names.catalog, userId ?? null],
      enabled:
        account().status === "authenticated" &&
        !!userId &&
        !!source &&
        lookupArmed() &&
        activeOwner() === source &&
        openPristine() &&
        !lookupNull(),
      queryFn: async ({ signal }) => {
        if (!userId) return null;
        const handle = await openLatestCloudProject(
          owner,
          new LoroApi(undefined, undefined, userId, queryClient),
          AbortSignal.any([
            signal,
            AbortSignal.timeout(CLOUD_CATALOG_TIMEOUT_MS),
          ]),
        );
        if (!handle) return null;
        await handle.close();
        return { id: handle.id };
      },
      networkMode: "online" as const,
      retry: (_count, error) =>
        !(error instanceof SyncError && error.kind === "auth"),
      retryDelay: saveRetryDelay,
      refetchOnReconnect: true,
      gcTime: 0,
    };
  });
  createEffect(
    on(
      () => latestLookup.dataUpdatedAt,
      () => {
        const result = latestLookup.data;
        if (result === undefined) return;
        if (result === null) setLookupNull(true);
        else if (!switchMutation.isPending) switchMutation.mutate([result.id]);
      },
      { defer: true },
    ),
  );

  // Each command is its own undo step, never merged with typing around it.
  function command<T>(action: (doc: ProjectDocument) => T): T {
    const { doc, undo } = session();
    undo.finishGroup();
    try {
      return action(doc);
    } finally {
      undo.finishGroup();
    }
  }

  // A short-lived confirmation for actions with broad effects, offering the
  // way back next to what happened.
  const [notice, setNotice] = createSignal<Notice>();
  const hideNotice = debounce(() => setNotice(undefined), 6000);
  function showNotice(next: Notice) {
    setNotice({ ...next, revision: historyCount });
    hideNotice();
  }
  // An edit makes a notice's action (Undo, Redo) stale, so that notice goes.
  // One that only says what happened stays its time: it may tell why the
  // map changed under the keys, as a map deleted elsewhere does.
  createEffect(
    on(
      historyRevision,
      () => {
        const current = notice();
        if (current?.action && current.revision !== historyCount)
          setNotice(undefined);
      },
      { defer: true },
    ),
  );

  // Undefined while the name field is not being edited.
  const [projectNameDraft, setProjectNameDraft] = createSignal<string>();
  const [showLoad, setShowLoad] = createSignal(false);
  const [showExport, setShowExport] = createSignal(false);
  // Preferences live in the address, `?preferences=true&tab=colors`,
  // so a reload or a link opens them again and Back closes them. The editor
  // route's search is typed by its schema (see app-search.ts).
  const router = useRouter();
  const search = editorRoute.useSearch();
  const navigate = editorRoute.useNavigate();
  const preferencesInAddress = () => search().preferences === true;
  // Asked for here, by a press, they open at once. From the address alone, as
  // on a reload, they wait for the map: an open overlay holds the first map
  // back, and they would show, and change, the placeholder's preferences.
  const [preferencesAsked, setPreferencesAsked] = createSignal(false);
  const showPreferences = () =>
    preferencesInAddress() && (storageReady() || preferencesAsked());
  const preferencesTab = () => search().tab;
  // Opening adds a history entry; closing returns to the one before it when
  // this tab opened them, so Back never reopens what was just closed.
  let preferencesPushed = false;
  let preferencesClosing = false;
  function openPreferences(tab: PreferenceTab = "saving") {
    setPreferencesAsked(true);
    if (preferencesInAddress()) return setPreferencesTab(tab);
    preferencesPushed = true;
    void navigate({
      search: (prev) => ({ ...prev, preferences: true, tab }),
    });
  }
  function closePreferences() {
    // The dialog can report one close twice; the address changes once.
    if (!preferencesInAddress() || preferencesClosing) return;
    preferencesClosing = true;
    if (preferencesPushed) {
      preferencesPushed = false;
      router.history.back();
    }
    // Undefined keys leave the address.
    else
      void navigate({
        search: (prev) => ({ ...prev, preferences: undefined, tab: undefined }),
        replace: true,
      });
  }
  createEffect(() => {
    if (preferencesInAddress()) return;
    preferencesClosing = false;
    setPreferencesAsked(false);
  });
  // Tabs replace the entry: Back leaves the preferences, not the last tab.
  function setPreferencesTab(tab: PreferenceTab) {
    void navigate({ search: (prev) => ({ ...prev, tab }), replace: true });
  }
  const setShowPreferences = (open: boolean) =>
    open ? openPreferences() : closePreferences();
  const [showShare, setShowShare] = createSignal(false);
  const [showImage, setShowImage] = createSignal(false);
  const [imageScope, setImageScope] = createSignal<MapImageScope>("map");
  // Share sends people to the preferences to turn cloud saving on, and takes
  // them back once it is. An effect, not the dialog's onClose, which fires
  // twice per close. Leaving the preferences for another task clears the flag.
  let returnToShare = false;
  createEffect(
    on(
      showPreferences,
      (open) => {
        if (open || !returnToShare) return;
        returnToShare = false;
        if (saving().cloud) setShowShare(true);
      },
      { defer: true },
    ),
  );
  const [menuOpen, setMenuOpen] = createSignal(false);
  // Phones get one button: everything else lives in the panel it opens.
  const phoneQuery = window.matchMedia("(max-width: 639px)");
  const [isPhone, setIsPhone] = createSignal(phoneQuery.matches);
  makeEventListener(phoneQuery, "change", (e) => setIsPhone(e.matches));
  const itemRole = () => (isPhone() ? undefined : "menuitem");
  // An open overlay owns the keyboard; the canvas stays out of its way.
  const overlayOpen = () =>
    showPreferences() ||
    showShare() ||
    showImage() ||
    saveErrorOpen() ||
    deleteOpen() ||
    !!linking() ||
    (isPhone() && menuOpen());
  const savingMutation = createMutation(() => ({
    mutationKey: ["project", "saving"],
    mutationFn: performChangeSaving,
  }));
  const preferencesError = () =>
    savingMutation.error
      ? `Could not finish updating storage: ${savingMutation.error.message || "Please retry."} Existing copies may remain.`
      : "";
  // The Saving section's switches, for this map or for all maps. Only what
  // changed is set, so a map can keep following the other switch.
  async function performChangeSaving(value: SavingPreferences) {
    const owner = activeOwner();
    const projectId = doc().id;
    const scope = preferenceScope();
    const current = savingOf(scopedPreferences());
    const changes = {
      set: levelRows(scope, scope === "map" ? projectId : null, {
        ...(value.local !== current.local && { saveLocally: value.local }),
        ...(value.cloud !== current.cloud && { saveInCloud: value.cloud }),
      }),
    };
    await showPreferenceChanges(owner, projectId, changes);
    try {
      // Stored, every open map takes up where it is now kept.
      await owner.preferences.change(changes);
    } finally {
      await refreshPreferences(owner);
    }
    const handle = activeHandle;
    if (!handle || handleRepository !== owner) return;
    track("saving_changed", {
      local: handle.saving.local,
      cloud: handle.saving.cloud,
      scope,
    });
    if (
      !handle.saving.cloud &&
      !cloud &&
      (await owner.cloudAttempted(handle.id))
    )
      setCloudStatus({
        status: "auth",
        message:
          "Cloud deletion pending. Sign in again and reconnect to delete the existing cloud copy. Keep this tab open.",
      });
    cloud?.retry();
  }
  const fileBusy = () => importMutation.isPending || exportMutation.isPending;

  const [selectedId, setSelectedIdSignal] = createSignal<string>();
  // Ctrl/Cmd+A selects every idea in view, with no single idea selected.
  // Choosing an idea, or nothing, ends it.
  const [allSelected, setAllSelected] = createSignal(false);
  // Shift+Up/Down selects a run of sibling ideas, from the idea it started on
  // (the anchor) to the selected one. Choosing an idea, or nothing, ends it.
  const [runAnchor, setRunAnchor] = createSignal<string>();
  const setSelectedId = (id: string | undefined) =>
    batch(() => {
      setAllSelected(false);
      setRunAnchor(undefined);
      setSelectedIdSignal(id);
    });
  const [collapsedIds, setCollapsedIds] = createSignal(new Set<string>());
  const details = createMemo(() => nodeDetails(forest()));
  // Branch focus shows one branch as if it were the whole map. It is a view;
  // the document and every other branch are untouched.
  const [focusId, setFocusId] = createSignal<string>();
  // Select-all covers the branch in view; once the view changes (focus left,
  // or the focused branch was deleted elsewhere) it would cover other ideas.
  // A run of siblings stays while it is still one in the new view, as when
  // undo selects a run outside the focused branch and focus leaves to show
  // it. Focusing an idea in the run leaves it no siblings, and ends the run.
  createEffect(
    on(
      focusId,
      () =>
        batch(() => {
          setAllSelected(false);
          if (selectedRun().length < 2) setRunAnchor(undefined);
        }),
      { defer: true },
    ),
  );
  const scopeForest = createMemo(() => {
    const focus = focusId();
    const root = focus ? findNode(forest(), focus) : undefined;
    return root ? [root] : forest();
  });
  const visibleForest = createMemo(() =>
    visibleMindMap(scopeForest(), collapsedIds()),
  );
  // An idea and its siblings in map order, as the map shows them. A focused
  // branch's idea stands alone.
  const siblingsInView = (id: string) => {
    const parent = details().get(id)?.parent;
    return parent
      ? (findNode(visibleForest(), parent)?.next ?? [])
      : visibleForest();
  };
  // The ideas a run can grow over: the children of one parent. Top-level
  // ideas are separate maps, not siblings, so they never form a run.
  const runSiblings = (id: string) =>
    details().get(id)?.parent ? siblingsInView(id) : [];
  // The selected run of siblings in map order, else the selected idea. A run
  // whose anchor is no longer a sibling shrinks to the selected idea.
  const selectedRun = createMemo(() => {
    const id = selectedId();
    if (!id) return [];
    const anchor = runAnchor();
    const siblings = anchor && anchor !== id ? runSiblings(id) : [];
    const from = siblings.findIndex((node) => node.id === anchor);
    const to = siblings.findIndex((node) => node.id === id);
    if (from < 0 || to < 0) return [id];
    return siblings
      .slice(Math.min(from, to), Math.max(from, to) + 1)
      .map((node) => node.id);
  });
  // The branches the selection covers: every idea in view after Ctrl/Cmd+A,
  // else the selected run of siblings, else the selected idea.
  const selectedRoots = createMemo(() =>
    allSelected() ? scopeForest().map((node) => node.id) : selectedRun(),
  );
  // More than one idea is selected, so commands act on all of them.
  const multiSelected = () => allSelected() || selectedRun().length > 1;
  // Every idea drawn as selected; after Ctrl/Cmd+A that includes ideas under
  // collapsed ones.
  const selectedIds = createMemo(() => {
    if (!allSelected()) return new Set(selectedRun());
    const ids = new Set<string>();
    for (const root of selectedRoots())
      for (const id of branchIds(forest(), root)) ids.add(id);
    return ids;
  });
  const [colorScope, setColorScope] = createSignal<ColorScope>("node");
  const [writing, setWriting] = createSignal(false);
  // The idea being written and its text when writing started. Its letters
  // reach the map as they are typed, often the cloud too, but until writing
  // ends they are a change in progress, kept if the map goes elsewhere.
  let writingFrom: { id: string; text: string } | undefined;
  createEffect(
    on(
      () => (writing() ? selectedId() : undefined),
      (id) => {
        writingFrom = id
          ? { id, text: untrack(() => view().text(id)) }
          : undefined;
      },
    ),
  );
  const typedSinceWriting = () =>
    !!writingFrom &&
    writing() &&
    selectedId() === writingFrom.id &&
    view().text(writingFrom.id) !== writingFrom.text;
  const [contextMenu, setContextMenu] = createSignal<
    ContextMenuState | undefined
  >();
  // Every idea's size, with what it was measured from (see idea-size.ts).
  // Ideas on screen report theirs; the rest are measured off screen. Layout
  // reads it through `nodeSizes`, which changes whenever it does.
  const ideaSizes = new Map<string, { key: string; size: NodeSize }>();
  const [sizesVersion, setSizesVersion] = createSignal(0);
  // Where ideas off screen are measured, and those waiting to be.
  let measureHost: HTMLDivElement | undefined;
  const ideaKeys = new Map<string, string>();
  const unmeasured = new Map<string, { key: string; shape: IdeaShape }>();
  let measuring = false;
  const sizeReader: NodeSizes = {
    get: (id) => ideaSizes.get(id)?.size,
    // Ideas new since the last layout are measured before it places them,
    // so it places them once, at their size.
    missing: (ids) =>
      untrack(() => {
        // Not yet on the page: the first layout uses stand-in sizes.
        if (!measureHost) return;
        for (const id of ids) if (!unmeasured.has(id)) toMeasure(id);
        measureUnmeasured(true);
      }),
  };
  const nodeSizes = () => {
    sizesVersion();
    return sizeReader;
  };
  const changeSizes = (change: () => boolean) => {
    if (change()) setSizesVersion((version) => version + 1);
  };
  // Ideas mounted on the canvas, which measure themselves.
  const mountedIdeas = new Set<string>();
  const measuredSizes = new Map<string, NodeSize>();
  let sizeFrame: number | undefined;
  // ResizeObserver delivers one callback per mounted node. Publish their sizes
  // once per frame so opening a large map performs one layout, not N layouts.
  function measureNode(id: string, size: NodeSize) {
    measuredSizes.set(id, size);
    if (sizeFrame !== undefined) return;
    sizeFrame = requestAnimationFrame(() => {
      sizeFrame = undefined;
      const live = details();
      changeSizes(() => {
        let changed = false;
        for (const [id, size] of measuredSizes) {
          if (!live.has(id)) continue;
          const previous = ideaSizes.get(id);
          if (
            previous?.size.width === size.width &&
            previous?.size.height === size.height
          )
            continue;
          ideaSizes.set(id, { key: ideaKeys.get(id) ?? "", size });
          changed = true;
        }
        return changed;
      });
      measuredSizes.clear();
    });
  }
  onCleanup(() => {
    if (sizeFrame !== undefined) cancelAnimationFrame(sizeFrame);
    measuredSizes.clear();
  });
  const [layoutAnchor, setLayoutAnchor] = createSignal<LayoutAnchor>();
  // A drag renders as a local preview over the current document and commits
  // once on release.
  const [drag, setDrag] = createSignal<{ id: string; delta: NodePosition }>();
  const draggingId = () => drag()?.id;
  // Where a node drag would land if released now; undefined means a free
  // placement on the canvas.
  const [dropTarget, setDropTarget] = createSignal<DropTarget>();
  const [dragPointer, setDragPointer] = createSignal<NodePosition>();
  const baseLayout = createMemo(() =>
    layoutMindMap(visibleForest(), nodeSizes(), layoutAnchor()),
  );
  const basePositions = createMemo(() => {
    // Hidden descendants must also move when their folded parent is dragged.
    const full = collapsedIds().size
      ? layoutMindMap(scopeForest(), nodeSizes(), layoutAnchor()).nodes
      : [];
    return new Map(
      [...full, ...baseLayout().nodes].map((node) => [node.id, node]),
    );
  });
  const layout = createMemo(() => {
    const preview = drag();
    // Over a drop target the branch stays put, so the target and its
    // surroundings remain readable; the label and indicator show the move.
    if (!preview || dropTarget()) return baseLayout();
    return layoutMindMap(
      translatePreview(
        visibleForest(),
        preview.id,
        basePositions(),
        preview.delta,
      ),
      nodeSizes(),
      layoutAnchor(),
    );
  });
  const positionedNodes = createMemo(
    () => new Map(layout().nodes.map((node) => [node.id, node])),
  );
  // Before an edit, anchors the layout on the first of `ids` that can hold
  // still, so the edit closes or opens space around it and nothing else on
  // the map drifts. Anchoring where a node already is never moves anything.
  function holdStill(...ids: (string | undefined)[]) {
    for (const id of ids) {
      const anchor = id && baseLayout().anchors.get(id);
      if (anchor) return setLayoutAnchor(anchor);
    }
  }
  // Top-level ideas that an edit to `ids` leaves where they are in the list.
  const otherRoots = (...ids: string[]) =>
    forest()
      .map((root) => root.id)
      .filter((id) => !ids.includes(id));
  const visibleIds = createMemo(() => {
    const ids = new Set<string>();
    const visit = (nodes: MindMapNode[]) => {
      for (const node of nodes) {
        ids.add(node.id);
        visit(node.next ?? []);
      }
    };
    visit(visibleForest());
    return ids;
  });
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
  const [left, setLeft] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [zoom, setZoom] = createSignal(1);
  const [panning, setPanning] = createSignal(false);
  const [wheelMode, setWheelMode] = createSignal<WheelMode>(storedWheelMode());
  createEffect(() => storeWheelMode(wheelMode()));
  let canvas!: HTMLDivElement;
  let contextMenuElement: HTMLDivElement | undefined;
  let pointer:
    | {
        id: number;
        x: number;
        y: number;
        left: number;
        top: number;
        zoom: number;
        nodeId?: string;
      }
    | undefined;
  let suppressClick = false;

  // Read from a ResizeObserver so following the selection while typing never
  // forces a synchronous layout of the whole map.
  const [canvasSize, setCanvasSize] = createSignal({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  onMount(() => {
    const observer = new ResizeObserver(([entry]) =>
      setCanvasSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });

  // Canvas units map to screen pixels relative to the canvas center through
  // `left/top + zoom * (point - origin)`. The origin keeps the first root
  // centered where the map started.
  const viewOrigin = () => ({
    x: (layout().nodes[0]?.width ?? 0) / 2,
    y: NODE_MIN_HEIGHT / 2,
  });
  // Programmatic view changes ease into place; direct manipulation does not.
  const [easingView, setEasingView] = createSignal(false);
  const stopEasingView = debounce(() => setEasingView(false), 160);
  function moveView(next: { left: number; top: number; zoom?: number }) {
    batch(() => {
      setEasingView(true);
      setLeft(next.left);
      setTop(next.top);
      if (next.zoom !== undefined) setZoom(next.zoom);
    });
    stopEasingView();
  }

  function nodeBounds(ids?: Iterable<string>) {
    const nodes = ids
      ? [...ids].flatMap((id) => positionedNodes().get(id) ?? [])
      : layout().nodes;
    if (!nodes.length) return;
    return {
      minX: Math.min(...nodes.map((node) => node.x)),
      minY: Math.min(...nodes.map((node) => node.y)),
      maxX: Math.max(...nodes.map((node) => node.x + node.width)),
      maxY: Math.max(...nodes.map((node) => node.y + node.height)),
    };
  }

  function fitBounds(
    bounds: NonNullable<ReturnType<typeof nodeBounds>>,
    maxZoom: number,
  ) {
    const width = canvasSize().width - viewInsets().left - viewInsets().right;
    const height = canvasSize().height - viewInsets().top - viewInsets().bottom;
    const next = Math.min(
      maxZoom,
      ZOOM_MAX,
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
        (viewInsets().left - viewInsets().right) / 2 -
        next * ((bounds.minX + bounds.maxX) / 2 - origin.x),
      top:
        (viewInsets().top - viewInsets().bottom) / 2 -
        next * ((bounds.minY + bounds.maxY) / 2 - origin.y),
    });
  }

  function fitMap() {
    const bounds = nodeBounds();
    if (bounds) fitBounds(bounds, 1);
  }

  function fitSelection(id = selectedId(), maxZoom = 1.5) {
    if (!id) return fitMap();
    const ids = [id];
    const visit = (nodes: MindMapNode[]) => {
      for (const node of nodes) {
        ids.push(node.id);
        visit(node.next ?? []);
      }
    };
    visit(findNode(visibleForest(), id)?.next ?? []);
    const bounds = nodeBounds(ids);
    if (bounds) fitBounds(bounds, maxZoom);
  }

  // Pans by the smallest amount that brings the node fully into the room the
  // open panels leave, so writing and keyboard navigation never continue
  // offscreen. The style panel takes only a corner of that room, so an idea
  // moves aside for it only when it would lie under it, unless `underPanel`
  // lets it.
  function keepInView(id: string, underPanel = false) {
    const node = positionedNodes().get(id);
    if (!node || !canvas) return;
    const origin = viewOrigin();
    const scale = zoom();
    const halfWidth = canvasSize().width / 2;
    const halfHeight = canvasSize().height / 2;
    const insets = viewInsets();
    const screenLeft = left() + scale * (node.x - origin.x);
    const screenTop = top() + scale * (node.y - origin.y);
    const screenRight = screenLeft + scale * node.width;
    const screenBottom = screenTop + scale * node.height;
    const shift = (start: number, end: number, min: number, max: number) =>
      end - start > max - min
        ? min - start
        : start < min
          ? min - start
          : end > max
            ? max - end
            : 0;
    let dx = shift(
      screenLeft,
      screenRight,
      -halfWidth + insets.left,
      halfWidth - insets.right,
    );
    let dy = shift(
      screenTop,
      screenBottom,
      -halfHeight + insets.top,
      halfHeight - insets.bottom,
    );
    if (styleShown() && !underPanel) {
      // The panel's box with 16px around it, from the canvas centre.
      const clear = -halfWidth + STYLE_PANEL_LEFT + STYLE_PANEL_WIDTH + 16;
      const foot = -halfHeight + styleTop() + stylePanelHeight() + 16;
      if (screenLeft + dx < clear && screenTop + dy < foot) {
        // Beside the panel while that keeps the idea clear of the side
        // panel; in a window too narrow for both, under it while that keeps
        // it above the window's foot. With room for neither it stays where
        // the window has it, in view behind the panel.
        const beside = clear - screenLeft;
        const below = foot - screenTop;
        if (screenRight + beside <= halfWidth - insets.right) dx = beside;
        else if (screenBottom + below <= halfHeight - insets.bottom) dy = below;
      }
    }
    if (dx || dy) moveView({ left: left() + dx, top: top() + dy });
  }

  createEffect(
    on(
      [
        selectedId,
        // While writing, on the map or in its notes, follow the growing
        // node (its first note adds an icon); otherwise only selection
        // changes move the view so remote edits never pull it around.
        () => {
          const id = selectedId();
          const node =
            (writing() || notesOpen()) && id
              ? positionedNodes().get(id)
              : undefined;
          return node && `${node.x},${node.y},${node.width},${node.height}`;
        },
      ],
      ([id]) => {
        if (!id || pointer) return;
        // An idea pressed on the map stays under the pointer, even in the
        // corner the style panel then opens over: moving the map aside would
        // slide the idea away from a double-click or a drag.
        keepInView(id, pressSelecting);
      },
    ),
  );

  function centerOn(id: string) {
    const node = positionedNodes().get(id);
    if (!node) return;
    const origin = viewOrigin();
    moveView({
      left:
        (viewInsets().left - viewInsets().right) / 2 -
        zoom() * (node.x + node.width / 2 - origin.x),
      top:
        (viewInsets().top - viewInsets().bottom) / 2 -
        zoom() * (node.y + node.height / 2 - origin.y),
    });
  }

  // Search and branch focus change only the view. Leaving them restores the
  // folds and viewport they started from; content edits are never undone.
  interface ViewSnapshot {
    left: number;
    top: number;
    zoom: number;
    collapsed: ReadonlySet<string>;
    selected?: string;
  }
  const snapshotView = (): ViewSnapshot => ({
    left: left(),
    top: top(),
    zoom: zoom(),
    collapsed: collapsedIds(),
    selected: selectedId(),
  });
  function restoreView(snapshot: ViewSnapshot, selection = true) {
    batch(() => {
      setCollapsedIds(
        new Set(
          [...snapshot.collapsed].filter(
            (id) => details().get(id)?.descendants,
          ),
        ),
      );
      if (selection)
        setSelectedId(
          snapshot.selected && details().has(snapshot.selected)
            ? snapshot.selected
            : undefined,
        );
      moveView(snapshot);
    });
  }

  let focusReturn: ViewSnapshot | undefined;
  // Anchors set inside focus hold the branch in the focus view's coordinates;
  // the whole map gets its own anchor back when focus ends.
  let focusReturnAnchor: LayoutAnchor | undefined;
  const mapAnchor = () => (focusId() ? focusReturnAnchor : layoutAnchor());
  function focusBranch(id = selectedId()) {
    if (!id || !details().has(id)) return;
    finishWriting();
    setContextMenu(undefined);
    if (!focusId()) {
      focusReturn = snapshotView();
      focusReturnAnchor = layoutAnchor();
    }
    batch(() => {
      setFocusId(id);
      setSelectedId(id);
      setCollapsedIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    });
    fitMap();
    canvas.focus({ preventScroll: true });
  }
  function exitFocus() {
    if (notice()?.action?.label === "Leave focus") setNotice(undefined);
    const back = focusReturn;
    focusReturn = undefined;
    const selected = selectedId();
    batch(() => {
      if (focusId()) setLayoutAnchor(focusReturnAnchor);
      setFocusId(undefined);
    });
    if (back) restoreView(back, false);
    if (selected) keepInView(selected);
    canvas.focus({ preventScroll: true });
  }
  const focusPath = createMemo(() => {
    const path: string[] = [];
    for (let id = focusId(); id; id = details().get(id)?.parent)
      path.unshift(id);
    return path;
  });
  createEffect(() => {
    const id = focusId();
    if (id && !details().has(id)) untrack(exitFocus);
    // An idea outside the branch (selected by undo, a remote move or search)
    // would be edited invisibly; show the whole map instead.
    else if (
      id &&
      selectedId() &&
      !untrack(() => inFocus(selectedId() as string))
    )
      untrack(exitFocus);
  });

  const [searchOpen, setSearchOpen] = createSignal(false);
  // After jumping to a search result, a chip offers the view the search began
  // from, including its folds, until the user moves on.
  const [returnView, setReturnView] = createSignal<ViewSnapshot>();
  const [searchQuery, setSearchQuery] = createSignal("");
  const [searchIndex, setSearchIndex] = createSignal(0);
  let searchInput: HTMLInputElement | undefined;
  let searchReturn: ViewSnapshot | undefined;
  // One extra hit tells whether the list was cut off at the display limit.
  const SEARCH_LIMIT = 50;
  const searchHits = createMemo(() =>
    searchOpen()
      ? searchNodes(
          scopeForest(),
          (id) => view().text(id),
          searchQuery(),
          SEARCH_LIMIT + 1,
          // A map idea's card shows its map's name, so search finds it by
          // that name too.
          (id) => {
            const map = view().map(id);
            const look = map === undefined ? undefined : mapLook(map);
            return look?.kind === "ready" ? look.name : undefined;
          },
        )
      : [],
  );
  const searchResults = createMemo(() => searchHits().slice(0, SEARCH_LIMIT));
  // The highlighted row. Results that leave the list under it (an idea
  // renamed in another tab) leave the last one highlighted, never none: Enter
  // keeps what is shown highlighted.
  // The result the arrows, the pointer or a press last highlighted, held by
  // its idea: an edit elsewhere that drops an earlier match moves it up the
  // list, not the highlight onto another idea.
  const [searchHeld, setSearchHeld] = createSignal<string>();
  function highlightSearch(index: number) {
    batch(() => {
      setSearchIndex(index);
      setSearchHeld(searchResults()[index]?.id);
    });
  }
  const searchShown = () => {
    const results = searchResults();
    const held = searchHeld();
    const at = held ? results.findIndex((result) => result.id === held) : -1;
    return at >= 0
      ? at
      : Math.max(0, Math.min(searchIndex(), results.length - 1));
  };
  // Moving on from a kept search result retires the way back.
  createEffect(
    on(
      selectedId,
      () => {
        if (!searchOpen()) setReturnView(undefined);
      },
      { defer: true },
    ),
  );
  function openSearch() {
    finishWriting();
    setContextMenu(undefined);
    if (!searchOpen()) {
      searchReturn = snapshotView();
      setReturnView(undefined);
      setSearchIndex(0);
      setSearchHeld(undefined);
      setSearchOpen(true);
    }
    queueMicrotask(() => {
      searchInput?.focus();
      searchInput?.select();
    });
  }
  // Reveals the result inside the folds the search started from, so moving
  // between results never accumulates unfolded branches.
  function previewResult(id: string) {
    const next = new Set(searchReturn?.collapsed ?? collapsedIds());
    for (
      let parent = details().get(id)?.parent;
      parent;
      parent = details().get(parent)?.parent
    )
      next.delete(parent);
    batch(() => {
      setCollapsedIds(next);
      setSelectedId(id);
    });
    centerOn(id);
  }
  function closeSearch(keep: boolean) {
    if (searchQuery().trim()) track("search_used", { kept_result: keep });
    const back = searchReturn;
    searchReturn = undefined;
    setReturnView(keep ? back : undefined);
    batch(() => {
      setSearchOpen(false);
      setSearchQuery("");
    });
    if (!keep && back) restoreView(back);
    canvas.focus({ preventScroll: true });
  }
  createEffect(
    // Preview follows the query and the highlighted result only. Edits made
    // while searching also change the results, but must not move the
    // selection (or the editor) to another idea: one that only reorders the
    // list keeps the preview, and one that takes the highlighted result away
    // moves it to the one highlighted now, unless an idea is being written.
    on(
      [searchQuery, searchIndex, () => searchResults()[searchShown()]?.id],
      ([query, index, id], previous) => {
        if (!id) return;
        if (
          previous &&
          previous[0] === query &&
          previous[1] === index &&
          untrack(writing)
        )
          return;
        if (untrack(selectedId) === id && previous?.[0] === query) return;
        untrack(() => previewResult(id));
      },
    ),
  );
  // The highlighted result stays in the list's view as the arrows move it.
  createEffect(() => {
    const index = searchShown();
    if (!searchResults().length) return;
    document
      .getElementById(`search-result-${index}`)
      ?.scrollIntoView({ block: "nearest" });
  });
  // Keeps the result highlighted now. The list may have changed under the
  // preview (an idea or a linked map renamed meanwhile), so it is the one
  // shown highlighted that is selected, not the one previewed earlier.
  function keepSearchResult(index = searchShown()) {
    const results = searchResults();
    const result = results[Math.min(index, results.length - 1)];
    if (result && selectedId() !== result.id) previewResult(result.id);
    closeSearch(!!result);
  }

  const projectMenuButton = () =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Project menu"]',
    );
  const [mapFilter, setMapFilter] = createSignal("");
  // The filter shows for more than six maps, and stays while it filters or
  // has the keys, as maps deleted elsewhere bring the list down to six.
  const [filterHasKeys, setFilterHasKeys] = createSignal(false);
  createEffect(
    on(
      showLoad,
      () =>
        batch(() => {
          setMapFilter("");
          setFilterHasKeys(false);
        }),
      { defer: true },
    ),
  );
  // Newest first; the filter matches names ignoring case.
  const listedProjects = createMemo(() => {
    const query = mapFilter().trim().toLowerCase();
    return [...savedProjects()]
      .filter((project) => project.name.toLowerCase().includes(query))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
  // The map row with the keys, which a redrawn list gives them back to.
  let focusedMapRow: string | undefined;
  let focusedMapIndex = 0;
  createEffect(
    on(
      () => [listedProjects(), showLoad()] as const,
      ([, shown]) => {
        const id = focusedMapRow;
        if (!shown) focusedMapRow = undefined;
        if (!shown || !id) return;
        queueMicrotask(() => {
          if (document.activeElement !== document.body) return;
          const list = document.getElementById("saved-projects");
          if (!list) return;
          // Its row, or, when its map went, the row now in its place, or
          // Open map when the list is empty.
          const rows = [
            ...list.querySelectorAll<HTMLElement>("button[data-map-id]"),
          ];
          const row =
            rows.find((other) => other.dataset.mapId === id) ??
            rows[Math.min(focusedMapIndex, rows.length - 1)];
          if (row) row.focus();
          else closeSavedProjects(list);
        });
      },
      { defer: true },
    ),
  );
  let projectMenu: HTMLDivElement | undefined;
  createEffect(() => {
    if (menuOpen())
      queueMicrotask(() =>
        projectMenu
          ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
          ?.focus(),
      );
  });
  // Phones open the style panel from the selection toolbar; wider screens
  // show it beside the map whenever an idea is selected.
  const [colorOpen, setColorOpen] = createSignal(false);
  createEffect(on(selectedId, () => setColorOpen(false), { defer: true }));
  // Keyboard users land on the current color when the popover opens.
  createEffect(
    on(
      colorOpen,
      (open) =>
        open &&
        queueMicrotask(() =>
          document
            .querySelector<HTMLButtonElement>(
              '[aria-label="Idea style"] .style-swatch[aria-pressed="true"]',
            )
            ?.focus(),
        ),
      { defer: true },
    ),
  );
  // A color under the pointer (or keyboard focus) in the style panel shows on
  // the ideas it would change, until the pointer leaves. Nothing is saved.
  const [colorPreview, setColorPreview] = createSignal<NodeColor>();
  createEffect(
    on([selectedId, allSelected, runAnchor], () => setColorPreview(undefined)),
  );
  // The ideas a color picked now would change: each selected idea, or each
  // selected branch whole.
  const colorTargets = createMemo(() => {
    if (colorScope() !== "branch") return selectedIds();
    const ids = new Set<string>();
    for (const root of selectedRoots())
      for (const id of branchIds(forest(), root)) ids.add(id);
    return ids;
  });
  const previewIds = createMemo(() =>
    colorPreview() ? colorTargets() : undefined,
  );
  const shownColor = (id: string, color: NodeColor | undefined) =>
    previewIds()?.has(id) ? colorPreview() : color;
  // Drawn as a central idea: a root, or the idea a branch is focused on.
  const isCentral = (id: string) =>
    !details().get(id)?.parent || focusId() === id;
  const selectedIsCentral = () => [...selectedIds()].every(isCentral);
  const selectedLook = () => nodeLook(selectedColor(), selectedIsCentral());
  // The color every selected idea shares; none when they differ.
  const selectedColor = createMemo(() => {
    const colors = new Set<NodeColor>();
    const visit = (nodes: readonly MindMapNode[], deep: boolean) => {
      for (const node of nodes) {
        colors.add(node.color ?? DEFAULT_NODE_COLOR);
        if (deep) visit(node.next ?? [], true);
      }
    };
    if (allSelected()) visit(scopeForest(), true);
    else {
      // A run shares one parent, so one lookup finds every idea in it.
      const run = new Set(selectedRun());
      const parent = details().get(selectedRun()[0] ?? "")?.parent;
      const siblings = parent
        ? (findNode(forest(), parent)?.next ?? [])
        : forest();
      visit(
        siblings.filter((node) => run.has(node.id)),
        false,
      );
    }
    return colors.size === 1 ? [...colors][0] : undefined;
  });
  const stylePanel = (place: {
    class: string;
    ref?: (element: HTMLElement) => void;
    palette?: "inline";
  }) => (
    <StylePanel
      class={place.class}
      ref={place.ref}
      palette={place.palette}
      color={selectedColor()}
      root={selectedIsCentral()}
      count={selectedIds().size}
      // After Ctrl/Cmd+A nothing is left under the selected ideas.
      descendants={
        allSelected()
          ? 0
          : selectedRun().reduce(
              (count, id) => count + (details().get(id)?.descendants ?? 0),
              0,
            )
      }
      scope={colorScope()}
      quick={preferences().quickColors}
      onAddQuick={addQuickColor}
      onManage={() => openPreferences("colors")}
      onScope={(scope, e) => {
        setColorScope(scope);
        backToCanvas(e);
      }}
      onPick={(color, e) => {
        // The pointer may rest on the color it picked; the map shows the
        // document again, so an undo is seen.
        setColorPreview(undefined);
        colorSelectedNode(color);
        if (!isPhone()) backToCanvas(e);
      }}
      onPreview={setColorPreview}
    />
  );

  // Also closes the space kept where ideas in the branch were deleted.
  function resetPlacement(id: string) {
    const placed = placedIds(id);
    const spaced = spacedIds(id);
    holdStill(id);
    if (
      command((doc) =>
        doc.batch(() => {
          const moved = clearPositions(doc, placed);
          return clearGaps(doc, spaced) || moved;
        }),
      )
    )
      showNotice({
        message: `Returned “${nodeLabel(id)}” to automatic placement`,
        action: { label: "Undo", run: undo },
      });
  }

  const dragLabel = () => {
    const target = dropTarget();
    if (!target) return "Place here on the canvas";
    const name = nodeLabel(target.id);
    return target.kind === "inside"
      ? `Move under “${name}”`
      : `Move ${target.kind} “${name}”`;
  };

  // Image export draws an off-screen copy of what the map shows, or of the
  // selected branch, while its dialog is open.
  // The idea selected when the dialog opened: its branch is the one offered.
  const [imageBranch, setImageBranch] = createSignal<string>();
  const imageHead = () =>
    imageScope() === "branch" ? imageBranch() : undefined;
  // A branch deleted meanwhile, here or on another device, is no longer
  // offered, and the picture shows the whole map again.
  createEffect(() => {
    const id = imageBranch();
    if (id && !positionedNodes().has(id)) {
      setImageBranch(undefined);
      setImageScope("map");
    }
  });
  const imageIds = createMemo(() => {
    if (!showImage()) return [];
    const head = imageHead();
    if (!head) return nodeIds();
    const branch = branchIds(forest(), head);
    return nodeIds().filter((id) => branch.has(id));
  });
  const imageBounds = createMemo(() => {
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const id of imageIds()) {
      const node = positionedNodes().get(id);
      if (!node) continue;
      left = Math.min(left, node.x);
      top = Math.min(top, node.y);
      right = Math.max(right, node.x + node.width);
      bottom = Math.max(bottom, node.y + node.height);
    }
    if (left > right) return { x: 0, y: 0, width: 0, height: 0 };
    return {
      x: left - MAP_IMAGE_PADDING,
      y: top - MAP_IMAGE_PADDING,
      width: Math.ceil(right - left + MAP_IMAGE_PADDING * 2),
      height: Math.ceil(bottom - top + MAP_IMAGE_PADDING * 2),
    };
  });
  const drawnAsRoot = (id: string) =>
    !details().get(id)?.parent || focusId() === id;
  // Everything the picture shows, hashed: a new value draws it again.
  const imageSignature = createMemo(() => {
    if (!showImage()) return "";
    const text = JSON.stringify([
      preferences().linkStyle,
      imageHead() ?? null,
      imageIds().map((id) => {
        const node = positionedNodes().get(id);
        return [
          id,
          node?.x,
          node?.y,
          node?.width,
          node?.height,
          view().text(id),
          shownColor(id, node?.color) ?? null,
          drawnAsRoot(id),
          collapsedIds().has(id),
          details().get(id)?.descendants ?? 0,
          !!view().note(id).trim(),
          // A map idea's card changes with the map it stands for. (The memo
          // first runs with the dialog closed, before mapLook is defined.)
          (() => {
            const map = view().map(id);
            return map ? mapLook(map) : null;
          })(),
        ];
      }),
    ]);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++)
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return `${text.length}:${(hash >>> 0).toString(36)}`;
  });
  const [imageScene, setImageScene] = createSignal<HTMLElement>();
  function openImageExport() {
    finishWriting();
    finishProjectName();
    setImageBranch(selectedId());
    setImageScope("map");
    setShowImage(true);
  }

  // The view-only links of the maps an outline links to, by map id. They
  // exist only in this account's cloud, also for a map kept out of it;
  // without one, or when they can't be read, the outline names the maps
  // instead.
  async function linkedShareLinks(ownerId: number | undefined, ids: string[]) {
    if (!ownerId || !ids.length)
      return { links: new Map<string, string>(), read: true };
    try {
      const links = await queryClient.fetchQuery({
        queryKey: ["share-links", ownerId, ids] as const,
        queryFn: ({ signal }) =>
          new LoroApi(undefined, undefined, ownerId, queryClient).shareLinks(
            ids,
            signal,
          ),
      });
      return { links, read: true };
    } catch {
      return { links: new Map<string, string>(), read: false };
    }
  }
  async function exportMarkdown() {
    finishWriting();
    finishProjectName();
    const current = view();
    const name = current.name();
    const roots = forest();
    const ids = current.maps();
    const owner = activeOwner();
    const ownerId = signedInId();
    // The save dialog opens straight away, while the press still counts as
    // one; the outline is written once the linked maps are read.
    // Share links that couldn't be read (offline) leave linked maps written
    // by name, and the notice says so.
    let unread = false;
    const markdown = (async () => {
      const looks = ids.length
        ? await queryClient.ensureQueryData(mapLooksOptions(owner, ids))
        : new Map<string, MapIdeaLook>();
      const { links, read } = await linkedShareLinks(ownerId, ids);
      unread = !read;
      return projectMarkdown(
        name,
        roots,
        (id) => current.text(id),
        undefined,
        (map) => {
          const look = looks.get(map);
          if (look?.kind !== "ready") return undefined;
          const token = links.get(map);
          return { name: look.name, ...(token && { url: shareUrl(token) }) };
        },
      );
    })();
    try {
      await writeMarkdownFile(name, markdown);
      showNotice({
        message: unread
          ? `Exported “${truncate(name, 40)}” as an outline. Share links couldn’t be read, so linked maps are named instead.`
          : `Exported “${truncate(name, 40)}” as an outline`,
      });
      track("project_exported", {
        format: "markdown",
        idea_count: details().size,
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        setStorageMessage(
          error instanceof Error
            ? error.message
            : "Could not export the outline.",
        );
    }
  }

  // The side panel on the right, open on one of its tabs: the outline or the
  // selected idea's notes.
  // The idea whose outline row is under the pointer, pointed out on the map.
  const [hintedId, setHintedId] = createSignal<string>();
  const [sideTab, setSideTab] = createSignal<SideTab | undefined>(
    storedFlag(OUTLINE_KEY) ? "outline" : undefined,
  );
  const sideOpen = () => sideTab() !== undefined;
  // The tab on screen: the last one open, kept while the panel slides out.
  const shownTab = createMemo<SideTab>((last) => sideTab() ?? last, "outline");
  const outlineOpen = () => sideTab() === "outline";
  const notesOpen = () => sideTab() === "notes";
  // Opening a tab shows it in the panel; closing it closes the panel only
  // while that tab is showing.
  const showTab = (tab: SideTab, open: boolean) => {
    if (open) setSideTab(tab);
    else if (sideTab() === tab) setSideTab(undefined);
  };
  const setOutlineOpen = (open: boolean | ((open: boolean) => boolean)) =>
    showTab("outline", typeof open === "function" ? open(outlineOpen()) : open);
  // A field can be in use before anything is typed into it.
  const [fieldFocused, setFieldFocused] = createSignal(false);
  const isTextField = (target: EventTarget) =>
    target instanceof Element &&
    target.matches(
      '[aria-label="Idea notes"], textarea[aria-label="Idea title"], input[aria-label="Project name"]',
    );
  // Chrome that closes while it holds focus (a panel, a menu item, a banner
  // button, a breadcrumb) hands focus back to the map, so keyboard users never
  // land on the page body.
  createEffect(
    on(
      () => [
        outlineOpen(),
        notesOpen(),
        menuOpen(),
        overlayOpen(),
        !!contextMenu(),
        colorOpen(),
        !!returnView(),
        focusId(),
        consentOpen(),
        // "Retry" or "Check account again" goes away once the check succeeds.
        account().status === "unavailable" || account().status === "expired",
      ],
      () => {
        if (!document.activeElement || document.activeElement === document.body)
          canvas?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
  // A mouse click on a button that only changes the view hands the keyboard
  // back to the map. Pressed from the keyboard (detail 0) it keeps focus, so
  // Enter can zoom again.
  const backToCanvas = (e: MouseEvent) => {
    if (e.detail > 0) canvas.focus({ preventScroll: true });
  };
  // Opening notes from the keyboard moves focus into them; closing returns it.
  function toggleNotes(open = !notesOpen()) {
    finishWriting();
    showTab("notes", open);
    if (open && selectedId())
      queueMicrotask(() =>
        document
          .querySelector<HTMLElement>('[aria-label="Idea notes"]')
          ?.focus(),
      );
    else canvas.focus({ preventScroll: true });
  }
  createEffect(() => storeFlag(OUTLINE_KEY, outlineOpen()));
  // The panel stays while it slides out.
  const sidePanel = createPresence(sideOpen, {
    restoreFocus: () => canvas.focus({ preventScroll: true }),
  });
  const styleShown = () =>
    !isPhone() && selectedRoots().length > 0 && !writing() && !drag();
  // The style panel takes a corner, not a side: the map fits and centres as
  // if it were not there, and only an idea under it moves (see keepInView).
  const viewInsets = () => panelInsets(canvasSize().width, sideOpen());
  // The style panel's height: its padding, the Apply to section and the Color
  // label come to 118px, and each row of six colors (the plus is one) to 38px.
  // The rows scroll past 30% of the window's height.
  const stylePanelHeight = () =>
    118 +
    Math.min(
      38 * Math.ceil((preferences().quickColors.length + 1) / 6),
      0.3 * canvasSize().height,
    );
  // Every color opens beside the style panel while there is room for it
  // there, 12px clear of the side panel or the edge; otherwise inside the
  // panel. It stands 20px from the panel and is 15rem wide, 20rem for a finger.
  const paletteBeside = () =>
    STYLE_PANEL_LEFT +
      STYLE_PANEL_WIDTH +
      20 +
      (COARSE_POINTER ? 320 : 240) +
      12 <=
    canvasSize().width - panelEdges(canvasSize().width, sideOpen()).right;
  // A panel that opens over the selected idea moves the map aside, as
  // selecting that idea with the panel already open would.
  createEffect(
    on(
      sideOpen,
      (open) => {
        const id = selectedId();
        if (id && open && !isPhone()) keepInView(id);
      },
      { defer: true },
    ),
  );
  // "Show on map" in the notes: the idea, unfolded and centred beside the
  // panel. On phones the panel covers the map, so it closes first.
  function showOnMap(id: string) {
    if (isPhone()) setSideTab(undefined);
    revealNode(id);
    queueMicrotask(() => centerOn(id));
  }
  // Centred chrome sits in a strip of the canvas, given as its distance from
  // the left and right edges.
  interface Strip {
    left: number;
    right: number;
  }
  const stripStyle = (strip: Strip) => ({
    left: `${strip.left}px`,
    right: `${strip.right}px`,
  });
  // The top bars keep to the strip between the open panels, 8px clear of
  // each, so they never cover a panel's header. Only they share a row with
  // the style panel.
  const panelStrip = (style = false): Strip => {
    const edges = panelEdges(canvasSize().width, sideOpen(), style);
    return {
      left: edges.left ? edges.left + 8 : 12,
      right: edges.right ? edges.right + 8 : 12,
    };
  };
  // The top bars share their row with the style panel while that leaves the
  // breadcrumb its whole path; otherwise they keep the strip between the side
  // panels and the style panel drops below them.
  const CRUMB_ROOM = 480;
  const styleInRow = () => {
    const strip = panelStrip(true);
    return canvasSize().width - strip.left - strip.right >= CRUMB_ROOM;
  };
  const topStrip = () => panelStrip(styleShown() && styleInRow());
  const [topBarsHeight, setTopBarsHeight] = createSignal(0);
  // The storage island shows in the corner where the style panel stands, so
  // the panel starts 8px under it: the island's top is at 64px.
  const [storageIslandHeight, setStorageIslandHeight] = createSignal(0);
  const styleTop = () =>
    Math.max(
      72,
      storageIslandHeight() ? 64 + storageIslandHeight() + 8 : 0,
      !styleInRow() && topBarsHeight() ? 64 + topBarsHeight() + 8 : 0,
    );
  // Beside open panels the breadcrumb keeps the focused branch readable: it
  // drops the steps above it first, then the label of the way out.
  const crumbRoom = () =>
    isPhone()
      ? Number.POSITIVE_INFINITY
      : canvasSize().width - topStrip().left - topStrip().right;
  const crumbs = () =>
    crumbRoom() < CRUMB_ROOM ? focusPath().slice(-1) : focusPath();
  // Under about 900px the centred selection toolbar would run under the zoom
  // island, so it centres in the room left of it: the island's 241px, its
  // 12px margin and an 8px gap.
  const bottomStrip = (): Strip => {
    const width = canvasSize().width;
    return { left: 12, right: width >= 640 && width < 900 ? 261 : 12 };
  };
  // The notice stays centred over the toolbar and narrows until it is clear
  // of the open panels. Where that leaves too little to read, it centres
  // between the panels instead; with no room there either, it covers a
  // panel's edge for the few seconds it shows.
  const noticeStrip = (): Strip => {
    const row = bottomStrip();
    const panels = panelStrip();
    const inset = Math.max(0, panels.left - row.left, panels.right - row.right);
    const narrowed = { left: row.left + inset, right: row.right + inset };
    const fits = (strip: Strip) =>
      canvasSize().width - strip.left - strip.right >= 240;
    return fits(narrowed) ? narrowed : fits(panels) ? panels : row;
  };
  // Branches travel through the clipboard as indented Markdown lists, so they
  // paste into other apps and pasted outlines become branches here.
  // Levels from the top (1 for a central idea) and the levels a branch spans.
  function depthOf(id: string) {
    let depth = 1;
    for (let p = details().get(id)?.parent; p; p = details().get(p)?.parent)
      depth++;
    return depth;
  }
  function branchHeight(id: string) {
    const height = (node: MindMapNode): number =>
      1 + Math.max(0, ...(node.next ?? []).map(height));
    const node = findNode(forest(), id);
    return node ? height(node) : 1;
  }
  function tooDeep() {
    showNotice({
      message: `Maps can be at most ${MAX_DEPTH} levels deep, so backups stay readable.`,
    });
  }

  function pasteOutline(
    entries: OutlineEntry[],
    options: {
      // Where the ideas go: the selected idea, else the branch in focus.
      parent?: string;
      // A change made in the same undo step, such as unlinking a map idea.
      change?: (doc: ProjectDocument) => void;
      // What the notice says instead of "Pasted…".
      message?: (count: number) => string;
      // Whether showing what arrived may zoom in past the zoom now.
      zoomIn?: boolean;
    } = {},
  ) {
    const parent = options.parent ?? selectedId() ?? focusId();
    const count = outlineSize(entries);
    if (details().size + count > LIMITS.nodes) {
      showNotice({
        message: `A map holds at most ${LIMITS.nodes.toLocaleString()} ideas; this paste would add ${count.toLocaleString()}.`,
      });
      return;
    }
    const start = parent ? depthOf(parent) + 1 : 1;
    if (start > MAX_DEPTH) return tooDeep();
    let first: string | undefined;
    // Backups keep at most MAX_DEPTH levels; deeper lines join the deepest
    // allowed level instead of making the map impossible to back up.
    let flattened = false;
    let shortened = false;
    holdStill(parent, forest()[0]?.id);
    try {
      command((doc) =>
        doc.batch(() => {
          const make = (
            list: OutlineEntry[],
            under: string | undefined,
            depth: number,
          ) => {
            for (const entry of list) {
              if (entry.text.length > LIMITS.text) shortened = true;
              const init = {
                text: entry.text.slice(0, LIMITS.text),
                color: entry.color ?? preferences().newIdeaColor,
                // A link to this very map would only lead back here.
                map: entry.map === doc.id ? undefined : entry.map,
              };
              const id = under
                ? createChild(doc, under, init)
                : createRoot(doc, init);
              if (entry.note)
                setNodeNote(doc, id, entry.note.slice(0, LIMITS.note));
              first ??= id;
              if (entry.children.length && depth >= MAX_DEPTH) flattened = true;
              if (depth >= MAX_DEPTH) make(entry.children, under, depth);
              else make(entry.children, id, depth + 1);
            }
          };
          make(entries, parent, start);
          options.change?.(doc);
        }),
      );
    } catch (error) {
      showNotice({
        message:
          error instanceof Error
            ? error.message
            : "Could not paste these ideas.",
      });
      return;
    }
    if (!first) return;
    if (!options.message)
      track("outline_pasted", { idea_count: count, flattened });
    if (parent) revealNode(first);
    setSelectedId(first);
    // Show what arrived once the new ideas have been measured.
    if (count > 1) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          parent
            ? fitSelection(
                parent,
                options.zoomIn === false ? Math.min(1.5, zoom()) : 1.5,
              )
            : fitMap(),
        ),
      );
    }
    showNotice({
      message: `${options.message?.(count) ?? `Pasted ${count} ${count === 1 ? "idea" : "ideas"}${parent ? ` under “${nodeLabel(parent)}”` : ""}`}${
        flattened
          ? ` · levels past ${MAX_DEPTH} were flattened`
          : shortened
            ? ` · long text was shortened to ${LIMITS.text.toLocaleString()} characters`
            : ""
      }`,
      action: { label: "Undo", run: undo },
    });
  }

  // Map ideas: ideas that stand for another map. The open map's repository
  // holds the maps they link to; their names come from its catalog and their
  // shapes from what each map holds.
  const mapLooksOptions = (owner: ProjectRepository, ids: string[]) =>
    queryOptions({
      queryKey: ["map-looks", owner.names.catalog, ids] as const,
      queryFn: () => readMapLooks(owner, ids),
    });
  const mapLooksQuery = createQuery(() => {
    const ids = view().maps();
    return {
      ...mapLooksOptions(activeOwner(), ids),
      enabled: ids.length > 0,
      staleTime: 0,
      // A linked map edited in another tab changes its shape without a
      // catalog change, so looks are read again now and then; sooner while
      // one is missing, as it may be on its way from another device.
      refetchInterval: (query: {
        state: { data?: Map<string, MapIdeaLook> };
      }) =>
        [...(query.state.data?.values() ?? [])].some(
          (look) => look.kind === "missing",
        )
          ? 3_000
          : 15_000,
      refetchOnWindowFocus: true,
      // Never without data, or linking the first map idea would suspend the
      // route and detach the canvas (see keepList); ideas show as loading.
      placeholderData: (previous?: Map<string, MapIdeaLook>) =>
        previous ?? new Map<string, MapIdeaLook>(),
    };
  });
  async function readMapLooks(owner: ProjectRepository, ids: string[]) {
    let entries = new Map(
      (await owner.list()).map((entry) => [entry.id, entry]),
    );
    // Maps made on another device and not downloaded yet come down first.
    const fetched = await Promise.all(
      ids
        .filter((id) => !entries.has(id))
        .map((id) => fetchAccountMap(owner, id)),
    );
    if (fetched.some(Boolean))
      entries = new Map((await owner.list()).map((entry) => [entry.id, entry]));
    const looks = new Map<string, MapIdeaLook>();
    await Promise.all(
      ids.map(async (id) => {
        const entry = entries.get(id);
        const stored = entry ? await owner.readView(id) : undefined;
        looks.set(
          id,
          entry
            ? {
                kind: "ready",
                name: stored?.name ?? entry.name,
                shape: stored && mapShape(stored),
              }
            : { kind: "missing" },
        );
      }),
    );
    return looks;
  }
  const mapLook = (map: string): MapIdeaLook =>
    mapLooksQuery.data?.get(map) ?? { kind: "loading" };
  const mapName = (map: string) => {
    const look = mapLook(map);
    return look.kind === "ready" ? look.name : "the map";
  };
  // Off-screen ideas are measured again whenever what their size depends on
  // changes, all that changed together in one layout (see idea-size.ts).
  // Mounted ideas report their own size.
  // `quiet`: for a layout reading sizes now, which needs no telling.
  function measureUnmeasured(quiet = false) {
    measuring = false;
    if (!measureHost || !unmeasured.size) return;
    const live = details();
    const items = [...unmeasured].filter(([id]) => live.has(id));
    unmeasured.clear();
    const sizes = measureIdeas(
      measureHost,
      items.map(([, item]) => item.shape),
    );
    const write = () => {
      for (const [index, [id, { key }]] of items.entries())
        ideaSizes.set(id, { key, size: sizes[index] });
      return items.length > 0;
    };
    if (quiet) write();
    else changeSizes(write);
  }
  // Queues an idea to be measured as it is now.
  function toMeasure(id: string) {
    const shape = ideaShape(
      id,
      drawnAsRoot(id),
      collapsedIds().has(id)
        ? (details().get(id)?.descendants ?? 0)
        : undefined,
    );
    unmeasured.set(id, { key: ideaKey(shape), shape });
  }
  // Ideas measured off screen before a font loaded were measured in a
  // stand-in font, and their size depends on nothing that changed, so each
  // font load measures again every idea not on the canvas.
  const fontsLoaded = () =>
    untrack(() => {
      if (!measureHost) return;
      for (const id of ideaKeys.keys())
        if (!mountedIdeas.has(id)) toMeasure(id);
      measureUnmeasured();
    });
  onMount(() => {
    measureUnmeasured();
    const fonts = document.fonts;
    if (!fonts) return;
    fonts.addEventListener("loadingdone", fontsLoaded);
    onCleanup(() => fonts.removeEventListener("loadingdone", fontsLoaded));
  });
  // `root` and `collapsed` come from the whole map's details, which change
  // with every idea added; they are read through their own memos so the rest
  // isn't worked out again for every idea.
  const ideaShape = (
    id: string,
    root: boolean,
    collapsed: number | undefined,
  ): IdeaShape => {
    const text = view().text(id) || "New idea";
    const map = view().map(id);
    const look = map === undefined ? undefined : mapLook(map);
    return {
      text,
      root,
      note: !!view().note(id).trim(),
      collapsed,
      map: look && { kind: look.kind, subtitle: mapIdeaSubtitle(look, text) },
    };
  };
  // Each idea watches only what its own size depends on, so typing in one
  // idea measures that idea alone.
  const layoutIdList = createMemo(() => [...visibleIds()]);
  const sizeWatchers = mapArray(layoutIdList, (id) => {
    const root = createMemo(() => drawnAsRoot(id));
    const collapsed = createMemo(() =>
      collapsedIds().has(id)
        ? (details().get(id)?.descendants ?? 0)
        : undefined,
    );
    createComputed(() => {
      const shape = ideaShape(id, root(), collapsed());
      const key = ideaKey(shape);
      ideaKeys.set(id, key);
      const known = ideaSizes.get(id);
      if (known?.key === key) return;
      if (known && mountedIdeas.has(id)) {
        // Its ResizeObserver reports a new size, if there is one.
        known.key = key;
        return;
      }
      unmeasured.set(id, { key, shape });
      if (!measuring) {
        measuring = true;
        queueMicrotask(measureUnmeasured);
      }
    });
    onCleanup(() => ideaKeys.delete(id));
  });
  createComputed(sizeWatchers);

  // The part of the map to mount: the view and most of a view around it, in
  // map units. It stays put while the view is well inside it, so panning and
  // zooming mount and unmount ideas in steps rather than on every frame.
  const mountArea = createMemo<{
    left: number;
    right: number;
    top: number;
    bottom: number;
  }>((previous) => {
    const { width, height } = canvasSize();
    const scale = zoom();
    const origin = viewOrigin();
    const x = origin.x - left() / scale;
    const y = origin.y - top() / scale;
    const halfWidth = width / 2 / scale;
    const halfHeight = height / 2 / scale;
    const around = (margin: number) => ({
      left: x - halfWidth * (1 + margin),
      right: x + halfWidth * (1 + margin),
      top: y - halfHeight * (1 + margin),
      bottom: y + halfHeight * (1 + margin),
    });
    const inner = around(0.5);
    const outer = around(1.5);
    if (
      previous &&
      previous.left <= inner.left &&
      previous.right >= inner.right &&
      previous.top <= inner.top &&
      previous.bottom >= inner.bottom &&
      previous.right - previous.left <= (outer.right - outer.left) * 1.5
    )
      return previous;
    return outer;
  });
  const sameIds = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  // Ideas on the canvas: those in the mount area, and any idea being worked
  // on wherever it is.
  const shownIds = createMemo<string[]>((previous = []) => {
    const area = mountArea();
    const always = new Set(
      [
        selectedId(),
        draggingId(),
        dropTarget()?.id,
        hintedId(),
        contextMenu()?.nodeId,
      ].filter((id) => id !== undefined),
    );
    const ids: string[] = [];
    for (const node of layout().nodes)
      if (
        always.has(node.id) ||
        (node.x < area.right &&
          node.x + node.width > area.left &&
          node.y < area.bottom &&
          node.y + node.height > area.top)
      )
        ids.push(node.id);
    return sameIds(previous, ids) ? previous : ids;
  });
  // Links that cross the mount area, by the idea they lead to.
  const shownLinkIds = createMemo<string[]>((previous = []) => {
    const area = mountArea();
    const ids: string[] = [];
    for (const { from, to } of layout().connections)
      if (
        Math.min(from.x, to.x) < area.right &&
        Math.max(from.x + from.width, to.x + to.width) > area.left &&
        Math.min(from.y, to.y) < area.bottom &&
        Math.max(from.y + from.height, to.y + to.height) > area.top
      )
        ids.push(to.id);
    return sameIds(previous, ids) ? previous : ids;
  });
  // The map the one selected idea stands for.
  const selectedMap = () => {
    const id = selectedId();
    return id && !multiSelected() ? view().map(id) : undefined;
  };
  // Whether a map idea's map can be opened or peeked into now: read, found,
  // and not the map already open.
  const canVisit = (map: string) =>
    map !== doc().id && mapLook(map).kind === "ready";
  const visitable = (map: string) => {
    if (canVisit(map)) return true;
    const kind = mapLook(map).kind;
    showNotice({
      message:
        map === doc().id
          ? "This idea stands for the map that's open."
          : kind === "loading"
            ? "Still reading that map. Try again in a moment."
            : MAP_NOT_HERE,
    });
    return false;
  };

  // The maps opened through map ideas, so each can lead back to where it was
  // opened from. A step stays while its map is the one open.
  interface MapTrailStep {
    // Names the step in history entries (see the address below).
    key: string;
    from: string;
    name: string;
    idea: string;
    to: string;
    toName: string;
    owner: ProjectRepository;
    // The view and branch focus to come back to, and the view leaving that
    // focus returns to.
    view: ViewSnapshot;
    focus?: string;
    focusReturn?: ViewSnapshot;
    // The layout anchors that go with them: inside the focus, and for the
    // whole map it returns to.
    anchor?: LayoutAnchor;
    focusReturnAnchor?: LayoutAnchor;
    // The view of the map it led to, as Back left it, for Forward to take
    // the step again into.
    ahead?: {
      view: ViewSnapshot;
      anchor?: LayoutAnchor;
      focus?: string;
      focusReturn?: ViewSnapshot;
      focusReturnAnchor?: LayoutAnchor;
    };
  }
  const [mapTrail, setMapTrail] = createSignal<MapTrailStep[]>([]);
  // Every step this tab has taken, for the history entries that name them.
  const trailSteps = new Map<string, MapTrailStep>();
  // A map chosen from the Open map list, which no trail step led to.
  let openedOffTrail: string | undefined;
  // The trail, up to the open map `id`. Effects that follow the open map run
  // in no set order, so the address effect fits it too before naming it in
  // the new history entry; fitting it twice changes nothing.
  function fitTrail(id: string) {
    // Even one the trail passed through: its way back would name an
    // earlier map while Back, like the trail button, goes to the map it
    // was chosen from.
    const off = openedOffTrail === id;
    if (off) openedOffTrail = undefined;
    setMapTrail((trail) => {
      if (off) return trail.length ? [] : trail;
      let end = trail.length;
      while (end && trail[end - 1].to !== id) end--;
      return end === trail.length ? trail : trail.slice(0, end);
    });
  }
  createEffect(on(() => doc().id, fitTrail, { defer: true }));

  // The open map's address, `?map=<id>`. A map the user opens gets a new
  // history entry; one that comes on screen by itself (the first map, a copy
  // made at sign-in, another account's map) takes the current entry's place.
  // Each entry also names the trail steps that led to its map, so Back and
  // Forward retrace the trail as its own back button does.
  type AddressMode = "push" | "replace" | "none";
  // How the next commit of map `id` changes the address: "none" when the
  // address already moved there, as on Back.
  let addressIntent: { id: string; mode: AddressMode } | undefined;
  function intendAddress(id: string, mode: AddressMode) {
    addressIntent = { id, mode };
  }
  function dropIntent(id: string) {
    if (addressIntent?.id === id) addressIntent = undefined;
  }
  // The history state that names the trail to the open map.
  const trailState = () =>
    ({ mapTrail: mapTrail().map((step) => step.key) }) as HistoryState;
  // The trail the current history entry names.
  const entryTrail = (): string[] => {
    const keys = (router.history.location.state as { mapTrail?: unknown })
      .mapTrail;
    return Array.isArray(keys)
      ? keys.filter((key): key is string => typeof key === "string")
      : [];
  };
  // The map on screen once it is stored; a placeholder has no address yet.
  const shownMap = createMemo(() => {
    const id = doc().id;
    return activeHandle?.id === id ? id : undefined;
  });
  const addressedMap = createMemo(() => search().map);
  createEffect(
    on(
      shownMap,
      (id) => {
        if (!id) return;
        const intent = addressIntent?.id === id ? addressIntent : undefined;
        if (intent) addressIntent = undefined;
        if (intent?.mode === "none" || search().map === id) return;
        fitTrail(id);
        void navigate({
          search: (prev) => ({ ...prev, map: id }),
          replace: intent?.mode !== "push",
          state: trailState(),
        });
      },
      { defer: true },
    ),
  );
  // The address moved without the map, as on Back, Forward or an edited
  // address: the map follows it.
  const addressMutation = createMutation(() => ({
    mutationKey: ["project", "address"],
    scope: { id: "address" },
    mutationFn: performFollowAddress,
  }));
  // Each move is queued even when it names the map on screen: an open still
  // under way (Forward, then Back at once) would otherwise leave the map it
  // was opening on screen under the address of the one before. Queued, it
  // checks again once that open is done.
  createEffect(
    on(
      addressedMap,
      (map) => {
        if (map && activeHandle) addressMutation.mutate(map);
      },
      { defer: true },
    ),
  );
  async function performFollowAddress(map: string) {
    const wanted = () =>
      !disposed &&
      untrack(addressedMap) === map &&
      (doc().id !== map || leavingDeleted === map);
    await until(() => !openMutation.isPending);
    // Back went on past a deleted map's entry to an earlier visit of the
    // map still open, as round a trail that came back to it: the trail steps
    // back to that visit in place, as if its map had opened again.
    const trail = mapTrail();
    const last = trail.at(-1);
    const keys = entryTrail();
    const skipped = skippedStep;
    skippedStep = undefined;
    if (
      !disposed &&
      untrack(addressedMap) === map &&
      doc().id === map &&
      leavingDeleted !== map
    ) {
      // The step back is the open trail's last, or the one into the entry
      // just skipped (once the trail button found its map deleted).
      const back =
        last?.from === map &&
        keys.length === trail.length - 1 &&
        keys.every((key, index) => trail[index].key === key)
          ? last
          : skipped?.from === map
            ? skipped
            : undefined;
      const steps = keys.flatMap((key) => trailSteps.get(key) ?? []);
      if (
        back &&
        steps.length === keys.length &&
        steps.every(
          (step, index) => !index || step.from === steps[index - 1].to,
        ) &&
        (steps.at(-1)?.to ?? map) === map
      ) {
        finishWriting();
        setPeek(undefined);
        setMapTrail(steps);
        returnAlong(back);
        // Its notice was said on the way: no open is left to say it.
        passedDeleted = undefined;
        return;
      }
    }
    if (!wanted()) return;
    finishWriting();
    setPeek(undefined);
    if (leavingDeleted === map) {
      // The deleted map being left, met again further back along a trail
      // that came round to it: Back goes on past it too.
      if (mapTrail().at(-1)?.from === map) await backAlongTrail("none");
      if (untrack(addressedMap) === map) leaveDeadEntry();
      return;
    }
    // Back along the trail, unless this is Forward to the same map again,
    // as round a trail that comes back to where it began.
    const index = historyIndex();
    const forward =
      index !== undefined && shownIndex !== undefined && index > shownIndex;
    if (!forward && mapTrail().at(-1)?.from === map)
      await backAlongTrail("none");
    else {
      // Forward along a step this tab took: it is taken again from here.
      // (Back onto the entry it led to, once the trail button found its map
      // deleted and cleared the trail, is no step taken again.)
      const ahead = forward ? trailSteps.get(keys.at(-1) ?? "") : undefined;
      const step =
        ahead?.to === map &&
        ahead.from === doc().id &&
        view().map(ahead.idea) === map
          ? takeStep(ahead.idea, map, ahead.key)
          : undefined;
      const owner = step?.owner ?? (await ownerOf(map));
      if (!wanted()) return;
      if (!owner) {
        // A map the trail led to says it was deleted, as Back past it along
        // the trail does.
        const into = trailSteps.get(keys.at(-1) ?? "");
        const deleted =
          into?.to === map &&
          (await into.owner.isDeleted(map).catch(() => false));
        if (!wanted()) return;
        const message = deleted
          ? `“${truncate(into.toName, 40)}” was deleted`
          : MAP_NOT_HERE;
        showNotice({ message });
        if (into?.to === map && !forward) {
          skippedStep = into;
          // The map Back goes on to keeps this said as it opens.
          if (deleted)
            passedDeleted = {
              names: [`“${truncate(into.toName, 40)}”`],
              message,
              at: Date.now(),
            };
        }
        return leaveDeadEntry();
      }
      if (step) setMapTrail((trail) => [...trail, step]);
      intendAddress(map, "none");
      try {
        await openMutation.mutateAsync({ id: map, owner });
      } catch {
        if (step)
          setMapTrail((trail) => trail.filter((other) => other !== step));
      } finally {
        dropIntent(map);
      }
      // Back past a map the trail button found deleted shows the map before
      // it as it was left, as Back along the trail does.
      if (!step && skipped?.from === map && doc().id === map)
        returnAlong(skipped);
      // Forward shows the map as Back left it.
      const left = step && ahead?.ahead;
      if (left && doc().id === map) {
        // Branch focus first, then the view inside it, as Back does.
        if (left.focus && details().has(left.focus)) {
          focusBranch(left.focus);
          focusReturn = left.focusReturn ?? focusReturn;
          focusReturnAnchor = left.focusReturnAnchor ?? focusReturnAnchor;
        }
        setLayoutAnchor(left.anchor);
        restoreView(left.view);
      }
    }
    if (doc().id !== map) {
      // Turned away, as for an edited placeholder: the address shows what is
      // open, unless it has moved on again.
      if (untrack(addressedMap) === map) leaveDeadEntry();
      return;
    }
    // The entry's own trail, while this tab still knows each of its steps.
    const steps = keys.flatMap((key) => trailSteps.get(key) ?? []);
    const joined = steps.every(
      (step, index) => !index || step.from === steps[index - 1].to,
    );
    if (
      steps.length === keys.length &&
      joined &&
      (steps.at(-1)?.to ?? map) === map
    )
      setMapTrail(steps);
  }
  // Where in the tab's history the open map was last shown, to tell Back
  // from Forward when an entry turns out to name a map that is gone.
  let shownIndex: number | undefined;
  // The open map, deleted elsewhere, while Back walks away from it.
  let leavingDeleted: string | undefined;
  // The step into an entry Back went on past, its map gone, for the entry
  // before it to step back along when it names the open map.
  let skippedStep: MapTrailStep | undefined;
  createEffect(() => {
    if (addressedMap() === doc().id && doc().id !== leavingDeleted)
      shownIndex = historyIndex();
  });
  function historyIndex() {
    return (router.history.location.state as { __TSR_index?: number })
      .__TSR_index;
  }
  // Back or Forward reached an entry whose map can't be opened (deleted, or
  // out of reach): the move goes on past it, as if it weren't there, rather
  // than leaving a second entry for the open map. Forward thus stays where
  // it was. Any other address shows the open map instead.
  function leaveDeadEntry() {
    const index = historyIndex();
    const moved =
      index !== undefined && shownIndex !== undefined ? index - shownIndex : 0;
    // Forward returns to the entry shown; Back goes on, past as many gone
    // entries in a row as there are.
    if (moved > 0) router.history.go(-moved);
    else if (moved < 0 && router.history.canGoBack()) router.history.back();
    else showOpenMap();
  }
  // Puts the open map back in the address, in place of the entry there.
  function showOpenMap() {
    const id = shownMap();
    if (id)
      void navigate({
        search: (prev) => ({ ...prev, map: id }),
        replace: true,
        state: trailState(),
      });
  }

  // A step from the open map through its map idea `idea`, as the map is now.
  function takeStep(
    idea: string,
    map: string,
    key: string = crypto.randomUUID(),
  ) {
    const step: MapTrailStep = {
      key,
      from: doc().id,
      name: view().name(),
      idea,
      to: map,
      owner: activeOwner(),
      toName: mapName(map),
      view: snapshotView(),
      focus: focusId(),
      focusReturn,
      anchor: layoutAnchor(),
      focusReturnAnchor,
    };
    trailSteps.set(key, step);
    return step;
  }
  async function openLinkedMap(idea = selectedId()) {
    // A map being made for this idea opens once it is linked, rather than
    // the one it replaces, or nothing.
    if (
      idea &&
      createMapMutation.isPending &&
      createMapMutation.variables?.idea === idea
    )
      await until(() => !createMapMutation.isPending);
    const map = idea && view().map(idea);
    if (!idea || !map || openMutation.isPending) return;
    // A map just linked is still being read: opening it waits for that
    // rather than asking to try again.
    if (map !== doc().id && mapLook(map).kind === "loading") {
      await until(
        () => mapLook(map).kind !== "loading" || !mapLooksQuery.isFetching,
      );
      if (view().map(idea) !== map || openMutation.isPending) return;
    }
    if (!visitable(map)) return;
    finishWriting();
    setPeek(undefined);
    const step = takeStep(idea, map);
    setMapTrail((trail) => [...trail, step]);
    intendAddress(map, "push");
    try {
      await openMutation.mutateAsync({ id: map, owner: step.owner });
      track("map_idea_opened");
    } catch {
      setMapTrail((trail) => trail.filter((other) => other !== step));
    } finally {
      dropIntent(map);
    }
  }
  // The trail's back button. When the entry before this one is where the
  // step began, it is Back itself, so the trail and history never disagree.
  function trailBack() {
    const step = mapTrail().at(-1);
    if (!step || openMutation.isPending || addressMutation.isPending) return;
    void (async () => {
      // Moving through history would only pile up entries for this map.
      if (await trailGone(step)) return;
      if (mapTrail().at(-1) !== step) return;
      if (entryTrail().at(-1) === step.key && router.history.canGoBack())
        router.history.back();
      else void backAlongTrail("push");
    })();
  }
  // The notice Back left on passing a deleted map, for the open it goes on to.
  let passedDeleted:
    | { names: string[]; message: string; at: number }
    | undefined;
  // The map a trail step leads back to was deleted, here or in another tab:
  // there is no way back along the trail, and it says so.
  // `history`: reached by Back, which goes on past its entry along the rest
  // of the trail, so only its step is dropped and the notice only says it
  // was deleted.
  async function trailGone(step: MapTrailStep, history = false) {
    if (!(await step.owner.isDeleted(step.from).catch(() => false)))
      return false;
    if (mapTrail().at(-1) === step) {
      const name = `“${truncate(trailName(step), 40)}”`;
      if (history) {
        // Back goes on past it, along the rest of the trail, to an earlier
        // map, whose open keeps this said.
        setMapTrail((trail) => trail.slice(0, -1));
        const recent =
          passedDeleted && Date.now() - passedDeleted.at < 5000
            ? passedDeleted.names
            : [];
        const names = recent.includes(name) ? recent : [...recent, name];
        const message =
          names.length === 1
            ? `${names[0]} was deleted`
            : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} were deleted`;
        passedDeleted = { names, message, at: Date.now() };
        showNotice({ message });
        return true;
      }
      setMapTrail([]);
      showNotice({
        message: `${name} was deleted, so there is no way back to it`,
      });
      // The trail's button, which had the keys, is gone.
      canvas.focus({ preventScroll: true });
    }
    return true;
  }
  async function backAlongTrail(address: AddressMode) {
    const step = mapTrail().at(-1);
    if (!step || openMutation.isPending) return;
    if (await trailGone(step, address === "none")) return;
    if (mapTrail().at(-1) !== step || openMutation.isPending) return;
    // The map being left keeps its view for Forward, with its branch focus
    // and the view leaving that focus returns to.
    if (doc().id === step.to)
      trailSteps.set(step.key, {
        ...step,
        ahead: {
          view: snapshotView(),
          anchor: layoutAnchor(),
          focus: focusId(),
          focusReturn,
          focusReturnAnchor,
        },
      });
    // The step stays until its map is open, so a failed open can be tried
    // again; the trail drops it once the map it led to is left.
    intendAddress(step.from, address);
    try {
      await openMutation.mutateAsync({ id: step.from, owner: step.owner });
    } catch {
      return;
    } finally {
      dropIntent(step.from);
    }
    if (doc().id !== step.from) return;
    returnAlong(step);
  }
  // The open map, which `step` left from, shown again as it was left.
  function returnAlong(step: MapTrailStep) {
    // A map taken away from elsewhere leaves the idea unselected: keys meant
    // for the deleted map must not start rewriting it, nor the branch.
    const unselected = unselectedReturn === step.key;
    if (unselected) unselectedReturn = undefined;
    // Branch focus first, then the view inside it as it was left.
    if (step.focus && details().has(step.focus)) {
      focusBranch(step.focus);
      focusReturn = step.focusReturn ?? focusReturn;
      focusReturnAnchor = step.focusReturnAnchor ?? focusReturnAnchor;
      // The saved view's offsets belong to the layout as it was anchored.
      setLayoutAnchor(step.anchor);
    }
    restoreView(step.view, false);
    if (unselected) setSelectedId(undefined);
    if (!details().has(step.idea)) {
      showNotice({
        message: `The idea that opened “${truncate(step.toName, 30)}” is gone`,
      });
      return;
    }
    revealNode(step.idea);
    if (!unselected) setSelectedId(step.idea);
  }
  // The trail step a deletion elsewhere goes back along.
  let unselectedReturn: string | undefined;
  // The name of the map a trail step leads back to, as it is called now.
  const trailName = (step: MapTrailStep) =>
    (step.owner === workspace() &&
      catalog.data?.find((entry) => entry.id === step.from)?.name) ||
    step.name;

  // Peek: the linked map, view only, floating beside its idea.
  const [peek, setPeek] = createSignal<{ idea: string; map: string }>();
  // Where the peeked idea is on screen, from the layout and the view rather
  // than the idea's element, so the peek follows it through a pan, a zoom, a
  // resize or a view still easing into place.
  const peekAnchor = createMemo(() => {
    const current = peek();
    const node = current && positionedNodes().get(current.idea);
    if (!node) return;
    const origin = viewOrigin();
    const scale = zoom();
    const size = canvasSize();
    const bounds = canvas.getBoundingClientRect();
    const x =
      bounds.left + size.width / 2 + left() + scale * (node.x - origin.x);
    const y =
      bounds.top + size.height / 2 + top() + scale * (node.y - origin.y);
    return {
      left: x,
      top: y,
      right: x + scale * node.width,
      bottom: y + scale * node.height,
    };
  });
  // The peeked map with the looks of the maps its own map ideas stand for,
  // read together: a second query keyed on this one's data would suspend the
  // route each time a peek opens. Under "map-looks", so a map renamed or
  // deleted elsewhere refreshes it like the map ideas behind it.
  const peekQuery = createQuery(() => {
    const owner = activeOwner();
    const map = peek()?.map;
    return {
      queryKey: [
        "map-looks",
        owner.names.catalog,
        "peek",
        map ?? null,
      ] as const,
      queryFn: async () => {
        const stored = map ? await owner.readView(map) : undefined;
        if (!stored) return null;
        const ids = [
          ...new Set(
            stored.nodes.flatMap((node) => (node.map ? [node.map] : [])),
          ),
        ];
        return { view: stored, looks: await readMapLooks(owner, ids) };
      },
      enabled: !!map,
      staleTime: 0,
      gcTime: 0,
      // The map may be changing in another tab.
      refetchInterval: 10_000,
      // Loading shows in the peek, not as a suspended route (see keepList).
      placeholderData: null,
    };
  });
  // The peeked map, if it is the account's, is synced every few seconds
  // rather than with the cloud's next pass, so it leaves soon after it is
  // deleted on another device.
  createQuery(() => {
    const owner = activeOwner();
    const map = peek()?.map;
    return {
      queryKey: ["peek-sync", owner.names.catalog, map ?? null] as const,
      queryFn: async () => {
        if (map && cloud?.repository === owner) await cloud.check(map);
        return null;
      },
      enabled: !!map,
      staleTime: 0,
      gcTime: 0,
      refetchInterval: 5_000,
      retry: false,
      placeholderData: null,
    };
  });
  function togglePeek(idea = selectedId()) {
    const map = idea && view().map(idea);
    if (!idea || !map || peek()?.idea === idea) {
      setPeek(undefined);
      return;
    }
    if (!visitable(map)) return;
    // An idea out of view comes into it, so the peek stands beside it.
    revealNode(idea);
    keepInView(idea);
    setPeek({ idea, map });
    // On a phone the peek is a sheet along the bottom; the idea moves up
    // clear of it where there is room.
    const anchor = peekAnchor();
    if (anchor && window.innerWidth < PEEK_SHEET_BELOW) {
      const sheetTop =
        window.innerHeight - 8 - Math.min(416, 0.65 * window.innerHeight);
      const over = anchor.bottom + 12 - sheetTop;
      if (over > 0 && anchor.top - over >= 8)
        moveView({ left: left(), top: top() - over });
    }
    track("map_idea_peeked");
  }
  // A peek belongs to its idea and to the map it was opened over.
  createEffect(() => {
    const current = peek();
    // Its map was deleted, here or elsewhere: nothing is left to show.
    const gone = current && mapLook(current.map).kind === "missing";
    if (
      current &&
      (!positionedNodes().has(current.idea) ||
        view().map(current.idea) !== current.map ||
        gone)
    ) {
      setPeek(undefined);
      if (gone)
        untrack(() =>
          showNotice({ message: "The map you were peeking into was deleted" }),
        );
      // Closed from elsewhere (another tab, undo): the keys go back to the map.
      if (document.activeElement?.closest(".map-peek"))
        canvas.focus({ preventScroll: true });
    }
  });
  // Off screen, its idea leaves nothing for the peek to stand beside.
  createEffect(() => {
    const anchor = peekAnchor();
    canvasSize();
    if (
      anchor &&
      (anchor.bottom < 0 ||
        anchor.right < 0 ||
        anchor.top > window.innerHeight ||
        anchor.left > window.innerWidth)
    )
      untrack(() => {
        setPeek(undefined);
        if (document.activeElement?.closest(".map-peek"))
          canvas.focus({ preventScroll: true });
      });
  });
  createEffect(
    on(
      () => doc().id,
      () => setPeek(undefined),
      { defer: true },
    ),
  );

  // Linking: the picker chooses the map an idea stands for, or copies one in.
  const [linking, setLinking] = createSignal<string>();
  // The map the picker was opened over.
  let linkingDoc: string | undefined;
  // Choosing another map for a map idea starts from every map, the linked
  // one marked, rather than from a new map named like the idea; a link to a
  // map that isn't here starts from the idea's text, as for a plain idea.
  const pickerQuery = () => {
    const idea = linking() ?? "";
    const map = view().map(idea);
    return map && mapLook(map).kind !== "missing" ? "" : view().text(idea);
  };
  // Plain accessors, not expressions in the props: Solid wraps a conditional
  // prop in a memo that each read outside a root would leak.
  // Each opening reads the maps afresh: a read started for an earlier one
  // would miss a map made since, and offer its name as a new map.
  const [opening, setOpening] = createSignal(0);
  const pickerMaps = () =>
    choicesQuery.isPlaceholderData ? undefined : choicesQuery.data;
  const choicesQuery = createQuery(() => {
    const owner = activeOwner();
    const current = doc().id;
    return {
      queryKey: [
        "map-choices",
        owner.names.catalog,
        current,
        opening(),
      ] as const,
      queryFn: () => readMapChoices(owner, current),
      enabled: !!linking(),
      staleTime: 0,
      gcTime: 0,
      // The picker says it is loading while this stands in (see keepList).
      placeholderData: [] as LinkMapChoice[],
    };
  });
  async function readMapChoices(
    owner: ProjectRepository,
    current: string,
  ): Promise<LinkMapChoice[]> {
    const entries = await owner.list();
    const views = await Promise.all(
      entries.map(async (entry) => ({
        entry,
        view: await owner.readView(entry.id),
      })),
    );
    // How many maps link each map, the open one included.
    const usedIn = new Map<string, number>();
    for (const { view: stored } of views)
      for (const map of new Set(
        stored?.nodes.flatMap((node) => (node.map ? [node.map] : [])),
      ))
        usedIn.set(map, (usedIn.get(map) ?? 0) + 1);
    return views
      .filter(({ entry }) => entry.id !== current)
      .map(({ entry, view: stored }) => ({
        id: entry.id,
        name: stored?.name ?? entry.name,
        shape: stored && mapShape(stored),
        usedIn: usedIn.get(entry.id) ?? 0,
        createdAt: entry.createdAt,
      }));
  }
  // The picker opens to link, or to copy a map's ideas.
  const [pickerMode, setPickerMode] = createSignal<"link" | "copy">("link");
  function startLinking(idea = selectedId(), mode: "link" | "copy" = "link") {
    if (!idea) return;
    finishWriting();
    setPeek(undefined);
    setSelectedId(idea);
    batch(() => {
      setPickerMode(mode);
      setOpening((count) => count + 1);
      linkingDoc = doc().id;
      setLinking(idea);
    });
  }
  // The name comes from the picker: a map no idea here links yet has no look
  // read for it, so mapName would only say "the map".
  // Closes the picker and hands the keys back to the map, whichever way it
  // closed: the picked row went away with the picker. Returns the idea.
  // Set when Enter closed the picker, until that key comes up.
  let enterDown = false;
  let pickerKeyHeld = false;
  let pickerClosedAt = Number.NEGATIVE_INFINITY;
  createEffect(
    on(
      () => doc().id,
      () => {
        if (!takingMap && !untrack(linking)) return;
        takingMap = false;
        takenAt = performance.now();
      },
      { defer: true },
    ),
  );
  function finishLinking() {
    const idea = linking();
    // The picker reports its close a moment after it closed. By then the
    // keys may be writing in an idea, which must keep them.
    if (!idea) return;
    setLinking(undefined);
    if (enterDown) {
      pickerKeyHeld = true;
      pickerClosedAt = performance.now();
    }
    canvas.focus({ preventScroll: true });
    // The dialog hands focus back as it goes, to a control a map switch may
    // have taken away: the map keeps the keys then.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        canvas.focus({ preventScroll: true });
    });
    return idea;
  }
  // The picker belongs to its idea and to the map it was opened over.
  createEffect(() => {
    const idea = linking();
    if (idea && !details().has(idea)) {
      takenAt = performance.now();
      untrack(finishLinking);
      // A map gone from under the picker (deleted, or its account gone)
      // says so itself.
      if (untrack(doc).id === linkingDoc && details().size)
        showNotice({ message: "The idea you were linking was deleted" });
    }
  });
  createEffect(
    on(
      () => doc().id,
      () => {
        if (!untrack(linking)) return;
        untrack(finishLinking);
      },
      { defer: true },
    ),
  );
  function linkMap(
    idea: string,
    map: string,
    name = mapName(map),
    { made = false }: { made?: boolean } = {},
  ) {
    if (!details().has(idea) || map === doc().id) return;
    const changed = command((doc) => setNodeMap(doc, idea, map));
    if (!changed) {
      showNotice({
        message: `“${truncate(nodeLabel(idea), 30)}” already stands for “${truncate(name, 30)}”`,
      });
      return;
    }
    track("map_idea_linked");
    const label = truncate(nodeLabel(idea), 30);
    const same =
      name.trim().toLocaleLowerCase() ===
      nodeLabel(idea).trim().toLocaleLowerCase();
    showNotice({
      message: made
        ? same
          ? `Made the map “${label}” and linked it`
          : `Made the map “${truncate(name, 30)}” for “${label}”`
        : same
          ? `“${label}” now stands for the map of that name`
          : `“${label}” now stands for “${truncate(name, 30)}”`,
      action: { label: "Undo", run: undo },
    });
    // The card grows a drawing; keep all of it in view once it is measured.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (details().has(idea)) keepInView(idea);
      }),
    );
  }
  function unlinkMap(idea = selectedId()) {
    if (!idea || !view().map(idea)) return;
    command((doc) => setNodeMap(doc, idea, null));
    showNotice({
      message: `“${truncate(nodeLabel(idea), 40)}” is a plain idea again`,
      action: { label: "Undo", run: undo },
    });
  }
  // Copies a map's ideas in under an idea: the ideas under its central idea,
  // then any other central ideas with theirs. A map idea becomes a plain idea
  // in the same step, whichever map it stood for: the copy takes the link's
  // place, so Open and Peek never lead to a map other than the one copied.
  async function copyMapInto(
    idea: string,
    map: string,
    { turn = false }: { turn?: boolean } = {},
  ) {
    const owner = activeOwner();
    const stored = await queryClient.fetchQuery({
      queryKey: ["map-view", owner.names.catalog, map],
      queryFn: async () => (await owner.readView(map)) ?? null,
      staleTime: 0,
      gcTime: 0,
    });
    if (!details().has(idea)) return;
    // Turning a map idea into a copy twice copies once: the second finds it
    // no longer stands for that map.
    if (turn && view().map(idea) !== map) return;
    if (!stored) {
      showNotice({ message: "That map can't be read from here." });
      return;
    }
    const [first, ...others] = projectForest(stored);
    const entries = [...(first?.children ?? []), ...others].map(forestEntry);
    const linked = view().map(idea);
    const unlink = linked !== undefined;
    const name = truncate(stored.name, 30);
    const linkedLook = linked === undefined ? undefined : mapLook(linked);
    const replaced =
      linked === undefined || linked === map
        ? " in place of the link"
        : linkedLook?.kind === "ready"
          ? ` in place of the link to “${truncate(linkedLook.name, 30)}”`
          : " in place of its link";
    // The idea stands in for the copied map's central idea: it takes that
    // idea's note when it has none of its own.
    const note =
      turn && first?.note?.trim() && !view().note(idea).trim()
        ? first.note.slice(0, LIMITS.note)
        : undefined;
    const change = (doc: ProjectDocument) => {
      if (unlink) setNodeMap(doc, idea, null);
      if (note) setNodeNote(doc, idea, note);
    };
    // Nothing to copy changes nothing: a link to it stays a link.
    if (!entries.length) {
      showNotice({
        message: `“${name}” has only its central idea, so there is nothing to copy yet`,
      });
      return;
    }
    setSelectedId(idea);
    if (collapsedIds().has(idea)) toggleCollapse(idea);
    pasteOutline(entries, {
      parent: idea,
      change,
      // A copy comes into view without zooming in on it.
      zoomIn: false,
      message: (count) =>
        `Copied ${count} ${count === 1 ? "idea" : "ideas"} from “${name}”${
          unlink ? replaced : ""
        }`,
    });
    track("map_idea_copied");
  }
  // Every new map still on its way, not only the latest, is known by this.
  const CREATE_LINKED_KEY = ["project", "create-linked"];
  const createMapMutation = createMutation(() => ({
    mutationKey: CREATE_LINKED_KEY,
    mutationFn: async ({ idea, name }: { idea: string; name: string }) => {
      const owner = activeOwner();
      // Where it was asked for: the map, and what the idea linked to then.
      const from = doc().id;
      const before = view().map(idea);
      const clipped = clipName(name.trim()) || "New map";
      const handle = await owner.create({
        name: clipped,
        root: { text: name.slice(0, LIMITS.text) },
      });
      const map = handle.id;
      await handle.close();
      // Saved to the cloud now, so the account's other devices find it as
      // soon as they see the link.
      if (owner === cloud?.repository) cloud.refresh();
      // Making a map here does not make it the one to open next time, unless
      // another map was opened meanwhile.
      if (doc().id === from) await owner.setLatestProject(from).catch(() => {});
      await queryClient.invalidateQueries({
        queryKey: catalogKey(owner.names.catalog),
      });
      return { idea, map, name: clipped, owner, from, before };
    },
    onSuccess: ({ idea, map, name, owner, from, before }) => {
      // Linked only where it was asked for, and not over a link made since.
      if (owner !== activeOwner()) return;
      if (doc().id !== from || !details().has(idea)) {
        showNotice({ message: `Made the map “${truncate(name, 30)}”` });
        return;
      }
      if (view().map(idea) !== before) {
        showNotice({
          message: `Made the map “${truncate(name, 30)}”; “${truncate(nodeLabel(idea), 30)}” was linked elsewhere meanwhile, so it stays as it is`,
        });
        return;
      }
      linkMap(idea, map, name, { made: true });
    },
    onError: (error) =>
      showNotice({
        message:
          error instanceof Error ? error.message : "Could not make that map.",
      }),
  }));

  // Past the first or last sibling, Up/Down continue to the closest idea above
  // or below on screen, preferring ideas in the same column.
  function nearbyIdea(id: string, arrow: "left" | "right" | "up" | "down") {
    if (arrow !== "up" && arrow !== "down") return;
    const from = positionedNodes().get(id);
    if (!from) return;
    const center = (node: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => ({
      x: node.x + node.width / 2,
      y: node.y + node.height / 2,
    });
    const start = center(from);
    let best: { id: string; score: number } | undefined;
    for (const node of layout().nodes) {
      const point = center(node);
      const dy = point.y - start.y;
      if (arrow === "up" ? dy >= -1 : dy <= 1) continue;
      const score = Math.abs(dy) + Math.abs(point.x - start.x) * 2;
      if (!best || score < best.score) best = { id: node.id, score };
    }
    return best?.id;
  }

  // F6 / Shift+F6 cycle focus between the canvas and each labelled toolbar
  // or panel, the conventional escape hatch for widgets that use Tab.
  function cycleRegions(direction: 1 | -1) {
    const focusable =
      'button:not(:disabled), input:not(:disabled), textarea, [tabindex="0"]';
    const regions: HTMLElement[] = [
      canvas,
      ...Array.from(
        canvas.querySelectorAll<HTMLElement>("[data-toolbar][aria-label]"),
      ).filter(
        (region) =>
          !region.parentElement?.closest("[data-toolbar][aria-label]") &&
          region.querySelector(focusable),
      ),
    ];
    const active = document.activeElement;
    const current = Math.max(
      0,
      regions.findIndex(
        (region, index) => index > 0 && active && region.contains(active),
      ),
    );
    const next =
      regions[(current + direction + regions.length) % regions.length];
    if (next === canvas) canvas.focus({ preventScroll: true });
    // A panel is entered at its content, not at its close button.
    else
      (
        next.querySelector<HTMLElement>(
          '[aria-label="Idea notes"], [role="tree"] [tabindex="0"]',
        ) ?? next.querySelector<HTMLElement>(focusable)
      )?.focus();
  }

  // Feature discovery: count each opening, however it happened.
  for (const [opened, event] of [
    [outlineOpen, "outline_opened"],
    [notesOpen, "notes_opened"],
    [
      () => showPreferences() && preferencesTab() === "shortcuts",
      "shortcuts_opened",
    ],
    [() => Boolean(focusId()), "branch_focused"],
  ] as const)
    createEffect(on(opened, (open) => open && track(event), { defer: true }));

  const saveView = debounce(
    (
      owner: ProjectRepository,
      handle: ProjectHandle,
      value: ViewportPreference,
    ) => {
      if (handleRepository !== owner || activeHandle !== handle) return;
      viewportMutation.mutate({ owner, id: handle.id, value });
    },
    200,
  );
  createEffect(() => {
    const handle = activeHandle;
    const owner = handleRepository;
    const currentDoc = doc();
    const value: ViewportPreference = {
      left: left(),
      top: top(),
      zoom: zoom(),
      anchor: mapAnchor(),
      collapsed: [...collapsedIds()],
    };
    if (!handle || handle.doc !== currentDoc) return;
    saveView(owner, handle, value);
  });

  // Nodes can disappear through remote edits or undo, including the one being
  // edited; local state that refers to them is released.
  createEffect(() => {
    const ids = details();
    const id = selectedId();
    if (id && !ids.has(id))
      untrack(() => {
        finishWriting();
        setSelectedId(undefined);
        setColorScope("node");
      });
    // Undo or a remote reparenting can select a node inside a folded branch.
    if (id && ids.has(id) && !visibleIds().has(id))
      untrack(() => revealNode(id));
    setCollapsedIds((current) =>
      [...current].every((key) => (ids.get(key)?.descendants ?? 0) > 0)
        ? current
        : new Set(
            [...current].filter((key) => (ids.get(key)?.descendants ?? 0) > 0),
          ),
    );
    // Sizes of ideas no longer in the map are dropped; nothing reads them.
    for (const key of ideaSizes.keys())
      if (!ids.has(key)) ideaSizes.delete(key);
  });

  // Discards only the local preview; the document is left untouched.
  function cancelPointer() {
    if (!pointer) return;
    const id = pointer.id;
    pointer = undefined;
    batch(() => {
      setDrag(undefined);
      setDropTarget(undefined);
      setPanning(false);
    });
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }

  function resetProjectUi() {
    finishWriting();
    editorSelection = undefined;
    cancelPointer();
    suppressClick = false;
    batch(() => {
      setProjectNameDraft(undefined);
      setSelectedId(undefined);
      setCollapsedIds(new Set<string>());
      setColorScope("node");
      ideaSizes.clear();
      setSizesVersion((version) => version + 1);
      setLayoutAnchor(undefined);
      setLeft(0);
      setTop(0);
      setZoom(1);
      setShowLoad(false);
      setReturnView(undefined);
      setFocusId(undefined);
    });
    focusMap();
  }

  function focusMap() {
    // A first visit opens a project after the analytics banner has appeared;
    // keep "Accept all" focused until the visitor chooses.
    const banner = consentOpen()
      ? document.querySelector<HTMLButtonElement>(
          '[aria-label="Analytics choice"] button',
        )
      : null;
    (banner ?? canvas).focus({ preventScroll: true });
  }

  // What tells a map in Open map from others of its name.
  const openMapDetail = (project: ReturnType<typeof savedProjects>[number]) =>
    project.id === doc().id
      ? "Open now"
      : (twinLabel(project, savedProjects()) ??
        `Created ${formatDate(project.createdAt)}`);

  async function performOpenProject({
    id,
    owner,
  }: {
    id: string;
    owner: ProjectRepository;
  }) {
    const target = owner;
    try {
      await activeHandle?.flush();
      const handle = await target.open(id);
      await activate(handle, target);
      if (!owned(target) || disposed) return;
      // An edited placeholder was adopted instead; the chosen map stays in
      // the Load list.
      if (activeHandle !== handle) return;
      const state = handle.state();
      if (state.status === "ready") {
        track("project_opened", { idea_count: details().size });
        setStorageMessage("");
        const opened = `Opened “${truncate(state.view.name, 40)}”`;
        const passed =
          passedDeleted && Date.now() - passedDeleted.at < 5000
            ? passedDeleted.message
            : undefined;
        passedDeleted = undefined;
        showNotice({ message: passed ? `${passed}. ${opened}` : opened });
      } else setStorageMessage("Map is still loading.");
    } catch (error) {
      if (!owned(target) || disposed) return;
      // A map deleted meanwhile is no storage fault: the notice says so in
      // the words an address to it gets.
      if (await target.isDeleted(id).catch(() => false))
        showNotice({ message: MAP_NOT_HERE });
      else
        setStorageMessage(
          error instanceof Error ? error.message : "Could not open this map.",
        );
      throw error;
    }
  }

  // Puts a map the user just made on screen. A placeholder edited while it
  // was made is adopted at that commit, and the new map opens with a second
  // one. Returns whether the new map is on screen.
  // The user made it, so it gets a history entry of its own.
  // `address`: a map made in place of a deleted one takes its entry.
  async function activateCreated(
    handle: ProjectHandle,
    owner: ProjectRepository,
    address: AddressMode = "push",
  ) {
    intendAddress(handle.id, address);
    try {
      const committed = await activate(handle, owner);
      if (!committed || activeHandle === handle) return committed;
      if (!owned(owner) || disposed) return false;
      const again = await owner.open(handle.id);
      await activate(again, owner);
      return activeHandle === again;
    } finally {
      dropIntent(handle.id);
    }
  }

  async function performCreateNewProject() {
    const target = repository;
    try {
      await activeHandle?.flush();
      // An edited placeholder is saved first, so the new map opens beside it
      // instead of being adopted away.
      if (!activeHandle && doc().version() !== draftVersion) {
        await adoptDraft(target);
        if (target !== repository || disposed) return;
      }
      const projects = await queryClient.fetchQuery({
        queryKey: catalogKey(target.names.catalog),
        queryFn: () => target.list(),
      });
      const name = generateProjectName(projects.map((project) => project.name));
      // A new map keeps itself where maps are kept: it follows the
      // preferences for all maps.
      const handle = await target.create({
        name,
        root: { text: "New idea" },
      });
      if (!(await activateCreated(handle, target))) return;
      if (target !== repository || disposed) return;
      setStorageMessage("");
      selectFirstIdea();
      track("project_created", {
        trigger: "menu",
        project_count: projects.length + 1,
      });
    } catch (error) {
      if (target !== repository || disposed) return;
      setStorageMessage(
        error instanceof Error ? error.message : "Could not create a map.",
      );
      throw error;
    }
  }

  // Deleting the open map. The dialog asks first, and says how many ideas in
  // other maps link to it: they show "Map not found" afterwards.
  const backlinksQuery = createQuery(() => {
    const owner = activeOwner();
    const id = doc().id;
    return {
      queryKey: ["map-backlinks", owner.names.catalog, id] as const,
      queryFn: () => countBacklinks(owner, id),
      enabled: deleteOpen(),
      staleTime: 0,
      gcTime: 0,
      // Counted again while the dialog is open: another tab may link an
      // idea to it meanwhile, which changes no catalog entry to hear of.
      refetchInterval: 2000,
      // Nothing to say while they are counted (see keepList).
      placeholderData: 0,
    };
  });
  const backlinks = () => backlinksQuery.data ?? 0;
  // Counted as readMapChoices counts the maps that use each map.
  async function countBacklinks(owner: ProjectRepository, id: string) {
    const entries = (await owner.list()).filter((entry) => entry.id !== id);
    const views = await Promise.all(
      entries.map((entry) => owner.readView(entry.id)),
    );
    let count = 0;
    for (const stored of views)
      for (const node of stored?.nodes ?? []) if (node.map === id) count++;
    return count;
  }
  // Whether deleting the open map also deletes a cloud copy, and so its
  // share link.
  const deletesCloudCopy = () =>
    activeOwner().scope.namespace !== ANONYMOUS_NAMESPACE && saving().cloud;
  const deleteMapMutation = createMutation(() => ({
    mutationKey: ["project", "delete"],
    mutationFn: performDeleteMap,
  }));
  // The map the open confirmation is about, fixed when it opened: Back or
  // another tab may put another map on screen meanwhile, which closes it.
  let deleteTarget: { id: string; owner: ProjectRepository } | undefined;
  function openDeleteMap() {
    finishWriting();
    finishProjectName();
    deleteTarget = { id: doc().id, owner: activeOwner() };
    setDeleteOpen(true);
  }
  // Dialogs about the open map close when another map takes the screen
  // (Back, Forward, another tab): left open, they would act on that map
  // instead, such as sharing a private one.
  createEffect(
    on(
      () => doc().id,
      (id) => {
        untrack(() => {
          if (deleteOpen() && deleteTarget?.id !== id) {
            deleteTarget = undefined;
            setDeleteOpen(false);
          }
          if (showShare()) setShowShare(false);
          if (showImage()) setShowImage(false);
          if (menuOpen()) setMenuOpen(false);
          // An idea's menu, too: its items would act on the new map.
          if (contextMenu()) setContextMenu(undefined);
          // A search belongs to its map; Esc there would bring back the
          // view of the map it began on.
          if (searchOpen()) {
            searchReturn = undefined;
            batch(() => {
              setSearchOpen(false);
              setSearchQuery("");
            });
          }
        });
      },
      { defer: true },
    ),
  );
  function closeDeleteMap() {
    setDeleteOpen(false);
    canvas.focus({ preventScroll: true });
  }
  function confirmDeleteMap() {
    const target = deleteTarget;
    deleteTarget = undefined;
    if (deleteMapMutation.isPending || !target || target.id !== doc().id) {
      setDeleteOpen(false);
      return;
    }
    // The dialog stays, saying it is deleting, until the delete is recorded
    // (see performDeleteMap): closing the tab once it is gone loses nothing.
    deleteMapMutation.mutate({
      id: target.id,
      owner: target.owner,
      name: view().name(),
    });
  }
  // Another tab, or another device, deleted the map open here: this tab
  // leaves it too.
  async function leaveIfDeleted(owner: ProjectRepository) {
    const id = activeHandle?.id;
    if (!id || handleRepository !== owner || deleteMapMutation.isPending)
      return;
    const mark = (await owner.deleted().catch(() => undefined))?.get(id);
    if (!mark) return;
    if (activeHandle?.id !== id || deleteMapMutation.isPending) return;
    deleteMapMutation.mutate({
      id,
      owner,
      name: view().name(),
      elsewhere: mark.foreign ? "foreign" : mark.elsewhere ? "device" : "tab",
      kept: mark.kept,
    });
  }

  // Deletes a map from this browser and, through the cloud workspace, from
  // Mindgrab Cloud, which turns off its share link. Another map takes the
  // screen first, which closes this one: the newest other map, or a new one
  // when none is left, as on a first visit. `elsewhere`: another tab or
  // device deleted it, and this one finishes the job for its own copy.
  // `kept`: the map this device kept of it, with the changes made here that
  // the cloud never got; it takes the screen, with anything typed since.
  // A kept copy's name, shortened before its "(kept from this device)",
  // which says what it is.
  // Another device saved a different map under this one's id, so this
  // device's map is now the kept copy, and the cloud's comes down beside it.
  function sameIdMessage(name: string, kept: string) {
    return `Another device saved a different “${truncate(name, 24)}” to Mindgrab Cloud. This device's is “${keptLabel(kept)}”.`;
  }
  function keptLabel(name: string) {
    const suffix = " (kept from this device)";
    return name.endsWith(suffix)
      ? `${truncate(name.slice(0, -suffix.length), 24)}${suffix}`
      : truncate(name, 40);
  }

  async function performDeleteMap({
    id,
    owner,
    name,
    elsewhere,
    kept,
  }: {
    id: string;
    owner: ProjectRepository;
    name: string;
    elsewhere?: "tab" | "device" | "foreign";
    kept?: string;
  }) {
    // Taken from elsewhere, the map that replaces it holds no Enter typed
    // for this one. A kept copy goes on with the editing instead.
    if (elsewhere && !kept) takingMap = true;
    // A kept copy takes over the editing as it is, idea text or map name
    // half typed: nothing is closed, so no key lands in the deleted map.
    if (!kept) {
      finishWriting();
      finishProjectName();
    }
    if (elsewhere)
      batch(() => {
        setDeleteOpen(false);
        // Its "This map" switches would act on the map that takes its
        // place, and it would hide the notice saying why.
        setShowPreferences(false);
        // A search would select its match in the map that takes its place.
        searchReturn = undefined;
        setSearchOpen(false);
        setSearchQuery("");
      });
    const target = repository;
    const label = truncate(name, 40);
    let keptName: string | undefined;
    // Gone back past other deleted maps, whose open says them all.
    let walkedBack = false;
    try {
      // Marked before anything else is awaited, and before the dialog goes,
      // so a tab closed as soon as it is gone has still deleted the map.
      if (!elsewhere) {
        try {
          await owner.markDeleted(id);
        } finally {
          setDeleteOpen(false);
        }
      }
      const claim = (
        await owner.list({ includeClaims: true, includeDeleted: true })
      ).find((entry) => entry.id === id)?.claim;
      // A map opened from a map idea goes back the way it came, as Back
      // would, also when another tab or device deleted it: the idea it was
      // opened from is selected again, and the history entry left behind is
      // the deleted map's, not a second copy of the map that took its place.
      const step = mapTrail().at(-1);
      // A map along the trail that is still here: not this one, still open,
      // nor one marked deleted whose removal a closed tab never finished.
      const stillHere = async (candidate: MapTrailStep) =>
        candidate.from !== id &&
        !(await candidate.owner.isDeleted(candidate.from).catch(() => true)) &&
        (await candidate.owner.hasProject(candidate.from).catch(() => false));
      // Changes kept in a new map come first: that map takes the screen.
      if (!kept && doc().id === id && step && (await stillHere(step))) {
        const [late, setLate] = createSignal(false);
        const timer = setTimeout(() => setLate(true), 3000);
        if (elsewhere) unselectedReturn = step.key;
        trailBack();
        await until(() => doc().id !== id || late());
        clearTimeout(timer);
      } else if (
        !kept &&
        doc().id === id &&
        step &&
        entryTrail().at(-1) === step.key &&
        router.history.canGoBack()
      ) {
        // The map it came from went too: Back goes on past that one as well,
        // to the latest map along the trail still here, saying each deleted.
        const trail = mapTrail();
        let earlier: MapTrailStep | undefined;
        for (const candidate of trail.slice(0, -1).reverse())
          if (await stillHere(candidate)) {
            earlier = candidate;
            break;
          }
        if (earlier && doc().id === id) {
          const [late, setLate] = createSignal(false);
          const timer = setTimeout(() => setLate(true), 3000);
          if (elsewhere) unselectedReturn = earlier.key;
          const deleted = `“${label}”`;
          passedDeleted = {
            names: [deleted],
            message: `${deleted} was deleted`,
            at: Date.now(),
          };
          walkedBack = true;
          leavingDeleted = id;
          try {
            router.history.back();
            await until(() => doc().id !== id || late());
          } finally {
            leavingDeleted = undefined;
            clearTimeout(timer);
          }
        }
      }
      if (kept && doc().id === id) {
        const handle = await owner.open(kept).catch(() => undefined);
        keptName = handle && projectName(handle.doc);
        // The copy holds this map's history under the same idea ids, so the
        // view, the selection and an open editor carry over, and what was
        // typed since the copy was made comes with it.
        if (handle)
          await activate(handle, owner, {
            keepView: true,
            merge: () => doc().snapshot(),
          });
      }
      if (kept && doc().id === id) {
        finishWriting();
        finishProjectName();
      }
      // One tab at a time finds the map to show instead, so tabs that all
      // had the only map open share the one new map the first makes.
      const replace = async () => {
        if (doc().id !== id) return;
        const others = (await target.list())
          .filter((entry) => entry.id !== id)
          .sort(newestFirst)
          .map((entry) => entry.id);
        const handle = await openFirstReadable(target, others).catch(
          () => undefined,
        );
        if (handle) await activate(handle, target);
        else {
          const created = await target.create({
            name: generateProjectName([]),
            root: { text: "New idea" },
          });
          if (await activateCreated(created, target, "replace"))
            selectFirstIdea();
        }
      };
      await (globalThis.navigator?.locks
        ? navigator.locks.request(
            `${target.names.catalog}/replace-deleted`,
            replace,
          )
        : replace());
      if (!owned(owner) || disposed) return;
      // Still on screen: another map did not open, so nothing is deleted.
      if (doc().id === id) {
        if (!elsewhere) await owner.unmarkDeleted(id).catch(() => {});
        throw new Error(`Could not delete “${label}”.`);
      }
      await owner.remove(id);
      // An anonymous map's copy in the account goes with it.
      if (claim && owner !== target && claim.ownerId === activeUserId)
        await target.remove(claim.targetId);
    } catch (error) {
      if (!owned(owner) || disposed) return;
      setStorageMessage(
        error instanceof Error ? error.message : `Could not delete “${label}”.`,
      );
      throw error;
    } finally {
      // Only the switch this delete made counts as taken.
      takingMap = false;
    }
    if (!walkedBack || doc().id === id)
      showNotice({
        message:
          elsewhere === "foreign" && keptName
            ? sameIdMessage(name, keptName)
            : elsewhere === "device" || elsewhere === "foreign"
              ? keptName
                ? `“${truncate(name, 24)}” was deleted on another device. Your changes are in a copy, “${keptLabel(keptName)}”.`
                : `“${label}” was deleted on another device`
              : elsewhere
                ? `“${label}” was deleted in another tab`
                : `Deleted “${label}”`,
      });
    if (elsewhere || owner.scope.namespace === ANONYMOUS_NAMESPACE) return;
    try {
      await cloud?.deleteCloudCopies();
    } catch {
      if (owned(owner) && !disposed)
        showNotice({
          message: `Deleted “${label}” here. It leaves Mindgrab Cloud once the cloud can be reached.`,
        });
    }
  }

  function finishProjectName() {
    const name = projectNameDraft()?.trim();
    setProjectNameDraft(undefined);
    if (!name) return;
    try {
      if (command((doc) => renameProject(doc, name))) track("project_renamed");
    } catch {
      setStorageMessage("Project names can be at most 200 bytes long.");
    }
  }

  async function performSave() {
    finishWriting();
    finishProjectName();
    if (!activeHandle) await adoptDraft(repository);
    const owner = handleRepository;
    const handle = activeHandle;
    if (!handle) return;
    setShowLoad(false);
    try {
      await localSave.save();
      if (handleRepository !== owner || activeHandle !== handle || disposed)
        return;
      track("project_saved", { local: saving().local });
      if (saving().local) {
        setStorageMessage("");
        showNotice({ message: "Saved locally" });
      } else
        setStorageMessage(
          "Local saving is off. Export a backup to keep your work.",
        );
    } catch (error) {
      if (handleRepository !== owner || activeHandle !== handle || disposed)
        return;
      throw error;
    }
  }

  async function performRetryLocalSaving() {
    if (!activeHandle) await initializeWorkspace();
    for (const recovery of [...parked]) {
      await recovery.save();
      parked.delete(recovery);
      // A repository still in use (a swap parked its handle) stays open.
      if (
        !owned(recovery.repository) &&
        ![...parked].some((other) => other.repository === recovery.repository)
      )
        await recovery.repository.close();
    }
    setRecoveryPending(parked.size > 0);
    if (activeHandle) await localSave.save();
    else await adoptDraft(repository);
  }

  async function saveBeforeAuth(action: "login" | "logout") {
    finishWriting();
    finishProjectName();
    // An edited placeholder leaves as a saved map; only broken storage stops it.
    if (!activeHandle)
      try {
        await adoptDraft(repository);
      } catch {
        setStorageMessage("Wait for local map storage before leaving.");
        return false;
      }
    const owner = handleRepository;
    const handle = activeHandle;
    if (!handle) {
      setStorageMessage("Wait for local map storage before leaving.");
      return false;
    }
    setAuthNavigationPending(true);
    cloud?.destroy();
    cloud = undefined;
    // A copy in progress must not race the navigation.
    await queryClient.cancelQueries({ queryKey: migrationKey });
    owner.setRelaysPaused(true);
    let leaving = false;
    try {
      await retryLocalSaving();
      if (handleRepository !== owner || activeHandle !== handle || disposed)
        return false;
      await handle.refreshMetadata();
      await owner.setLatestProject(handle.id);
      await owner.setPreference(`project/${handle.id}/view`, {
        left: left(),
        top: top(),
        zoom: zoom(),
        anchor: mapAnchor(),
        collapsed: [...collapsedIds()],
      });
      await handle.flush();
      if (handleRepository !== owner || activeHandle !== handle || disposed)
        return false;
      await auth.prepareNavigation(action);
      leaving = true;
      if (action === "login")
        track("sign_in_started", { project_count: savedProjects().length });
      else track("signed_out");
      return true;
    } catch {
      if (handleRepository !== owner || disposed) return false;
      setStorageMessage(
        "Could not save your map before leaving. Free up browser storage and retry.",
      );
      return false;
    } finally {
      if (!leaving) {
        setAuthNavigationPending(false);
        owner.setRelaysPaused(false);
        startCloud();
      }
    }
  }

  async function performOpenLoad() {
    finishWriting();
    const owner = repository;
    try {
      cloud?.retry();
      const projects = await queryClient.fetchQuery({
        queryKey: catalogKey(owner.names.catalog),
        queryFn: () => owner.list(),
      });
      if (repository !== owner || disposed) return;
      setStorageMessage("");
      setShowLoad(true);
      track("project_list_opened", { project_count: projects.length });
    } catch (error) {
      if (repository !== owner || disposed) return;
      setStorageMessage("Could not list maps. Browser storage is unavailable.");
      throw error;
    }
  }

  function load(id: string) {
    // The open map is already here: choosing it only closes the menu.
    if (id === doc().id) return;
    const source = anonymousRepo();
    const anonymous = source && !catalog.data?.some((map) => map.id === id);
    intendAddress(id, "push");
    openedOffTrail = id;
    openMutation.mutate(
      { id, owner: anonymous ? source : repository },
      {
        onSettled: () => {
          dropIntent(id);
          if (openedOffTrail === id) openedOffTrail = undefined;
        },
      },
    );
  }

  async function performExportCurrentProject() {
    finishWriting();
    finishProjectName();
    try {
      const name = view().name();
      const json = exportProjectDocument(session().doc, {
        colors: colorPreferences(preferences()),
        links: preferences().linkStyle,
        viewport: { left: left(), top: top(), zoom: zoom() },
        ...(mapAnchor() && { anchor: mapAnchor() }),
      });
      await writeProjectFile(name, json);
      // A backup holds one map: the maps its ideas stand for need their own
      // to keep those links working elsewhere.
      // Maps already gone have nothing left to back up.
      const linked = [...new Set(view().maps())].filter(
        (map) => mapLook(map).kind !== "missing",
      ).length;
      showNotice({
        message: linked
          ? `Exported “${truncate(name, 30)}”. Back up its ${linked === 1 ? "linked map" : `${linked} linked maps`} too, to keep the links.`
          : `Exported “${truncate(name, 40)}”`,
      });
      track("project_exported", { format: "json", idea_count: details().size });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStorageMessage(
          error instanceof Error ? error.message : "Could not export this map.",
        );
        throw error;
      }
    }
  }

  // The id an imported map keeps, so links to it from other imported maps
  // still lead to it: its backup's, while no map here has it. An account's
  // map registers it in the cloud first, as a claimed copy does, so an id
  // another account owns, or one the account's cloud has for another map
  // not on this device, gives way to a fresh one, as does the id of a map
  // the account deleted. `release` gives a registration back when the map
  // ends up under another id after all. `ours`: the id is one of the
  // account's maps, kept on another device, which links to it still mean.
  async function importId(
    owner: ProjectRepository,
    id: string | undefined,
  ): Promise<{ id?: string; release?: () => Promise<void>; ours?: boolean }> {
    if (!id || (await owner.hasProject(id))) return {};
    if (owner.scope.namespace === ANONYMOUS_NAMESPACE) return { id };
    const ownerId = activeUserId;
    if (!ownerId || owner.scope.namespace !== accountNamespace(ownerId))
      return {};
    const levels = await owner.preferences.levels(id);
    // The account keeps this map out of the cloud on another device.
    if (levels.map.saveInCloud === false) return { ours: true };
    // A map kept out of the cloud must not register, so it can't be checked.
    if (!savingOf(resolvePreferences(levels)).cloud) return {};
    const api = new LoroApi(undefined, undefined, ownerId, queryClient);
    const signal = AbortSignal.timeout(CLOUD_CATALOG_TIMEOUT_MS);
    try {
      const listed = await api.list(signal);
      if (listed.some((project) => project.projectId === id))
        return { ours: true };
      await api.register(id, signal, { fresh: true });
    } catch {
      return {};
    }
    return {
      id,
      // Only borrowed: the id may still take a map, such as another device's
      // that registered it meanwhile.
      release: () =>
        api
          .remove(id, AbortSignal.timeout(CLOUD_CATALOG_TIMEOUT_MS), {
            keptOut: true,
          })
          .catch(() => {}),
    };
  }

  async function performImportProjectFromFile() {
    finishWriting();
    const owner = repository;
    try {
      const file = await readProjectFile();
      if (!file || owner !== repository || disposed) return;
      if (file.size > PROJECT_FILE_MAX_BYTES)
        throw new ProjectFileError(
          "Project file exceeds the 10 MiB size limit.",
        );
      const imported = parseProjectFile(await file.text());
      if (owner !== repository || disposed) return;
      const { content, preferences, id } = prepareProjectImport(imported);
      await activeHandle?.flush();
      if (owner !== repository || disposed) return;
      if (!activeHandle && doc().version() !== draftVersion) {
        await adoptDraft(owner);
        if (owner !== repository || disposed) return;
      }
      // A backup of a map that is here imports as a copy, whose links
      // still lead where the map's do.
      const here = !!id && (await importedHere(owner, id));
      const kept = await importId(owner, id);
      if (owner !== repository || disposed) {
        await kept.release?.();
        return;
      }
      // Its links follow the maps imported earlier under new ids.
      const handle = await owner
        .importContent(
          relinkContent(content, await importReroutes(owner)),
          kept.id,
        )
        .catch(async (error: unknown) => {
          await kept.release?.();
          throw error;
        });
      // A map that took its registered id records it; one that could not
      // gives it back, unless another tab's import took it meanwhile.
      // Unrecorded, its sync registers it again, harmlessly.
      if (kept.release && kept.id) {
        if (handle.id !== kept.id) {
          if (!(await owner.hasProject(kept.id))) await kept.release();
        } else
          await owner
            .markCloudAttempted(handle.id)
            .then(() => owner.markRegistered(handle.id))
            .catch(() => {});
      }
      // Its id was taken by another account, or by a map the account
      // deleted, so it took a fresh one: links to the old one, from the maps
      // here and those imported later, lead to it. Not when the account still
      // has that map on another device: the links there lead to it.
      if (
        id &&
        !here &&
        !kept.ours &&
        handle.id !== id &&
        !(await owner.hasProject(id))
      )
        await owner
          .markImportedAs(id, handle.id)
          .then(async () => relinkImported(owner, await importReroutes(owner)))
          .catch(() => {});
      if (owner !== repository || disposed) {
        await handle.close();
        return;
      }
      // The backup's colors and connection style become the new map's own.
      const look = levelRows("map", handle.id, {
        ...(preferences?.colors && {
          quickColors: preferences.colors.quick,
          newIdeaColor: preferences.colors.newIdeas,
        }),
        ...(preferences?.links && { linkStyle: preferences.links }),
      });
      if (look.length)
        await owner.preferences.change({ set: look }).catch(() => {});
      if (preferences)
        await owner
          .setPreference(`project/${handle.id}/view`, {
            left: 0,
            top: 0,
            zoom: 1,
            ...preferences.viewport,
            ...(preferences.anchor &&
              handle.importedIds?.get(preferences.anchor.id) && {
                anchor: {
                  ...preferences.anchor,
                  id: handle.importedIds.get(preferences.anchor.id),
                },
              }),
          })
          .catch(() => {});
      if (!(await activateCreated(handle, owner))) return;
      if (owner !== repository || disposed) return;
      await owner.setLatestProject(handle.id).catch(() => {});
      // A map still here is imported beside it, as a copy.
      showNotice({
        message:
          here && id && handle.id !== id
            ? `Imported “${truncate(content.name, 40)}” as a copy, beside the one you have`
            : `Imported “${truncate(content.name, 40)}”`,
      });
      track("project_imported", {
        idea_count: details().size,
        file_kb: Math.ceil(file.size / 1024),
      });
    } catch (error) {
      if (owner !== repository || disposed) return;
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStorageMessage(
          error instanceof Error
            ? error.message
            : "Could not import this backup.",
        );
        throw error;
      }
    }
  }

  // Reverts this session's own changes only; remote edits are preserved.
  function undo() {
    const { undo } = session();
    undo.finishGroup();
    undo.undo();
    focusAfterHistory();
  }

  function redo() {
    const { undo } = session();
    undo.finishGroup();
    undo.redo();
    focusAfterHistory();
  }

  // An open idea editor always has keyboard focus, however it opened (undo,
  // redo, a toolbar button), unless someone is typing in the notes panel.
  createEffect(
    on([writing, selectedId], ([open]) => {
      if (!open) return;
      queueMicrotask(() => {
        const editor = canvas.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Node text"]',
        );
        const active = document.activeElement;
        if (
          editor &&
          active !== editor &&
          !active?.matches(
            '[aria-label="Idea notes"], textarea[aria-label="Idea title"], input',
          )
        )
          editor.focus({ preventScroll: true });
      });
    }),
  );

  // A restored edit keeps its editor focused; otherwise keys go to the map.
  function focusAfterHistory() {
    if (!writing()) return canvas.focus({ preventScroll: true });
    canvas
      .querySelector<HTMLTextAreaElement>('textarea[aria-label="Node text"]')
      ?.focus({ preventScroll: true });
  }

  const canUndo = () => {
    historyRevision();
    return session().undo.canUndo();
  };
  const canRedo = () => {
    historyRevision();
    return session().undo.canRedo();
  };

  function recordEditorSelection(selection: TextSelection) {
    editorSelection = selection;
  }

  function select(id: string) {
    if (suppressClick) return;
    if (selectedId() !== id) {
      finishWriting();
      setColorScope("node");
    }
    setSelectedId(id);
  }

  function revealNode(id: string) {
    const next = new Set(collapsedIds());
    for (
      let parent = details().get(id)?.parent;
      parent;
      parent = details().get(parent)?.parent
    )
      next.delete(parent);
    if (next.size !== collapsedIds().size) setCollapsedIds(next);
  }

  function toggleCollapse(id: string, focusCanvas = true) {
    if (!details().get(id)?.descendants) return;
    cancelPointer();
    batch(() => {
      holdStill(id);
      setCollapsedIds((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    });
    if (focusCanvas) canvas.focus({ preventScroll: true });
  }

  // One editing session is one undo step.
  function finishWriting() {
    if (!writing()) return;
    setWriting(false);
    session().undo.finishGroup();
    canvas.focus({ preventScroll: true });
  }

  function write(id: string) {
    if (writing() && selectedId() === id) return;
    finishWriting();
    revealNode(id);
    if (selectedId() !== id) setColorScope("node");
    setSelectedId(id);
    session().undo.finishGroup();
    setWriting(true);
  }

  // When the menu key (or Shift+F10) was last pressed; its contextmenu event
  // carries no reliable pointer information across browsers.
  let contextKeyAt = -Infinity;
  function openContextMenu(e: MouseEvent) {
    const target = e.target instanceof Element ? e.target : undefined;
    const toolbar = target?.closest("[data-toolbar], dialog");
    const nodeElement = target?.closest<HTMLElement>("[data-node-id]");
    if (toolbar) {
      setContextMenu(undefined);
      return;
    }
    // Working on the map ends an open search, as a left press does.
    if (searchOpen()) closeSearch(true);

    e.preventDefault();
    finishWriting();
    // The keyboard menu key has no pointer; it opens the selected idea's menu
    // beside the idea instead of clearing the selection.
    const keyboard = performance.now() - contextKeyAt < 500;
    const fromKeyboard = !nodeElement && selectedId() && keyboard;
    const nodeId = fromKeyboard ? selectedId() : nodeElement?.dataset.nodeId;
    setSelectedId(nodeId);
    const anchor = fromKeyboard
      ? canvas
          .querySelector(`[data-node-id="${CSS.escape(nodeId ?? "")}"]`)
          ?.getBoundingClientRect()
      : undefined;
    const clientX = anchor ? anchor.right : e.clientX;
    const clientY = anchor ? anchor.bottom : e.clientY;

    const bounds = canvas.getBoundingClientRect();
    const rootPosition = nodeId
      ? undefined
      : {
          x:
            (clientX - bounds.left - bounds.width / 2 - left()) / zoom() +
            viewOrigin().x,
          y:
            (clientY - bounds.top - bounds.height / 2 - top()) / zoom() +
            viewOrigin().y,
        };

    const menuWidth = 208;
    const menuHeight = nodeId
      ? (details().get(nodeId)?.descendants ? 144 : 104) +
        (view().map(nodeId) ? 200 : 0)
      : 56;
    setContextMenu({
      x: Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8)),
      nodeId,
      rootPosition,
      keyboard,
    });
  }

  function add(kind: "child" | "sibling" | "root", position?: NodePosition) {
    finishWriting();
    const current = selectedId();
    if (kind === "child" && current && depthOf(current) >= MAX_DEPTH)
      return tooDeep();
    // Siblings and new roots of a focused branch would appear outside the view.
    if (
      focusId() &&
      (kind === "root" || selectedId() === focusId()) &&
      kind !== "child"
    ) {
      showNotice({
        message: "Leave focus to add ideas beside this branch",
        action: { label: "Leave focus", run: exitFocus },
      });
      return;
    }
    const id = selectedId();
    // A new idea fills space a deleted one left where it goes.
    const siblings =
      kind === "child"
        ? childrenOf(id)
        : kind === "sibling" && id
          ? childrenOf(details().get(id)?.parent)
          : undefined;
    const init = {
      text: "New idea",
      color: preferences().newIdeaColor,
      ...(position && { position }),
      ...(siblings && { fill: newIdeaSpace(siblings.length + 1) }),
    };
    const anchorId =
      kind === "sibling"
        ? (layout().connections.find(({ to }) => to.id === id)?.from.id ?? id)
        : kind === "child"
          ? id
          : undefined;
    batch(() => {
      holdStill(anchorId ?? forest()[0]?.id);
      const created = command((doc) =>
        kind === "root" || !id
          ? createRoot(doc, init)
          : kind === "child"
            ? createChild(doc, id, init)
            : createSibling(doc, id, init),
      );
      if (!created) return;
      write(created);
      track("idea_added", {
        kind: kind === "root" || !id ? "root" : kind,
        depth: depthOf(created),
        idea_count: details().size,
      });
    });
  }

  const nodeLabel = (id: string) =>
    truncate(view().text(id).trim() || "New idea", 32);
  // What a screen reader hears as the arrow keys move the selection: focus
  // stays on the canvas, so the selected idea is said here.
  // That an idea is a map idea, said after its text.
  const ideaCue = (id: string, text = view().text(id).trim() || "New idea") => {
    const map = view().map(id);
    const look = map && mapLook(map);
    return look ? mapIdeaCue(look, text) : "";
  };
  const selectionStatus = () => {
    const id = selectedId();
    if (!id || writing() || !details().has(id)) return "";
    const text = truncate(view().text(id).trim() || "New idea", 80);
    return `${text}${ideaCue(id, text)}, selected`;
  };
  const childrenOf = (parent: string | undefined) =>
    parent ? (findNode(forest(), parent)?.next ?? []) : forest();
  // Manual offsets are relative to the old surroundings, so a branch that
  // changes parent returns to automatic placement.
  const placedIds = (id: string) =>
    [...branchIds(forest(), id)].filter(
      (key) => findNode(forest(), key)?.position,
    );
  // Ideas in the branch keeping space where ideas were deleted.
  const spacedIds = (id: string) =>
    [...branchIds(forest(), id)].filter((key) => {
      const node = findNode(forest(), key);
      return node?.gap || node?.endGap;
    });

  function moveBranch(id: string, target: DropTarget) {
    if (blockedByFocus(id, "move")) return;
    const parent =
      target.kind === "inside" ? target.id : details().get(target.id)?.parent;
    // In branch focus a move may only land inside the focused branch.
    if (focusId() && !(parent && inFocus(parent))) {
      showNotice({
        message: "Leave focus to move ideas out of this branch",
        action: { label: "Leave focus", run: exitFocus },
      });
      return;
    }
    if ((parent ? depthOf(parent) : 0) + branchHeight(id) > MAX_DEPTH)
      return tooDeep();
    const siblings = childrenOf(parent).filter((node) => node.id !== id);
    const index =
      target.kind === "inside"
        ? siblings.length
        : siblings.findIndex((node) => node.id === target.id) +
          (target.kind === "after" ? 1 : 0);
    const placed = placedIds(id);
    holdStill(parent, details().get(id)?.parent, ...otherRoots(id));
    const moved = command((doc) => {
      const changed = moveNode(doc, id, parent ?? null, index);
      return clearPositions(doc, placed) || changed;
    });
    if (!moved) return;
    track("idea_moved", { to_top_level: !parent });
    setSelectedId(id);
    showNotice({
      message: parent
        ? `Moved “${nodeLabel(id)}” under “${nodeLabel(parent)}”`
        : `Moved “${nodeLabel(id)}” to the top level`,
      action: { label: "Undo", run: undo },
    });
  }

  // Whether an idea is the focused branch's root or inside it.
  function inFocus(id: string) {
    const focus = focusId();
    if (!focus) return true;
    for (let at: string | undefined = id; at; at = details().get(at)?.parent)
      if (at === focus) return true;
    return false;
  }

  // The focused branch's root anchors the view; moving it would take the
  // branch somewhere the view does not show.
  function blockedByFocus(id: string, action: "move") {
    if (id !== focusId()) return false;
    showNotice({
      message: `Leave focus to ${action} this branch`,
      action: { label: "Leave focus", run: exitFocus },
    });
    return true;
  }

  // Ctrl+Right: become the last child of the previous sibling.
  function indentSelected() {
    const id = selectedId();
    if (!id) return;
    const siblings = childrenOf(details().get(id)?.parent);
    const previous = siblings[siblings.findIndex((node) => node.id === id) - 1];
    if (previous) moveBranch(id, { kind: "inside", id: previous.id });
  }

  // Ctrl+Left: become the sibling just after the current parent.
  function outdentSelected() {
    const id = selectedId();
    const parent = id && details().get(id)?.parent;
    if (id && parent) moveBranch(id, { kind: "after", id: parent });
  }

  // Wraps the selected branch in a new parent at the same place.
  function insertParent() {
    const id = selectedId();
    if (!id) return;
    if (depthOf(id) + branchHeight(id) > MAX_DEPTH) return tooDeep();
    if (id === focusId()) {
      showNotice({
        message: "Leave focus to add a parent above this branch",
        action: { label: "Leave focus", run: exitFocus },
      });
      return;
    }
    finishWriting();
    const parent = details().get(id)?.parent;
    const index = childrenOf(parent).findIndex((node) => node.id === id);
    const color = findNode(forest(), id)?.color;
    const placed = placedIds(id);
    holdStill(parent, ...otherRoots(id));
    const created = command((doc) => {
      const wrapper = createNodeAt(doc, parent ?? null, index, {
        text: "New idea",
        color,
      });
      moveNode(doc, id, wrapper, 0);
      clearPositions(doc, placed);
      return wrapper;
    });
    if (!created) return;
    write(created);
    track("idea_added", {
      kind: "parent",
      depth: depthOf(created),
      idea_count: details().size,
    });
  }

  // Selection moves to the next sibling, else the previous one, else the
  // parent, so keyboard deletion can continue without reaching for the mouse.
  function removeSelected() {
    const id = selectedId();
    if (!id) return;
    finishWriting();
    const parent = details().get(id)?.parent;
    const siblings = parent
      ? (findNode(visibleForest(), parent)?.next ?? [])
      : visibleForest();
    const index = siblings.findIndex((node) => node.id === id);
    const nextId = siblings[index + 1]?.id ?? siblings[index - 1]?.id ?? parent;
    const text = view().text(id).trim() || "New idea";
    const removed = 1 + (details().get(id)?.descendants ?? 0);
    // The deleted space is kept, so the layout only shifts as a whole when
    // the first top-level idea goes; any idea that stays holds it still.
    holdStill(
      parent,
      siblings[index - 1]?.id,
      siblings[index + 1]?.id,
      ...otherRoots(id),
    );
    // Its space stays empty, so no other idea moves.
    const height = baseLayout().heights.get(id);
    const gap =
      height === undefined
        ? undefined
        : slotSpace(height, childrenOf(parent).length);
    if (!command((doc) => deleteSubtree(doc, id, gap))) return;
    track("idea_deleted", { removed });
    setSelectedId(nextId);
    setColorScope("node");
    showNotice({
      message:
        removed === 1
          ? `Deleted “${truncate(text, 32)}”`
          : `Deleted “${truncate(text, 32)}” and ${removed - 1} more`,
      action: { label: "Undo", run: undo },
    });
    canvas.focus({ preventScroll: true });
  }

  // Selects every idea in view: the whole map, or the focused branch.
  function selectAll() {
    if (!scopeForest().length) return;
    finishWriting();
    setSelectedId(undefined);
    setColorScope("node");
    setAllSelected(true);
    canvas.focus({ preventScroll: true });
  }

  // Deletes every selected branch as one undo step. After a run of siblings
  // the selection moves to the next sibling, else the previous one, else the
  // parent, as it does after deleting one idea.
  function removeMany() {
    const roots = selectedRoots();
    if (!multiSelected() || !roots.length) return;
    finishWriting();
    let nextId: string | undefined;
    if (!allSelected()) {
      const parent = details().get(roots[0])?.parent;
      const siblings = siblingsInView(roots[0]);
      const first = siblings.findIndex((node) => node.id === roots[0]);
      const after = siblings[first + roots.length]?.id;
      const before = siblings[first - 1]?.id;
      nextId = after ?? before ?? parent;
      holdStill(parent, before, after, ...otherRoots(...roots));
    }
    const removed = roots.reduce(
      (count, id) => count + 1 + (details().get(id)?.descendants ?? 0),
      0,
    );
    if (
      !command((doc) =>
        doc.batch(() =>
          roots.reduce(
            (changed, id) => deleteSubtree(doc, id) || changed,
            false,
          ),
        ),
      )
    )
      return;
    track("idea_deleted", { removed });
    setSelectedId(nextId);
    setColorScope("node");
    showNotice({
      message: removed === 1 ? "Deleted 1 idea" : `Deleted ${removed} ideas`,
      action: { label: "Undo", run: undo },
    });
    canvas.focus({ preventScroll: true });
  }

  // Colors every selected idea, or every selected branch, as one undo step.
  function colorSelectedNode(color: NodeColor) {
    if (!selectedRoots().length || writing()) return;
    const scope = colorScope();
    const branch = scope === "branch";
    const ids = branch ? selectedRoots() : [...selectedIds()];
    if (
      command((doc) =>
        doc.batch(() =>
          ids.reduce(
            (changed, id) => setNodeColor(doc, id, color, branch) || changed,
            false,
          ),
        ),
      )
    )
      track("idea_colored", { scope });
  }

  // Pointer zoom keeps the point under the pointer still. Button and keyboard
  // zoom keep the selected node still when it is visible, else the center.
  function changeZoom(value: number, clientX?: number, clientY?: number) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
    const bounds = canvas.getBoundingClientRect();
    let x = 0;
    let y = 0;
    if (clientX !== undefined && clientY !== undefined) {
      x = clientX - bounds.left - bounds.width / 2;
      y = clientY - bounds.top - bounds.height / 2;
    } else {
      const node = positionedNodes().get(selectedId() ?? "");
      if (node) {
        const origin = viewOrigin();
        const nodeX = left() + zoom() * (node.x + node.width / 2 - origin.x);
        const nodeY = top() + zoom() * (node.y + node.height / 2 - origin.y);
        if (
          Math.abs(nodeX) < bounds.width / 2 &&
          Math.abs(nodeY) < bounds.height / 2
        ) {
          x = nodeX;
          y = nodeY;
        }
      }
    }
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

  // True while a press on the map selects an idea; see the effect that keeps
  // the selection in view.
  let pressSelecting = false;
  function startPointer(e: PointerEvent, nodeId?: string) {
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      pointer ||
      (nodeId && writing() && selectedId() === nodeId)
    )
      return;
    // Working on the map ends an open search, keeping the result in view.
    if (searchOpen()) closeSearch(true);
    suppressClick = false;
    if (nodeId) {
      finishWriting();
      pressSelecting = true;
      select(nodeId);
      pressSelecting = false;
    } else {
      finishWriting();
      setSelectedId(undefined);
    }
    canvas.focus({ preventScroll: true });
    pointer = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: left(),
      top: top(),
      zoom: zoom(),
      nodeId,
    };
    // Node clicks need their original target for double-click recognition. Capture on drag only.
    if (!nodeId) {
      canvas.setPointerCapture(e.pointerId);
      setPanning(true);
      e.preventDefault();
    }
  }

  function movePointer(e: PointerEvent) {
    if (!pointer || e.pointerId !== pointer.id) return;
    const dx = e.clientX - pointer.x;
    const dy = e.clientY - pointer.y;
    if (pointer.nodeId) {
      if (!drag() && Math.hypot(dx, dy) < 6) return;
      canvas.setPointerCapture(e.pointerId);
      suppressClick = true;
      const id = pointer.nodeId;
      const bounds = canvas.getBoundingClientRect();
      const origin = viewOrigin();
      batch(() => {
        // A dragged branch no longer places itself automatically, so it
        // cannot anchor the rest of the map.
        if (!drag()) holdStill(details().get(id)?.parent, ...otherRoots(id));
        setDrag({
          id,
          delta: { x: dx / pointer!.zoom, y: dy / pointer!.zoom },
        });
        setDropTarget(
          dropTargetAt(
            baseLayout().nodes,
            {
              x:
                (e.clientX - bounds.left - bounds.width / 2 - left()) / zoom() +
                origin.x,
              y:
                (e.clientY - bounds.top - bounds.height / 2 - top()) / zoom() +
                origin.y,
            },
            branchIds(forest(), id),
          ),
        );
        setDragPointer({ x: e.clientX, y: e.clientY });
      });
    } else {
      setLeft(pointer.left + dx);
      setTop(pointer.top + dy);
    }
  }

  // The commit starts from the document's current positions, so remote moves
  // made during the drag survive and remotely deleted nodes are skipped.
  function stopPointer(e: PointerEvent, commit: boolean) {
    if (!pointer || e.pointerId !== pointer.id) return;
    if (commit && drag()) {
      movePointer(e);
      const { id, delta } = drag() as { id: string; delta: NodePosition };
      const target = dropTarget();
      batch(() => {
        if (target) moveBranch(id, target);
        else
          command((doc) => translateSubtree(doc, id, basePositions(), delta));
        setDrag(undefined);
        setDropTarget(undefined);
      });
    }
    cancelPointer();
  }

  onMount(() => {
    const stopAuth = auth.subscribe((state) => void accountChanged(state));
    const first = repository;
    void initializeWorkspace().catch((error) => {
      if (disposed || repository !== first) return;
      setStorageMessage(
        error instanceof Error
          ? error.message
          : "Could not open local map storage.",
      );
    });
    onCleanup(() => {
      disposed = true;
      activation++;
      void queryClient.cancelQueries({ queryKey: CLOUD_LOOKUP_KEY });
      void queryClient.cancelQueries({ queryKey: migrationKey });
      stopAuth();
      auth.destroy();
      cloud?.destroy();
      stopCatalog?.();
      stopAnonymousCatalog?.();
      void queryClient.cancelQueries({
        queryKey: catalogKey(repository.names.catalog),
      });
      queryClient.removeQueries({
        queryKey: catalogKey(repository.names.catalog),
      });
      void queryClient.cancelQueries({
        queryKey: ["anonymous-claims", deployment],
      });
      queryClient.removeQueries({ queryKey: ["anonymous-claims", deployment] });
      const source = anonymousRepo();
      void activeHandle?.close();
      void repository.close();
      if (source && source !== repository) void source.close();
      for (const recovery of parked) void recovery.repository.close();
    });

    // What leaving this page now would lose, if anything.
    const unsavedWork = () => {
      if (recoveryPending())
        return "Edits from the previous account are not saved yet.";
      if (!activeHandle && doc().version() !== draftVersion)
        return "Your newest edits are not saved yet.";
      if (
        repository.hasMemoryOnlyProjects() ||
        anonymousRepo()?.hasMemoryOnlyProjects() ||
        (!saving().local &&
          (!saving().cloud || cloudStatus()?.status !== "saved"))
      )
        return "A map with local saving off is not saved anywhere else yet.";
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (unsavedWork()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    makeEventListener(window, "beforeunload", beforeUnload);
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))
        contextKeyAt = performance.now();
      if (overlayOpen()) return;
      // The Enter that chose in the map picker, held or pressed again at
      // once, is not a new idea on the map behind it. Ctrl/Cmd+Enter makes
      // no idea, so a quick one opens the map just linked.
      if (
        e.key === "Enter" &&
        (e.repeat || !(e.ctrlKey || e.metaKey)) &&
        (pickerKeyHeld ||
          performance.now() - pickerClosedAt < 400 ||
          performance.now() - takenAt < 1500)
      ) {
        e.preventDefault();
        return;
      }
      if (
        e.isComposing ||
        writing() ||
        (e.target instanceof Element &&
          e.target.closest("textarea, input, [contenteditable=true]"))
      )
        return;
      // An open menu owns the keyboard; its own Esc handling closes it.
      if (contextMenu() || menuOpen() || inOpenMenu(e.target)) return;
      // Letters typed for a map taken from under the keys don't start
      // rewriting an idea in the one that replaced it.
      if (
        performance.now() - takenAt < 1500 &&
        e.key.length === 1 &&
        !(e.ctrlKey || e.metaKey || e.altKey)
      ) {
        e.preventDefault();
        return;
      }
      // While search is open the map ignores every key but Esc, which closes
      // it from anywhere.
      if (searchOpen()) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeSearch(false);
        }
        return;
      }
      // Escape steps back one level: a drag, then the selection, then focus.
      if (e.key === "Escape") {
        e.preventDefault();
        if (pointer) cancelPointer();
        else if (peek()) setPeek(undefined);
        else if (allSelected()) setAllSelected(false);
        else if (multiSelected()) setRunAnchor(undefined);
        else if (selectedId()) {
          setSelectedId(undefined);
          setColorScope("node");
        } else if (focusId()) exitFocus();
        canvas.focus({ preventScroll: true });
        return;
      }
      if (pointer) return;
      if (
        multiSelected() &&
        (e.key === "Delete" || e.key === "Backspace") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        removeMany();
        return;
      }
      // With an idea selected every printable key types into it, so these
      // single-key shortcuts apply only when nothing is selected.
      if (
        e.key === "/" &&
        !selectedId() &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        openSearch();
        return;
      }
      if (
        e.key === "?" &&
        !selectedId() &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        openPreferences("shortcuts");
        return;
      }
      // Letter commands use Option/Alt so plain typing always edits the idea.
      const option =
        e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat;
      if (option && matchesLetter(e, "o")) {
        e.preventDefault();
        setOutlineOpen((open) => !open);
        return;
      }
      if (option && matchesLetter(e, "n")) {
        e.preventDefault();
        toggleNotes();
        return;
      }
      if (option && matchesLetter(e, "p") && selectedMap()) {
        e.preventDefault();
        togglePeek();
        return;
      }
      if (option && matchesLetter(e, "l") && selectedId()) {
        e.preventDefault();
        startLinking();
        return;
      }
      // Mod+Enter opens the map a map idea stands for.
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key === "Enter" &&
        // A first map still being made for this idea counts: opening waits.
        (selectedMap() ||
          (createMapMutation.isPending &&
            createMapMutation.variables?.idea === selectedId()))
      ) {
        e.preventDefault();
        void openLinkedMap();
        return;
      }
      // Physical keys keep view shortcuts working on every keyboard layout.
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && ["Equal", "NumpadAdd"].includes(e.code)) {
        e.preventDefault();
        changeZoom(zoom() * 1.2);
        return;
      }
      if (mod && !e.altKey && ["Minus", "NumpadSubtract"].includes(e.code)) {
        e.preventDefault();
        changeZoom(zoom() / 1.2);
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.code === "Digit0") {
        e.preventDefault();
        changeZoom(1);
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && e.code === "Digit1") {
        e.preventDefault();
        fitMap();
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && e.code === "Digit2") {
        e.preventDefault();
        fitSelection();
        return;
      }
      if (
        !selectedId() &&
        !allSelected() &&
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !(e.target instanceof Element && e.target.closest("[data-toolbar]"))
      ) {
        e.preventDefault();
        add("root");
        return;
      }
      if (e.target instanceof Element && e.target.closest("[data-toolbar]"))
        return;
      const arrow = ARROW_DIRECTIONS.get(e.key);
      const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
      const first = visibleForest()[0]?.id;
      // Ideas are not tab stops, so with nothing selected an arrow key is the
      // keyboard's way onto the map.
      if (!selectedId() && arrow && plain && first) {
        e.preventDefault();
        setColorScope("node");
        setSelectedId(first);
        return;
      }
      if (!selectedId()) return;
      const id = selectedId() as string;
      // Option+arrows move ideas everywhere. Ctrl+arrows also work, except that
      // macOS reserves them for Mission Control.
      const move = arrow && !e.shiftKey && !e.metaKey && e.altKey !== e.ctrlKey;
      // Shift+Up/Down grows or shrinks a run of selected siblings.
      const extend =
        (arrow === "up" || arrow === "down") &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey;
      if (extend) {
        e.preventDefault();
        const siblings = runSiblings(id);
        const index = siblings.findIndex((node) => node.id === id);
        const target =
          index < 0 ? undefined : siblings[index + (arrow === "up" ? -1 : 1)];
        if (target)
          batch(() => {
            if (selectedRun().length < 2) setRunAnchor(id);
            setSelectedIdSignal(target.id);
          });
      } else if (option && matchesLetter(e, "g")) {
        e.preventDefault();
        toggleCollapse(id);
      } else if (option && matchesLetter(e, "f")) {
        e.preventDefault();
        if (focusId() === id) exitFocus();
        else focusBranch();
      } else if (move) {
        e.preventDefault();
        // Only the selected idea moves; the run would change under it.
        setRunAnchor(undefined);
        if (arrow === "right") indentSelected();
        else if (arrow === "left") outdentSelected();
        else if (!blockedByFocus(id, "move")) {
          const parent = details().get(id)?.parent;
          const siblings = childrenOf(parent);
          const index = siblings.findIndex((node) => node.id === id);
          const swapped = siblings[index + (arrow === "up" ? -1 : 1)]?.id;
          holdStill(parent, ...otherRoots(id, swapped ?? id));
          command((doc) => reorderNode(doc, id, arrow === "up" ? -1 : 1));
        }
      } else if (
        (plain && (e.key === "Delete" || e.key === "Backspace")) ||
        (e.metaKey &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.altKey &&
          e.key === "Backspace")
      ) {
        e.preventDefault();
        removeSelected();
      } else if (plain && e.key === "Tab") {
        e.preventDefault();
        add("child");
      } else if (plain && e.key === "Enter") {
        e.preventDefault();
        // A central idea has no siblings to speak of; Enter grows the map.
        add(details().get(id)?.parent ? "sibling" : "child");
      } else if (
        e.key === "Tab" &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        e.preventDefault();
        insertParent();
      } else if (arrow && plain) {
        e.preventDefault();
        // A plain arrow ends a run of siblings even where it cannot move.
        setRunAnchor(undefined);
        const target =
          navigationTarget(visibleForest(), id, arrow) ?? nearbyIdea(id, arrow);
        if (target) {
          setColorScope("node");
          setSelectedId(target);
        }
      } else if (e.key === "F2" || (plain && e.key === " ")) {
        e.preventDefault();
        write(id);
      } else if (
        // One character, including emoji outside the Basic Multilingual Plane.
        [...e.key].length === 1 &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        // Typing replaces the idea's text: writing starts before the key's
        // default action, so the character lands in the selected editor.
        write(id);
      }
    };
    const wheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("dialog")) {
        // The dialog scrolls itself, but a pinch there must not zoom the page.
        if (e.ctrlKey || e.metaKey) e.preventDefault();
        return;
      }
      if (
        e.target instanceof Element &&
        e.target.closest("[data-toolbar], textarea")
      )
        return;
      e.preventDefault();
      if (pointer) return;
      const unit =
        e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? canvas.clientHeight
            : 1;
      // Trackpad pinches arrive as ctrl+wheel. Plain scrolling pans, matching
      // two-finger trackpad movement; the preference switches mouse wheels to zoom.
      if (e.ctrlKey || e.metaKey || wheelMode() === "zoom")
        changeZoom(
          // Clamped so a mouse-wheel notch and a pinch both zoom smoothly.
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
    // Saving is automatic, so the key must first keep the browser's own "Save
    // page" dialog away. It saves only from the map: in a text field or behind
    // a dialog a save would end the edit or act out of sight.
    const saveShortcut = (event: KeyboardEvent) => {
      event.preventDefault();
      if (
        overlayOpen() ||
        event.isComposing ||
        writing() ||
        (event.target instanceof Element &&
          event.target.closest("textarea, input, [contenteditable=true]"))
      )
        return;
      save();
    };
    const historyShortcut = (
      event: KeyboardEvent | null,
      action: "undo" | "redo",
    ) => {
      if (
        !event ||
        event.isComposing ||
        contextMenu() ||
        menuOpen() ||
        inOpenMenu(event.target) ||
        pointer
      )
        return;
      const target = event.target;
      const textEditor =
        target instanceof Element &&
        target.matches(
          'textarea[aria-label="Node text"], [aria-label="Idea notes"], textarea[aria-label="Idea title"]',
        );
      if (
        target instanceof Element &&
        target.closest("input, textarea, [contenteditable=true]") &&
        !textEditor
      )
        return;
      if (writing() && !textEditor) return;
      event.preventDefault();
      if (textEditor) {
        const manager = session().undo;
        manager.finishGroup();
        if (action === "undo") manager.undo();
        else manager.redo();
        // If the restored state is not an edit, keep keys working on the map.
        queueMicrotask(() => {
          if (!writing() && document.activeElement === document.body)
            canvas.focus({ preventScroll: true });
        });
      } else if (action === "undo") undo();
      else redo();
    };
    const shortcuts = (event: KeyboardEvent) => {
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
      if (mod && !event.shiftKey && matchesLetter(event, "s")) {
        saveShortcut(event);
        return;
      }
      // A modal dialog owns the keyboard; map shortcuts would act behind it.
      if (overlayOpen()) return;
      if (mod && event.shiftKey && matchesLetter(event, "e")) {
        event.preventDefault();
        openImageExport();
        return;
      }
      // F6 moves between the canvas and the toolbars from anywhere, including
      // text fields, without tabbing through the map (Tab adds ideas there).
      if (
        event.key === "F6" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        finishWriting();
        cycleRegions(event.shiftKey ? -1 : 1);
        return;
      }
      if (!mod) return;
      if (matchesLetter(event, "f") && !event.shiftKey) {
        if (showPreferences()) return;
        event.preventDefault();
        openSearch();
        return;
      }
      if (matchesLetter(event, "z"))
        historyShortcut(event, event.shiftKey ? "redo" : "undo");
      else if (matchesLetter(event, "y") && !event.shiftKey)
        historyShortcut(event, "redo");
    };
    makeEventListener(window, "keydown", shortcuts);
    makeEventListener(window, "keydown", keydown);
    makeEventListener(
      window,
      "keydown",
      (e) => {
        if (e.key === "Enter") enterDown = true;
      },
      { capture: true },
    );
    makeEventListener(window, "keyup", (e) => {
      if (e.key === "Enter") enterDown = false;
      pickerKeyHeld = false;
    });
    // Ctrl/Cmd+A selects every idea on the map. In text fields and while an
    // idea is edited it keeps selecting text.
    const selectAllShortcut = (e: KeyboardEvent) => {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.shiftKey ||
        !matchesLetter(e, "a") ||
        e.isComposing ||
        overlayOpen() ||
        writing() ||
        searchOpen() ||
        contextMenu() ||
        menuOpen() ||
        pointer ||
        inOpenMenu(e.target) ||
        (e.target instanceof Element &&
          e.target.closest("textarea, input, [contenteditable=true], dialog"))
      )
        return;
      e.preventDefault();
      selectAll();
    };
    const keyDown = useKeyDownEvent();
    createEffect(() => {
      const e = keyDown();
      if (e) untrack(() => selectAllShortcut(e));
    });
    makeEventListener(window, "pointerup", (e) => stopPointer(e, true));
    makeEventListener(canvas, "wheel", wheel, { passive: false });
    const canvasClipboard = (e: ClipboardEvent) =>
      !writing() &&
      !overlayOpen() &&
      !searchOpen() &&
      !(
        e.target instanceof Element &&
        e.target.closest("input, textarea, [contenteditable=true], dialog")
      );
    let lastCopy: { text: string; entries: OutlineEntry[] } | undefined;
    // Copies every selected branch.
    const copyBranch = (e: ClipboardEvent) => {
      const nodes = selectedRoots().flatMap(
        (id) => findNode(forest(), id) ?? [],
      );
      const single = multiSelected() ? undefined : nodes[0];
      if (!nodes.length || !canvasClipboard(e) || !e.clipboardData) return;
      e.preventDefault();
      const label = (key: string) => view().text(key);
      const text = nodes.map((node) => branchOutline(node, label)).join("\n");
      const entries = nodes.map((node) =>
        branchEntry(node, label, (key) => view().note(key)),
      );
      e.clipboardData.setData("text/plain", text);
      // One branch is stored on its own, as earlier versions read it.
      e.clipboardData.setData(
        BRANCH_MIME,
        JSON.stringify(entries.length === 1 ? entries[0] : entries),
      );
      // Some browsers drop custom clipboard types; the same text pasted back
      // still restores notes and colors.
      lastCopy = { text, entries };
      if (e.type === "cut") {
        if (single) removeSelected();
        else removeMany();
      } else if (single)
        showNotice({
          message: `Copied “${nodeLabel(single.id)}”${single.next?.length ? " with its branch" : ""}`,
        });
      else {
        const count = outlineSize(entries);
        showNotice({
          message: count === 1 ? "Copied 1 idea" : `Copied ${count} ideas`,
        });
      }
    };
    const paste = (e: ClipboardEvent) => {
      if (!canvasClipboard(e) || !e.clipboardData) return;
      const text = e.clipboardData.getData("text/plain");
      const entries =
        parseBranchEntries(e.clipboardData.getData(BRANCH_MIME)) ??
        (lastCopy?.text === text ? lastCopy.entries : parseOutline(text));
      if (!entries.length) return;
      e.preventDefault();
      pasteOutline(entries);
    };
    makeEventListener(window, "copy", copyBranch);
    makeEventListener(window, "cut", copyBranch);
    makeEventListener(window, "paste", paste);
    // Two fingers pinch to zoom and move together to pan. A pinch replaces
    // any one-finger pan or drag already in progress.
    const touches = new Map<number, { x: number; y: number }>();
    let pinch:
      | { distance: number; x: number; y: number; zoom: number }
      | undefined;
    const pinchFrame = () => {
      const [a, b] = [...touches.values()];
      return {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      };
    };
    const touchDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      // A peek pans and pinches its own map.
      if (e.target instanceof Element && e.target.closest(".map-peek")) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) {
        cancelPointer();
        pinch = { ...pinchFrame(), zoom: zoom() };
      }
    };
    const touchMove = (e: PointerEvent) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!pinch || touches.size !== 2) return;
      const next = pinchFrame();
      batch(() => {
        setLeft(left() + next.x - pinch!.x);
        setTop(top() + next.y - pinch!.y);
        changeZoom(
          (pinch!.zoom * next.distance) / pinch!.distance,
          next.x,
          next.y,
        );
      });
      pinch = { ...pinch, x: next.x, y: next.y };
    };
    const touchUp = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = undefined;
    };
    makeEventListener(canvas, "pointerdown", touchDown, { capture: true });
    makeEventListener(window, "pointermove", touchMove);
    makeEventListener(window, "pointerup", touchUp);
    makeEventListener(window, "pointercancel", touchUp);
  });

  createEffect(() => {
    const menu = contextMenu();
    if (!menu) return;
    queueMicrotask(() => {
      const element = contextMenuElement;
      if (!element) return;
      // Keep the whole menu on screen whatever its length. A menu taller
      // than the window scrolls, and stops moving once at the top: moving it
      // again would run this again, forever.
      const bounds = element.getBoundingClientRect();
      const shiftY = Math.min(0, window.innerHeight - 8 - bounds.bottom);
      const shiftX = Math.min(0, window.innerWidth - 8 - bounds.right);
      const x = Math.max(8, menu.x + shiftX);
      const y = Math.max(menu.above ? bounds.height + 8 : 8, menu.y + shiftY);
      if (x !== menu.x || y !== menu.y)
        setContextMenu((menu) => menu && { ...menu, x, y });
      // A menu the pointer opened takes the focus itself: the arrow keys
      // start from there, and no ring marks an item nobody pointed at.
      const first = menu.keyboard
        ? element.querySelector<HTMLButtonElement>('[role="menuitem"]')
        : undefined;
      (first ?? element).focus();
    });
  });

  const toggleProjectMenu = () => {
    finishWriting();
    finishProjectName();
    setShowLoad(false);
    setShowExport(false);
    setMenuOpen((open) => !open);
  };
  // "Sign in" inside a dialog: the dialog closes and the normal sign-in
  // starts, so its progress and failures show where they always do. Phones
  // keep their account controls in the menu panel, which opens instead.
  let signIn: (() => void) | undefined;
  const signInFrom = (show: (open: boolean) => void) =>
    account().status === "authenticated" || account().status === "checking"
      ? undefined
      : () => {
          returnToShare = false;
          show(false);
          if (isPhone()) setMenuOpen(true);
          else signIn?.();
        };
  // Runs a phone panel action on the map, with the panel out of the way.
  const fromPanel = (run: () => void) => () => {
    setMenuOpen(false);
    run();
  };
  const ProjectNameInput = () => (
    <input
      type="text"
      required
      aria-label="Project name"
      class="project-name"
      style={
        isPhone()
          ? undefined
          : {
              width: `${Math.min(28, Math.max(6, (projectNameDraft() ?? view().name()).length + 1))}ch`,
            }
      }
      value={projectNameDraft() ?? view().name()}
      onInput={(e) => setProjectNameDraft(e.currentTarget.value)}
      onBlur={finishProjectName}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.currentTarget.blur();
        canvas.focus({ preventScroll: true });
      }}
    />
  );
  // Closes the list of maps and hands focus to its Open map toggle, found
  // before the list leaves the menu.
  function closeSavedProjects(list: HTMLElement) {
    const toggle = list.parentElement?.querySelector(
      '[aria-controls="saved-projects"]',
    );
    setShowLoad(false);
    if (toggle instanceof HTMLElement) toggle.focus();
  }
  const OpenMapItems = () => (
    <>
      <button
        type="button"
        role={itemRole()}
        class="menu-item"
        aria-expanded={showLoad()}
        aria-controls="saved-projects"
        {...press(() => (showLoad() ? setShowLoad(false) : void openLoad()))}
        // Right opens the list of maps and goes into it (its filter, when it
        // has one), and Left closes it, as for a submenu.
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" && !showLoad()) {
            e.preventDefault();
            const menu = e.currentTarget.parentElement;
            if (loadMutation.isPending) return;
            loadMutation
              .mutateAsync()
              .then(() =>
                requestAnimationFrame(() =>
                  menu
                    ?.querySelector<HTMLElement>(
                      '[aria-label="Filter maps"], #saved-projects button',
                    )
                    ?.focus(),
                ),
              )
              .catch(() => {});
          } else if (e.key === "ArrowLeft" && showLoad()) {
            e.preventDefault();
            setShowLoad(false);
          }
        }}
      >
        Open map
        <ChevronRightIcon
          class={`ml-auto size-4 transition-transform duration-100 ${showLoad() ? "rotate-90" : ""}`}
        />
      </button>
      <Show when={showLoad()}>
        <Show
          when={savedProjects().length > 6 || mapFilter() || filterHasKeys()}
        >
          <input
            type="search"
            aria-label="Filter maps"
            onFocus={() => setFilterHasKeys(true)}
            onBlur={() => setFilterHasKeys(false)}
            placeholder="Filter maps"
            class="search-field mx-1 mb-1 rounded-md bg-stone-100 px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
            value={mapFilter()}
            onInput={(e) => setMapFilter(e.currentTarget.value)}
            // Escape clears, then goes back up to Open map, as from a map
            // in the list; Down goes into the list.
            ref={(el) =>
              closeOnEscape(el, () => {
                if (mapFilter()) setMapFilter("");
                else closeSavedProjects(el);
              })
            }
            onKeyDown={(e) => {
              // Only the keys the menu would take stop here. The rest reach
              // the window, which keeps Mod+S from the browser and runs F6.
              if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))
                e.stopPropagation();
              if (e.key === "ArrowDown") {
                const row =
                  e.currentTarget.parentElement?.querySelector<HTMLElement>(
                    "#saved-projects button",
                  );
                if (row) {
                  e.preventDefault();
                  row.focus();
                }
              }
              // Up goes back to Open map, which keeps the list open.
              if (e.key === "ArrowUp") {
                const toggle =
                  e.currentTarget.parentElement?.querySelector<HTMLElement>(
                    '[aria-controls="saved-projects"]',
                  );
                if (toggle) {
                  e.preventDefault();
                  toggle.focus();
                }
              }
              // Enter opens the first match, but only of a typed filter: the
              // unfiltered list starts with whichever map is newest.
              const first = listedProjects()[0];
              if (e.key === "Enter" && mapFilter().trim() && first) {
                e.preventDefault();
                setMenuOpen(false);
                load(first.id);
              }
            }}
          />
        </Show>
        <ul
          id="saved-projects"
          aria-label="Saved maps"
          // Left or Escape from a map goes back up to Open map, as out of a
          // submenu; the menu stays open.
          ref={(el) => closeOnEscape(el, () => closeSavedProjects(el))}
          onFocusIn={(e) => {
            const id = (e.target as HTMLElement).dataset.mapId;
            if (!id) return;
            focusedMapRow = id;
            focusedMapIndex = [
              ...e.currentTarget.querySelectorAll("button[data-map-id]"),
            ].indexOf(e.target as Element);
          }}
          onFocusOut={(e) => {
            // Left for another control; a row redrawn under the keys loses
            // focus to nothing, and takes it back.
            if (e.relatedTarget) focusedMapRow = undefined;
          }}
          onKeyDown={(e) => {
            // Up from the first map goes back to the filter above it.
            if (e.key === "ArrowUp") {
              const filter =
                e.currentTarget.parentElement?.querySelector<HTMLElement>(
                  '[aria-label="Filter maps"]',
                );
              if (
                filter &&
                e.target ===
                  e.currentTarget.querySelector("button[data-map-id]")
              ) {
                e.preventDefault();
                e.stopPropagation();
                filter.focus();
              }
              return;
            }
            // Home and End stay within the maps.
            if (e.key === "Home" || e.key === "End") {
              const rows = e.currentTarget.querySelectorAll<HTMLElement>(
                "button[data-map-id]",
              );
              const row = e.key === "Home" ? rows[0] : rows[rows.length - 1];
              if (!row) return;
              e.preventDefault();
              e.stopPropagation();
              row.focus();
              return;
            }
            if (e.key !== "ArrowLeft") return;
            e.preventDefault();
            e.stopPropagation();
            closeSavedProjects(e.currentTarget);
          }}
          class="mx-1 mb-1 max-h-60 overflow-y-auto rounded-lg bg-stone-50 p-1 text-sm"
        >
          <For
            each={listedProjects()}
            fallback={
              <li class="px-2 py-2 text-stone-500">
                {mapFilter().trim() ? "No maps match" : "No saved maps yet"}
              </li>
            }
          >
            {(project) => (
              <li>
                <button
                  type="button"
                  role={itemRole()}
                  class="menu-item"
                  aria-label={`${project.name} · ${openMapDetail(project)} · ${project.id.slice(0, 8)}`}
                  aria-current={project.id === doc().id ? "true" : undefined}
                  data-map-id={project.id}
                  {...press(() => {
                    setMenuOpen(false);
                    load(project.id);
                  })}
                >
                  <span class="min-w-0 flex-1">
                    <span class="block truncate">{project.name}</span>
                    <span class="block text-[11px] font-normal text-stone-500">
                      {openMapDetail(project)}
                    </span>
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );

  return (
    <section
      ref={canvas}
      tabIndex={-1}
      aria-label="Mind map canvas"
      data-storage-ready={storageReady()}
      onFocusIn={(e) => setFieldFocused(isTextField(e.target))}
      onFocusOut={(e) => {
        if (isTextField(e.target)) setFieldFocused(false);
      }}
      onPointerDown={(e) => {
        if (e.target instanceof Element && e.target.closest("[data-no-pan]"))
          return;
        startPointer(e);
      }}
      onPointerMove={movePointer}
      onPointerUp={(e) => stopPointer(e, true)}
      onPointerCancel={(e) => stopPointer(e, false)}
      onLostPointerCapture={(e) => {
        // Touch gives the idea under the finger an implicit capture; moving it
        // to the canvas when a drag starts is not a cancellation.
        if (e.target === canvas) stopPointer(e, false);
      }}
      onContextMenu={openContextMenu}
      class="map-canvas overflow-clip w-screen h-screen text-stone-900 relative touch-none select-none outline-none"
      style={{ cursor: panning() || draggingId() ? "grabbing" : "grab" }}
    >
      <PreferencesDialog
        open={showPreferences()}
        onClose={closePreferences}
        section={preferencesTab()}
        onSection={setPreferencesTab}
        scope={preferenceScope()}
        onScope={setPreferenceScope}
        colors={colorPreferences(scopedPreferences())}
        onColors={setColors}
        links={scopedPreferences().linkStyle}
        onLinks={setLinks}
        own={preferenceLevels().map}
        onReset={resetMapPreferences}
        saving={savingOf(scopedPreferences())}
        onChange={(value) => {
          if (!savingMutation.isPending) savingMutation.mutate(value);
        }}
        busy={savingMutation.isPending}
        error={preferencesError()}
        cloudStatus={cloudStatus()}
        signedIn={account().status === "authenticated"}
        onExport={exportCurrentProject}
        onSignIn={signInFrom(setShowPreferences)}
        theme={theme()}
        onTheme={chooseTheme}
        wheelMode={wheelMode()}
        onWheelMode={setWheelMode}
      />
      <ExportImageDialog
        open={showImage()}
        onClose={() => setShowImage(false)}
        name={view().name()}
        scene={imageScene()}
        signature={imageSignature()}
        width={imageBounds().width}
        height={imageBounds().height}
        scope={imageScope()}
        onScope={setImageScope}
        branch={
          imageBranch()
            ? truncate(view().text(imageBranch() ?? "") || "New idea", 40)
            : undefined
        }
        onExported={(format) =>
          track("project_exported", { format, idea_count: imageIds().length })
        }
      />
      <ShareDialog
        open={showShare()}
        onClose={() => setShowShare(false)}
        projectId={doc().id}
        ownerId={signedInId()}
        cloud={saving().cloud}
        // Maps this one links that still exist; a viewer sees the unshared
        // ones as private.
        linkedMaps={view()
          .maps()
          .flatMap((id) => {
            const look = mapLook(id);
            const entry = catalog.data?.find((map) => map.id === id);
            return look.kind === "ready"
              ? [{ id, name: look.name, cloud: entry?.saving?.cloud }]
              : [];
          })}
        onOpenPreferences={() => {
          returnToShare = true;
          setShowShare(false);
          setShowPreferences(true);
        }}
        onSignIn={signInFrom(setShowShare)}
        onShared={(enabled) => track("share_link_changed", { enabled })}
      />
      {/* On desktop the two top columns hold the menus and the search results,
          which open over the bottom chrome in a small window. */}
      <div class="pointer-events-none absolute top-3 left-3 z-30 flex max-w-[calc(100%-1.5rem)] flex-col items-start gap-2 sm:z-40">
        <span role="status" class="sr-only">
          {saveDot().label}
        </span>
        <span role="status" class="sr-only" data-selection-status>
          {selectionStatus()}
        </span>
        <Show
          when={!isPhone()}
          fallback={
            <button
              type="button"
              data-no-pan
              data-toolbar
              class="map-toolbar phone-menu-button pointer-events-auto"
              data-problem={saveDot().tone === "error" ? "" : undefined}
              aria-label="Project menu"
              aria-haspopup="dialog"
              aria-expanded={menuOpen()}
              {...press(toggleProjectMenu)}
            >
              <MenuIcon />
            </button>
          }
        >
          <section
            data-no-pan
            data-toolbar
            aria-label="Project"
            class="map-toolbar pointer-events-auto flex max-w-full items-center gap-0.5 cursor-default"
          >
            <BrandMark class="mx-1 size-6 shrink-0 max-sm:hidden" />
            <ProjectNameInput />
            <button
              type="button"
              class="icon-button"
              aria-label="Project menu"
              title="Project menu"
              aria-haspopup="menu"
              aria-expanded={menuOpen()}
              {...press(toggleProjectMenu)}
            >
              <ChevronDownIcon />
            </button>
            <fieldset
              aria-label="Project actions"
              class="flex min-w-0 items-center pr-2 pl-1 text-xs text-stone-500"
            >
              <Show
                when={saveDot().tone === "error"}
                fallback={
                  <span
                    aria-hidden="true"
                    class="save-state"
                    data-tone={saveDot().tone}
                    data-label={saveDot().label}
                  />
                }
              >
                <button
                  type="button"
                  class="save-state"
                  data-tone="error"
                  data-label="Couldn’t save · click for details"
                  aria-label="Save error details"
                  aria-haspopup="dialog"
                  {...press(() => setSaveErrorOpen(true))}
                />
              </Show>
            </fieldset>
          </section>
        </Show>
        <Show when={menuOpen() && !isPhone()}>
          <div
            ref={(el) => {
              projectMenu = el;
              transientLayer(el, {
                trigger: projectMenuButton,
                close: () => setMenuOpen(false),
              });
            }}
            data-no-pan
            data-toolbar
            role="menu"
            aria-label="Project menu"
            // A long menu scrolls itself rather than run off a short window.
            class="map-toolbar menu-panel pointer-events-auto max-h-[calc(100dvh-5rem)] w-72 overflow-y-auto cursor-default outline-none"
            onKeyDown={menuArrowKeys}
          >
            <fieldset disabled={fileBusy()} class="contents">
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                {...press(() => {
                  setMenuOpen(false);
                  createNewProject();
                })}
              >
                New map
              </button>
              <OpenMapItems />
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                {...press(() => {
                  setMenuOpen(false);
                  importProjectFromFile();
                })}
              >
                Import backup
              </button>
              <div class="menu-divider" />
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                {...press(() => {
                  setMenuOpen(false);
                  save();
                })}
              >
                Save now
                <kbd class="ml-auto">{MOD_LABEL}S</kbd>
              </button>
              <div class="menu-divider" />
              {/* Read out through each item's name; the heading is for the eye. */}
              <div class="menu-heading" aria-hidden="true">
                Export
              </div>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                aria-haspopup="dialog"
                aria-label="Export image"
                {...press(() => {
                  setMenuOpen(false);
                  openImageExport();
                })}
              >
                Image
                <kbd class="ml-auto">
                  {MOD_LABEL}
                  {SHIFT_LABEL}E
                </kbd>
              </button>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                {...press(() => {
                  setMenuOpen(false);
                  exportCurrentProject();
                })}
                aria-label="Export backup"
              >
                {/* Named for what it is for: Import backup reads it back. */}
                Backup
                <span class="menu-hint">.json</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                {...press(() => {
                  setMenuOpen(false);
                  void exportMarkdown();
                })}
                aria-label="Export Markdown outline"
              >
                Markdown
                <span class="menu-hint">.md</span>
              </button>
              <div class="menu-divider" />
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                aria-haspopup="dialog"
                {...press(() => {
                  setMenuOpen(false);
                  finishWriting();
                  finishProjectName();
                  setShowShare(true);
                })}
              >
                Share link
              </button>
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                aria-haspopup="dialog"
                {...press(() => {
                  setMenuOpen(false);
                  finishWriting();
                  finishProjectName();
                  returnToShare = false;
                  setShowPreferences(true);
                })}
              >
                Preferences
              </button>
              <div class="menu-divider" />
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                aria-haspopup="dialog"
                {...press(() => {
                  setMenuOpen(false);
                  openDeleteMap();
                })}
              >
                Delete map…
              </button>
            </fieldset>
          </div>
        </Show>
        <Show when={storageMessage() || !storageReady() || memoryOnly()}>
          <div
            data-no-pan
            data-toolbar
            class="map-toolbar pointer-events-auto flex w-80 max-w-full flex-col gap-1 p-2! text-xs text-stone-600 cursor-default"
            ref={(el) => {
              const observer = new ResizeObserver(() =>
                setStorageIslandHeight(el.offsetHeight),
              );
              observer.observe(el);
              onCleanup(() => {
                observer.disconnect();
                setStorageIslandHeight(0);
              });
            }}
          >
            <Show when={memoryOnly()}>
              <p role="status" class="text-warn">
                In memory only · Export before closing this tab.
              </p>
            </Show>
            <div class="flex items-start gap-2 has-[p:empty]:hidden">
              <p
                role="status"
                data-storage-message
                class="min-w-0 flex-1 self-center"
              >
                {storageMessage()}
              </p>
              {/* While local saving is unavailable the message explains the
                  retry button below, so it stays. */}
              <Show when={storageMessage() && storageReady()}>
                <button
                  type="button"
                  class="icon-button size-8!"
                  aria-label="Dismiss"
                  title="Dismiss"
                  {...press(() => {
                    setStorageMessage("");
                    canvas.focus({ preventScroll: true });
                  })}
                >
                  <CloseIcon class="size-4" />
                </button>
              </Show>
            </div>
            <Show when={!storageReady()}>
              <div class="flex flex-wrap gap-1">
                <button
                  type="button"
                  class="map-control outlined"
                  {...press(retryLocal)}
                >
                  Retry local saving
                </button>
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <div class="pointer-events-none absolute top-3 right-3 z-30 flex flex-col items-end gap-2 sm:z-40">
        <Show when={!isPhone()}>
          <div class="flex items-start gap-2">
            <nav
              data-no-pan
              data-toolbar
              aria-label="Editing"
              class="map-toolbar pointer-events-auto flex items-center gap-0.5 cursor-default"
            >
              {/* Undo and redo appear with the first edit. They sit at the far end
                so the buttons already on screen stay where they are. */}
              <Show when={canUndo() || canRedo()}>
                <button
                  type="button"
                  class="icon-button"
                  aria-label="Undo"
                  title={`Undo (${MOD_LABEL}Z)`}
                  disabled={!canUndo()}
                  {...press(undo)}
                >
                  <UndoIcon />
                </button>
                <button
                  type="button"
                  class="icon-button"
                  aria-label="Redo"
                  title={`Redo (${MOD_LABEL}${SHIFT_LABEL}Z)`}
                  disabled={!canRedo()}
                  {...press(redo)}
                >
                  <RedoIcon />
                </button>
                <span class="toolbar-divider" />
              </Show>
              <button
                type="button"
                class="icon-button"
                aria-label="Search"
                title={`Search (${MOD_LABEL}F)`}
                aria-expanded={searchOpen()}
                {...press(() =>
                  searchOpen() ? closeSearch(false) : openSearch(),
                )}
              >
                <SearchIcon />
              </button>
              <button
                type="button"
                class="icon-button"
                aria-label="Outline"
                title={`${outlineOpen() ? "Close outline" : "Outline"} (${ALT_LABEL}O)`}
                aria-expanded={outlineOpen()}
                {...press((e) => {
                  setOutlineOpen((open) => !open);
                  backToCanvas(e);
                })}
              >
                <OutlineIcon open={outlineOpen()} />
              </button>
            </nav>
            <AccountControls
              state={account()}
              beforeNavigate={saveBeforeAuth}
              onRetry={() => void auth.check()}
              signInRef={(start) => {
                signIn = start;
              }}
            />
          </div>
        </Show>
        <Show when={searchOpen()}>
          <search
            data-no-pan
            data-toolbar
            aria-label="Search ideas"
            // The field fills the island, so the island carries its focus ring.
            class="map-toolbar pointer-events-auto flex w-88 max-w-[calc(100vw-1.5rem)] flex-col cursor-default has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-accent"
            // Beside the side panel, not over its header: previews select
            // ideas, and the outline and notes follow.
            classList={{
              "mr-[25rem] max-w-[calc(100vw-26.5rem)]! xl:mr-[29rem]":
                sideOpen() && !isPhone(),
            }}
            ref={(el) => closeOnEscape(el, () => closeSearch(false))}
          >
            <div class="flex items-center gap-2 px-2">
              <SearchIcon class="size-4 shrink-0 text-stone-400" />
              <input
                ref={searchInput}
                type="search"
                aria-label="Search ideas"
                aria-controls="search-results"
                aria-activedescendant={
                  searchResults()[searchShown()]
                    ? `search-result-${searchShown()}`
                    : undefined
                }
                placeholder={
                  focusId() ? "Search this branch" : "Search this map"
                }
                class="search-field min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-stone-500"
                value={searchQuery()}
                onInput={(e) => {
                  batch(() => {
                    setSearchQuery(e.currentTarget.value);
                    setSearchIndex(0);
                    setSearchHeld(undefined);
                  });
                }}
                onKeyDown={(e) => {
                  const count = searchResults().length;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    keepSearchResult();
                  } else if (
                    count &&
                    (e.key === "ArrowDown" || e.key === "ArrowUp")
                  ) {
                    e.preventDefault();
                    highlightSearch(
                      (searchShown() +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        count) %
                        count,
                    );
                  }
                }}
              />
              <button
                type="button"
                class="icon-button -mr-1"
                aria-label="Close search"
                title="Close search (Esc)"
                {...press(() => closeSearch(false))}
              >
                <CloseIcon class="size-4" />
              </button>
            </div>
            <Show when={searchQuery().trim()}>
              <div
                id="search-results"
                role="listbox"
                aria-label="Search results"
                class="max-h-80 overflow-y-auto border-t border-stone-100 p-1"
              >
                <For
                  each={searchResults()}
                  fallback={
                    <p class="px-2 py-3 text-center text-xs text-stone-500">
                      No ideas match “{truncate(searchQuery().trim(), 24)}”
                    </p>
                  }
                >
                  {(result, index) => (
                    <div
                      id={`search-result-${index()}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={index() === searchShown()}
                      class="search-result"
                      onPointerEnter={() => highlightSearch(index())}
                      {...press(() => {
                        highlightSearch(index());
                        keepSearchResult(index());
                      })}
                    >
                      <span class="block truncate text-sm text-stone-800">
                        <Marked
                          text={result.text || "New idea"}
                          match={result.match}
                        />
                      </span>
                      <Show when={result.map}>
                        {(map) => (
                          <span class="flex items-center gap-1 text-xs text-stone-500">
                            <LinkIcon class="size-3 shrink-0" />
                            <span class="min-w-0 truncate">
                              <Marked text={map().name} match={map().match} />
                            </span>
                          </span>
                        )}
                      </Show>
                      <Show when={result.path.length}>
                        <span class="block truncate text-xs text-stone-500">
                          {/* The nearest parents matter most; earlier ones collapse. */}
                          {[
                            ...(result.path.length > 3 ? ["…"] : []),
                            ...result.path
                              .slice(-3)
                              .map((part) => truncate(part, 20)),
                          ].join(" › ")}
                        </span>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
              <p class="border-t border-stone-100 px-3 py-1.5 text-[11px] text-stone-500">
                {/* One line: when both don't fit, the hint wraps out of view. */}
                <span class="flex h-[1lh] flex-wrap justify-between gap-x-2 overflow-hidden">
                  <span class="whitespace-nowrap">
                    {searchResults().length}
                    {searchHits().length > SEARCH_LIMIT ? "+" : ""}{" "}
                    {searchResults().length === 1 ? "match" : "matches"} in{" "}
                    {focusId() ? "this branch" : "this map"}
                  </span>
                  <span class="keyboard-hint whitespace-nowrap">
                    ↑↓ preview · Enter go · Esc back
                  </span>
                </span>
              </p>
            </Show>
          </search>
        </Show>
      </div>
      {/* The side panel: a drawer over the map's right edge, under the
            toolbar that opens it. On phones it covers the map. */}
      <Show when={sidePanel.mounted()}>
        <div
          ref={sidePanel.ref}
          data-closing={sidePanel.closing() ? "" : undefined}
          inert={sidePanel.closing()}
          class="side-drawer pointer-events-none absolute top-[4.5rem] right-3 bottom-[4.5rem] z-20 flex w-96 max-w-[calc(100%-1.5rem)] flex-col xl:w-[28rem] max-sm:inset-3 max-sm:z-40 max-sm:w-auto max-sm:max-w-none"
        >
          <SidePanel
            tab={shownTab()}
            onTab={(tab) => {
              finishWriting();
              setSideTab(tab);
            }}
            onClose={() => {
              setSideTab(undefined);
              canvas.focus({ preventScroll: true });
            }}
            closeTitle={(tab) =>
              tab === "outline"
                ? `Close outline (${ALT_LABEL}O)`
                : // Esc, not the Alt shortcut: the notes field keeps that
                  // key for typing.
                  "Close notes (Esc)"
            }
            outline={
              <Outline
                roots={scopeForest()}
                text={(id) => view().text(id)}
                cue={(id) => ideaCue(id)}
                selectedId={selectedId()}
                collapsed={collapsedIds()}
                onSelect={(id, via) => {
                  finishWriting();
                  setColorScope("node");
                  setSelectedId(id);
                  // On narrow screens the outline covers the map, so picking an idea
                  // by tap returns to the map; arrow keys keep browsing the outline.
                  if (via === "pointer" && canvasSize().width < 640)
                    setOutlineOpen(false);
                }}
                onToggle={(id) => toggleCollapse(id, false)}
                onEdit={write}
                hasNote={(id) => !!view().note(id).trim()}
                onHover={setHintedId}
                onOpenNotes={(id) => {
                  finishWriting();
                  setColorScope("node");
                  setSelectedId(id);
                  // Opens the Notes tab ready to write in.
                  toggleNotes(true);
                }}
              />
            }
            notes={
              <NotesPanel
                doc={session().doc}
                id={selectedId()}
                onFocusChange={() => session().undo.finishGroup()}
                onShowOnMap={() => {
                  const id = selectedId();
                  if (id) showOnMap(id);
                }}
              />
            }
          />
        </div>
      </Show>
      {/* Like a drawing app's properties panel: the selected idea's style sits
          at the left, under the storage island when that shows and under the
          top bars when they need its room. */}
      <Show when={styleShown()}>
        <div
          class="pointer-events-none absolute z-20 flex w-56"
          style={{
            left: `${STYLE_PANEL_LEFT}px`,
            top: `${styleTop()}px`,
            "--style-top": `${styleTop()}px`,
          }}
        >
          {stylePanel({
            class: "w-full",
            palette: paletteBeside() ? undefined : "inline",
          })}
        </div>
      </Show>
      <AnalyticsConsent />
      {/* One column, so these stack instead of covering each other. */}
      <div
        class="pointer-events-none absolute top-16 z-20 flex flex-col items-center gap-2"
        style={stripStyle(topStrip())}
        ref={(el) => {
          const observer = new ResizeObserver(() =>
            setTopBarsHeight(el.offsetHeight),
          );
          observer.observe(el);
          onCleanup(() => observer.disconnect());
        }}
      >
        <Show when={focusId()}>
          <nav
            data-no-pan
            data-toolbar
            aria-label="Branch focus"
            // Clipped, so nothing can spill over the panels beside it. The
            // minimum keeps the way out in reach.
            class="map-toolbar pointer-events-auto flex max-w-full min-w-36 items-center gap-0.5 overflow-hidden text-sm cursor-default"
          >
            <button
              type="button"
              class="map-control flex h-9 shrink-0 items-center gap-1.5"
              title="Show the whole map (Esc with nothing selected)"
              {...press(exitFocus)}
            >
              <ArrowLeftIcon class="size-4" />
              <span classList={{ "sr-only": crumbRoom() < 240 }}>
                Whole map
              </span>
            </button>
            <For each={crumbs()}>
              {(id, index) => (
                <>
                  <ChevronRightIcon class="size-3.5 shrink-0 text-stone-400" />
                  <Show
                    when={index() < crumbs().length - 1}
                    fallback={
                      <span
                        aria-current="location"
                        class="max-w-48 truncate px-2 font-medium text-stone-800"
                      >
                        {nodeLabel(id)}
                      </span>
                    }
                  >
                    {/* The steps above give way first, so where you are stays
                        readable. */}
                    <button
                      type="button"
                      class="map-control h-9 max-w-36 shrink-3 truncate"
                      {...press(() => focusBranch(id))}
                    >
                      {nodeLabel(id)}
                    </button>
                  </Show>
                </>
              )}
            </For>
          </nav>
        </Show>
        {/* Branch focus has its own way back; leaving it shows this one. */}
        <Show when={!focusId() && mapTrail().at(-1)}>
          {(step) => (
            <nav
              data-no-pan
              data-toolbar
              aria-label="Map trail"
              class="map-toolbar pointer-events-auto flex max-w-full items-center gap-0.5 text-sm cursor-default"
            >
              <button
                type="button"
                class="map-control flex h-9 min-w-0 items-center gap-1.5 max-sm:h-10"
                // Beside a long current name, it keeps its own (up to about
                // half the screen) rather than shrinking to its arrow. Half
                // of the trail itself, which is only as wide as its names,
                // would cut a name longer than the current one.
                classList={{ "shrink-0 max-w-[55vw]": isPhone() }}
                title={`Back to “${trailName(step())}”, where this map was opened from`}
                disabled={openMutation.isPending}
                {...press(trailBack)}
              >
                <ArrowLeftIcon class="size-4 shrink-0" />
                <span class="max-w-56 truncate">{trailName(step())}</span>
              </button>
              {/* A phone's toolbar has no map name: the trail says where
                  you are as well as where you came from. */}
              <Show when={isPhone()}>
                <span aria-hidden="true" class="text-stone-400">
                  /
                </span>
                <span
                  aria-current="page"
                  class="min-w-0 truncate px-1.5 font-semibold"
                  title={view().name()}
                >
                  {view().name()}
                </span>
              </Show>
            </nav>
          )}
        </Show>
        <Show when={returnView()}>
          <nav
            data-no-pan
            data-toolbar
            aria-label="Return from search"
            class="map-toolbar pointer-events-auto flex max-w-full min-w-36 items-center gap-0.5 text-sm cursor-default"
          >
            <button
              type="button"
              class="map-control flex h-9 min-w-0 items-center gap-1.5 max-sm:h-10"
              title="Restore the view and folds from before the search"
              {...press(() => {
                const back = returnView();
                setReturnView(undefined);
                if (back) restoreView(back);
                canvas.focus({ preventScroll: true });
              })}
            >
              <ArrowLeftIcon class="size-4 shrink-0" />
              <span class="truncate">Back to where you were</span>
            </button>
            <button
              type="button"
              class="icon-button"
              aria-label="Stay here"
              title="Stay here"
              {...press(() => setReturnView(undefined))}
            >
              <CloseIcon class="size-4" />
            </button>
          </nav>
        </Show>
      </div>
      {/* The notice keeps its place above the selection toolbar's slot, so the
          toolbar reappearing (when an edit ends on press) never moves it from
          under the pointer. */}
      <div
        class="pointer-events-none absolute bottom-[4.25rem] z-30 flex justify-center"
        style={stripStyle(noticeStrip())}
      >
        <Show when={notice()}>
          {(current) => (
            // Only its button takes the pointer: a press on the words goes
            // through to the map, so a notice over an idea never blocks it.
            <div
              role="status"
              data-toolbar
              class="notice pointer-events-none flex min-w-0 items-center gap-3 cursor-default"
            >
              {/* Up to four lines on a narrow screen rather than one cut
                  short: the end of a notice often says what to do. */}
              <span class="min-w-0 line-clamp-4">{current().message}</span>
              <Show when={current().action}>
                {(action) => (
                  <button
                    type="button"
                    data-no-pan
                    class="notice-action pointer-events-auto"
                    {...press(() => {
                      setNotice(undefined);
                      const undoing = action().run === undo;
                      action().run();
                      if (undoing)
                        showNotice({
                          message: "Undone",
                          action: { label: "Redo", run: redo },
                        });
                    })}
                  >
                    {action().label}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Show>
      </div>
      {/* Level with the notice and after it, so the color popover, which opens
          into the notice's slot, paints over it. */}
      <div
        class="pointer-events-none absolute bottom-3 z-30 flex flex-col items-center gap-2"
        style={stripStyle(bottomStrip())}
      >
        {/* After Ctrl/Cmd+A no one idea is selected; phones keep only Color. */}
        <Show
          when={
            (selectedId() || (isPhone() && allSelected())) &&
            !writing() &&
            !drag()
          }
        >
          <section
            data-no-pan
            data-toolbar
            aria-label="Selected idea"
            class="map-toolbar glass-host pointer-events-auto relative flex items-center gap-0.5 cursor-default"
          >
            <Show when={isPhone() && colorOpen()}>
              {stylePanel({
                class:
                  "absolute bottom-full left-1/2 mb-2 w-80 max-w-[calc(100vw-1.5rem)] -translate-x-1/2",
                palette: "inline",
                ref: (el) =>
                  transientLayer(el, {
                    trigger: () =>
                      document.querySelector<HTMLButtonElement>(
                        'button[aria-label="Color"]',
                      ),
                    close: () => setColorOpen(false),
                  }),
              })}
            </Show>
            <Show when={selectedId()}>
              <button
                type="button"
                class="tool-button"
                title="Add a child idea (Tab)"
                {...press(() => add("child"))}
              >
                <ChildIcon />
                <span class="max-sm:sr-only">Child</span>
              </button>
              <button
                type="button"
                class="tool-button"
                // Enter on a central idea adds a child instead.
                title={`Add a sibling idea${details().get(selectedId() ?? "")?.parent ? " (Enter)" : ""}`}
                disabled={selectedId() === focusId()}
                {...press(() => add("sibling"))}
              >
                <SiblingIcon />
                <span class="max-sm:sr-only">Sibling</span>
              </button>
              <span class="toolbar-divider" />
            </Show>
            <button
              type="button"
              class="icon-button phone-only"
              aria-label="Color"
              title="Color"
              aria-expanded={colorOpen()}
              {...press((e) => {
                setColorOpen((open) => !open);
                if (!colorOpen()) backToCanvas(e);
              })}
            >
              <span
                aria-hidden="true"
                class={`color-dot ${selectedLook().class}`}
                style={selectedLook().style}
              />
            </button>
            <Show when={selectedMap()}>
              {(map) => (
                <>
                  <button
                    type="button"
                    class="tool-button"
                    title={`${mapLook(map()).kind === "ready" ? `Open “${mapName(map())}”` : "Open map"} (${MOD_LABEL}Enter)`}
                    disabled={!canVisit(map())}
                    {...press(() => void openLinkedMap())}
                  >
                    <OpenMapIcon />
                    <span class="max-sm:sr-only">Open map</span>
                  </button>
                  <button
                    type="button"
                    class="tool-button"
                    title="Peek inside, view only"
                    aria-pressed={peek()?.idea === selectedId()}
                    disabled={!canVisit(map())}
                    {...press(() => togglePeek())}
                  >
                    <EyeIcon />
                    <span class="max-sm:sr-only">Peek</span>
                  </button>
                  <span class="toolbar-divider" />
                </>
              )}
            </Show>
            <Show when={selectedId()}>
              <button
                type="button"
                class="icon-button relative"
                aria-label="Notes"
                title={`Notes (${ALT_LABEL}N)`}
                aria-expanded={notesOpen()}
                {...press(() => toggleNotes())}
              >
                <NoteIcon />
                <Show
                  when={view()
                    .note(selectedId() ?? "")
                    .trim()}
                >
                  <span
                    aria-hidden="true"
                    class="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-accent"
                  />
                </Show>
              </button>
              <Show when={details().get(selectedId() ?? "")?.descendants}>
                <button
                  type="button"
                  class="icon-button"
                  aria-label={
                    collapsedIds().has(selectedId() ?? "")
                      ? "Expand children"
                      : "Collapse children"
                  }
                  title={`${collapsedIds().has(selectedId() ?? "") ? "Expand" : "Collapse"} children (${ALT_LABEL}G)`}
                  {...press(() => toggleCollapse(selectedId() as string))}
                >
                  <Show
                    when={collapsedIds().has(selectedId() ?? "")}
                    fallback={<FoldIcon />}
                  >
                    <UnfoldIcon />
                  </Show>
                </button>
                <button
                  type="button"
                  class="icon-button narrow-hide"
                  aria-label={
                    focusId() === selectedId()
                      ? "Leave focus"
                      : "Focus on this branch"
                  }
                  title={`${focusId() === selectedId() ? "Leave focus" : "Focus on this branch"} (${ALT_LABEL}F)`}
                  aria-pressed={focusId() === selectedId()}
                  {...press(() =>
                    focusId() === selectedId() ? exitFocus() : focusBranch(),
                  )}
                >
                  <FocusIcon />
                </button>
              </Show>
              <button
                type="button"
                class="icon-button"
                aria-label="More actions"
                title="More actions"
                aria-haspopup="menu"
                aria-expanded={!!contextMenu()?.above}
                {...press((e) => {
                  if (contextMenu()?.above) {
                    setContextMenu(undefined);
                    backToCanvas(e);
                    return;
                  }
                  const bounds = e.currentTarget.getBoundingClientRect();
                  const id = selectedId();
                  setContextMenu({
                    x: Math.max(
                      8,
                      Math.min(bounds.left, window.innerWidth - 232),
                    ),
                    y: bounds.top - 8,
                    nodeId: id,
                    above: true,
                    // A click no pointer made comes from Enter or Space.
                    keyboard: e.detail === 0,
                  });
                })}
              >
                <MoreIcon />
              </button>
            </Show>
          </section>
        </Show>
      </div>
      {/* Where ideas off screen are measured: outside the map layer, so its
          zoom doesn't scale them, and never seen or reached. */}
      <div ref={measureHost} class="map-measure" aria-hidden="true" inert />
      <div
        class="map-layer absolute w-full h-full origin-top-left"
        classList={{ "map-layer-easing": easingView() }}
        data-dropping={dropTarget() ? "" : undefined}
        style={{
          left: "50%",
          top: "50%",
          transform: `translate(${left()}px, ${top()}px) scale(${zoom()}) translate(${-(layout().nodes[0]?.width ?? 0) / 2}px, ${-NODE_MIN_HEIGHT / 2}px)`,
        }}
      >
        <MapLinks
          ids={shownLinkIds()}
          connection={(id) => connections().get(id)}
          style={preferences().linkStyle}
          color={(connection) =>
            shownColor(connection.to.id, connection.to.color)
          }
        />
        <For each={shownIds()}>
          {(id) => {
            const node = () => positionedNodes().get(id)!;
            mountedIdeas.add(id);
            onCleanup(() => mountedIdeas.delete(id));
            return (
              <Node
                doc={session().doc}
                id={id}
                text={view().text(id)}
                color={shownColor(id, node().color)}
                x={node().x}
                y={node().y}
                selected={selectedIds().has(id)}
                hinted={hintedId() === id}
                writing={selectedId() === id && writing()}
                dragging={draggingId() === id}
                root={!details().get(id)?.parent || focusId() === id}
                note={!!view().note(id).trim()}
                descendants={details().get(id)?.descendants ?? 0}
                collapsed={collapsedIds().has(id)}
                map={(() => {
                  const map = view().map(id);
                  return map ? mapLook(map) : undefined;
                })()}
                onToggleCollapse={() => {
                  select(id);
                  toggleCollapse(id);
                }}
                onSize={(size) => measureNode(id, size)}
                onSelect={() => select(id)}
                onWrite={() => write(id)}
                onFinish={() => {
                  if (selectedId() === id) finishWriting();
                }}
                onTab={(shift) => (shift ? insertParent() : add("child"))}
                onSelectionChange={recordEditorSelection}
                onPointerDown={(e) => startPointer(e, id)}
              />
            );
          }}
        </For>
        <Show when={dropTarget()}>
          {(target) => (
            <Show when={positionedNodes().get(target().id)}>
              {(rect) => (
                <div
                  aria-hidden="true"
                  class="drop-indicator"
                  data-kind={target().kind}
                  style={{
                    transform: `translate(${rect().x}px, ${
                      target().kind === "before"
                        ? rect().y - 8
                        : target().kind === "after"
                          ? rect().y + rect().height + 5
                          : rect().y
                    }px)`,
                    width: `${rect().width}px`,
                    height:
                      target().kind === "inside"
                        ? `${rect().height}px`
                        : undefined,
                  }}
                />
              )}
            </Show>
          )}
        </Show>
      </div>
      <Show when={showImage()}>
        <div
          class="map-image-stage"
          data-theme="light"
          aria-hidden="true"
          inert
        >
          <div
            ref={(el) => {
              setImageScene(el);
              onCleanup(() => setImageScene(undefined));
            }}
            class="relative overflow-hidden"
            style={{
              width: `${imageBounds().width}px`,
              height: `${imageBounds().height}px`,
            }}
          >
            <MapLinks
              ids={imageIds()}
              connection={(id) =>
                id === imageHead() ? undefined : connections().get(id)
              }
              style={preferences().linkStyle}
              color={(connection) =>
                shownColor(connection.to.id, connection.to.color)
              }
              viewBox={imageBounds()}
            />
            <div
              class="absolute top-0 left-0"
              style={{
                transform: `translate(${-imageBounds().x}px, ${-imageBounds().y}px)`,
              }}
            >
              <For each={imageIds()}>
                {(id) => {
                  const node = () => positionedNodes().get(id)!;
                  return (
                    <Node
                      doc={session().doc}
                      readOnly
                      id={id}
                      text={view().text(id)}
                      color={shownColor(id, node().color)}
                      x={node().x}
                      y={node().y}
                      selected={false}
                      writing={false}
                      dragging={false}
                      root={drawnAsRoot(id)}
                      note={!!view().note(id).trim()}
                      descendants={details().get(id)?.descendants ?? 0}
                      collapsed={collapsedIds().has(id)}
                      map={(() => {
                        const map = view().map(id);
                        return map ? mapLook(map) : undefined;
                      })()}
                      onToggleCollapse={() => {}}
                      onSize={() => {}}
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
          </div>
        </div>
      </Show>
      <Show when={drag() && dragPointer()}>
        <div
          aria-hidden="true"
          class="drag-label"
          style={{
            left: `${(dragPointer()?.x ?? 0) + 14}px`,
            top: `${(dragPointer()?.y ?? 0) - 40}px`,
          }}
        >
          {dragLabel()}
        </div>
      </Show>
      <Show when={!forest().length}>
        <div
          data-no-pan
          data-toolbar
          class="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 text-center cursor-default"
        >
          <p class="font-display text-2xl font-semibold text-stone-900">
            Your canvas is empty
          </p>
          <p class="max-w-64 text-sm text-stone-500">
            Start with the central idea. Press <kbd>Enter</kbd> anytime to add
            one.
          </p>
          <button
            type="button"
            class="primary-button"
            {...press(() => add("root"))}
          >
            Create an idea
          </button>
        </div>
      </Show>
      <LinkMapPicker
        open={!!linking()}
        initialQuery={pickerQuery()}
        initialMode={pickerMode()}
        maps={pickerMaps()}
        current={view().map(linking() ?? "")}
        openName={view().name()}
        onLink={(map, name) => {
          const idea = finishLinking();
          if (idea) linkMap(idea, map, name);
        }}
        onCopy={(map) => {
          const idea = finishLinking();
          if (idea) void copyMapInto(idea, map);
        }}
        onCreate={(name) => {
          const idea = finishLinking();
          // Another idea's new map may still be on its way; this one is
          // made too. The same idea's is not made twice.
          if (!idea || !details().has(idea)) return;
          const making = queryClient
            .getMutationCache()
            .findAll({ mutationKey: CREATE_LINKED_KEY, status: "pending" })
            .some(
              (mutation) =>
                (mutation.state.variables as { idea?: string } | undefined)
                  ?.idea === idea,
            );
          if (making)
            showNotice({
              message: `A new map for “${truncate(nodeLabel(idea), 30)}” is still being made`,
            });
          else createMapMutation.mutate({ idea, name });
        }}
        onClose={finishLinking}
      />
      <Show when={peek()}>
        {(current) => (
          <MapPeek
            name={mapName(current().map)}
            view={peekQuery.data?.view}
            unavailable={
              peekQuery.isError ||
              (!peekQuery.isPlaceholderData && peekQuery.data === null)
            }
            anchor={peekAnchor() ?? { left: 0, top: 0, right: 0, bottom: 0 }}
            linkStyle={preferences().linkStyle}
            trigger={() =>
              document.querySelector<HTMLElement>(
                'button[aria-pressed][title="Peek inside, view only"]',
              )
            }
            mapLook={(map) =>
              peekQuery.data?.looks.get(map) ?? { kind: "loading" }
            }
            returnFocus={() => canvas}
            onOpen={() => void openLinkedMap(current().idea)}
            onClose={() => {
              setPeek(undefined);
              canvas.focus({ preventScroll: true });
            }}
          />
        )}
      </Show>
      <Show when={contextMenu()}>
        {(menu) => (
          <div
            ref={(el) => {
              contextMenuElement = el;
              const moreActions = () =>
                document.querySelector<HTMLButtonElement>(
                  'button[aria-label="More actions"]',
                );
              transientLayer(el, {
                trigger: moreActions,
                close: () => setContextMenu(undefined),
                // A right-click menu has no trigger; it came from the map.
                returnFocus: () =>
                  (contextMenu()?.above && moreActions()) || canvas,
              });
            }}
            data-no-pan
            data-toolbar
            data-context-menu
            role="menu"
            aria-label={menu().nodeId ? "Idea actions" : "Canvas actions"}
            class="map-toolbar menu-panel fixed z-50 max-h-[calc(100dvh-1rem)] w-60 overflow-y-auto text-sm cursor-default outline-none"
            style={{
              left: `${menu().x}px`,
              top: `${menu().y}px`,
              transform: menu().above ? "translateY(-100%)" : undefined,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={menuArrowKeys}
          >
            <Show
              when={menu().nodeId}
              fallback={
                <button
                  type="button"
                  role="menuitem"
                  class="menu-item"
                  {...press(() => {
                    const position = menu().rootPosition;
                    setContextMenu(undefined);
                    add("root", position);
                  })}
                >
                  New central idea
                </button>
              }
            >
              {(nodeId) => {
                const run = (action: () => void) => () => {
                  setContextMenu(undefined);
                  setSelectedId(nodeId());
                  action();
                };
                const siblings = () =>
                  childrenOf(details().get(nodeId())?.parent);
                const linked = () => view().map(nodeId());
                return (
                  <>
                    <Show when={linked()}>
                      {(map) => (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            class="menu-item"
                            disabled={!canVisit(map())}
                            {...press(run(() => void openLinkedMap(nodeId())))}
                          >
                            <span class="min-w-0 truncate">
                              {mapLook(map()).kind === "ready"
                                ? `Open “${mapName(map())}”`
                                : "Open map"}
                            </span>
                            <kbd class="ml-auto">{MOD_LABEL}Enter</kbd>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            class="menu-item"
                            disabled={!canVisit(map())}
                            {...press(run(() => togglePeek(nodeId())))}
                          >
                            Peek inside
                            <kbd class="ml-auto">{ALT_LABEL}P</kbd>
                          </button>
                          <div class="menu-divider" />
                          <button
                            type="button"
                            role="menuitem"
                            class="menu-item"
                            {...press(run(() => startLinking(nodeId())))}
                          >
                            Link another map…
                            <kbd class="ml-auto">{ALT_LABEL}L</kbd>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            class="menu-item"
                            title="Its ideas become children here"
                            disabled={mapLook(map()).kind !== "ready"}
                            {...press(
                              run(
                                () =>
                                  void copyMapInto(nodeId(), map(), {
                                    turn: true,
                                  }),
                              ),
                            )}
                          >
                            Turn into a copy
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            class="menu-item"
                            title="Keeps the text, note and color"
                            {...press(run(() => unlinkMap(nodeId())))}
                          >
                            Unlink
                          </button>
                          <div class="menu-divider" />
                        </>
                      )}
                    </Show>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      {...press(run(() => add("child")))}
                    >
                      Add child idea
                      <kbd class="ml-auto">Tab</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={nodeId() === focusId()}
                      {...press(run(() => add("sibling")))}
                    >
                      Add sibling idea
                      {/* Enter on a central idea adds a child instead. */}
                      <Show when={details().get(nodeId())?.parent}>
                        <kbd class="ml-auto">Enter</kbd>
                      </Show>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={nodeId() === focusId()}
                      {...press(run(insertParent))}
                    >
                      Insert parent
                      <kbd class="ml-auto">{SHIFT_LABEL}Tab</kbd>
                    </button>
                    <div class="menu-divider" />
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={siblings()[0]?.id === nodeId()}
                      {...press(run(indentSelected))}
                    >
                      Move under idea above
                      <kbd class="ml-auto">{ALT_LABEL}→</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={
                        !details().get(nodeId())?.parent ||
                        nodeId() === focusId()
                      }
                      {...press(run(outdentSelected))}
                    >
                      Move out to parent level
                      <kbd class="ml-auto">{ALT_LABEL}←</kbd>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      {...press(run(() => toggleNotes(true)))}
                    >
                      {view().note(nodeId()).trim()
                        ? "Open notes"
                        : "Add notes"}
                      <kbd class="ml-auto">{ALT_LABEL}N</kbd>
                    </button>
                    <Show when={!linked() && !multiSelected()}>
                      <button
                        type="button"
                        role="menuitem"
                        class="menu-item"
                        {...press(run(() => startLinking(nodeId())))}
                      >
                        Link to a map…
                        <kbd class="ml-auto">{ALT_LABEL}L</kbd>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="menu-item"
                        {...press(run(() => startLinking(nodeId(), "copy")))}
                      >
                        Copy ideas from a map…
                      </button>
                    </Show>
                    <Show
                      when={
                        placedIds(nodeId()).length || spacedIds(nodeId()).length
                      }
                    >
                      <button
                        type="button"
                        role="menuitem"
                        class="menu-item"
                        {...press(run(() => resetPlacement(nodeId())))}
                      >
                        Reset placement
                      </button>
                    </Show>
                    <Show when={details().get(nodeId())?.descendants}>
                      <div class="menu-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        class="menu-item"
                        {...press(() => {
                          setContextMenu(undefined);
                          toggleCollapse(nodeId());
                        })}
                      >
                        {collapsedIds().has(nodeId())
                          ? "Expand children"
                          : "Collapse children"}
                        <kbd class="ml-auto">{ALT_LABEL}G</kbd>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="menu-item"
                        {...press(
                          run(() =>
                            focusId() === nodeId()
                              ? exitFocus()
                              : focusBranch(),
                          ),
                        )}
                      >
                        {focusId() === nodeId()
                          ? "Leave focus"
                          : "Focus on this branch"}
                        <kbd class="ml-auto">{ALT_LABEL}F</kbd>
                      </button>
                    </Show>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      {...press(run(() => fitSelection(nodeId())))}
                    >
                      Fit selection
                      <kbd class="ml-auto">{ALT_LABEL}2</kbd>
                    </button>
                    <div class="menu-divider" />
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item text-bad!"
                      {...press(() => {
                        // From the toolbar's More actions a run of siblings
                        // is still selected; Delete takes all of it.
                        if (multiSelected() && nodeId() === selectedId()) {
                          setContextMenu(undefined);
                          removeMany();
                        } else run(removeSelected)();
                      })}
                    >
                      {multiSelected() && nodeId() === selectedId()
                        ? `Delete ${selectedRoots().length} ideas`
                        : "Delete"}
                      <kbd class="ml-auto">{DELETE_LABEL}</kbd>
                    </button>
                  </>
                );
              }}
            </Show>
          </div>
        )}
      </Show>
      <Show when={!isPhone()}>
        <section
          data-no-pan
          data-toolbar
          aria-label="View and help"
          class="map-toolbar pointer-events-auto absolute right-3 bottom-3 z-20 flex items-center gap-0.5 text-sm cursor-default"
        >
          <fieldset aria-label="Canvas zoom" class="flex items-center gap-0.5">
            <button
              type="button"
              class="icon-button"
              aria-label="Zoom out"
              title={`Zoom out (${MOD_LABEL}−)`}
              disabled={zoom() <= ZOOM_MIN}
              {...press((e) => {
                changeZoom(zoom() / 1.2);
                backToCanvas(e);
              })}
            >
              <MinusIcon />
            </button>
            <button
              type="button"
              class="map-control h-9 min-w-14 px-1! tabular-nums max-sm:hidden"
              aria-label="Zoom to 100%"
              title={`Zoom to 100% (${MOD_LABEL}0)`}
              {...press((e) => {
                changeZoom(1);
                backToCanvas(e);
              })}
            >
              {Math.round(zoom() * 100)}%
            </button>
            <button
              type="button"
              class="icon-button"
              aria-label="Zoom in"
              title={`Zoom in (${MOD_LABEL}+)`}
              disabled={zoom() >= ZOOM_MAX}
              {...press((e) => {
                changeZoom(zoom() * 1.2);
                backToCanvas(e);
              })}
            >
              <PlusIcon />
            </button>
            <span class="toolbar-divider" />
            <button
              type="button"
              class="icon-button"
              aria-label="Fit map"
              title={`Fit map (${ALT_LABEL}1)`}
              disabled={!forest().length}
              {...press((e) => {
                fitMap();
                backToCanvas(e);
              })}
            >
              <FitMapIcon />
            </button>
          </fieldset>
        </section>
      </Show>
      <Show when={isPhone()}>
        <Dialog
          variant="panel"
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          title="Project menu"
          closeLabel="Close project menu"
          heading={<ProjectNameInput />}
        >
          <Show
            when={saveDot().tone === "error"}
            fallback={
              <p class="panel-status">
                <span
                  aria-hidden="true"
                  class="save-state"
                  data-tone={saveDot().tone}
                />
                {saveDot().label}
              </p>
            }
          >
            <button
              type="button"
              class="panel-status"
              aria-haspopup="dialog"
              {...press(fromPanel(() => setSaveErrorOpen(true)))}
            >
              <span aria-hidden="true" class="save-state" data-tone="error" />
              {saveDot().label}
              <ChevronRightIcon class="ml-auto size-4" />
            </button>
          </Show>
          <Show when={canUndo() || canRedo()}>
            <div class="grid grid-cols-2 gap-2 py-2">
              <button
                type="button"
                class="panel-pair"
                disabled={!canUndo()}
                {...press(fromPanel(undo))}
              >
                <UndoIcon />
                Undo
              </button>
              <button
                type="button"
                class="panel-pair"
                disabled={!canRedo()}
                {...press(fromPanel(redo))}
              >
                <RedoIcon />
                Redo
              </button>
            </div>
          </Show>
          <button
            type="button"
            class="menu-item"
            {...press(fromPanel(openSearch))}
          >
            <SearchIcon />
            Search
          </button>
          <button
            type="button"
            class="menu-item"
            {...press(fromPanel(() => setOutlineOpen(true)))}
          >
            <OutlineIcon />
            Outline
          </button>
          <button
            type="button"
            class="menu-item"
            disabled={!forest().length}
            {...press(fromPanel(fitMap))}
          >
            <FitMapIcon />
            Fit map
          </button>
          <div class="menu-divider" />
          <fieldset disabled={fileBusy()} class="contents">
            <button
              type="button"
              class="menu-item"
              {...press(fromPanel(createNewProject))}
            >
              New map
            </button>
            <OpenMapItems />
            <button
              type="button"
              class="menu-item"
              aria-haspopup="dialog"
              {...press(fromPanel(() => setShowShare(true)))}
            >
              Share link
            </button>
            <button
              type="button"
              class="menu-item"
              {...press(fromPanel(importProjectFromFile))}
            >
              Import backup
            </button>
            <button
              type="button"
              class="menu-item"
              aria-expanded={showExport()}
              {...press(() => setShowExport((open) => !open))}
            >
              Export
              <ChevronRightIcon
                class={`ml-auto size-4 transition-transform duration-100 ${showExport() ? "rotate-90" : ""}`}
              />
            </button>
            <Show when={showExport()}>
              <div class="mx-1 mb-1 rounded-lg bg-stone-50 p-1">
                <button
                  type="button"
                  class="menu-item"
                  aria-haspopup="dialog"
                  {...press(fromPanel(openImageExport))}
                >
                  Image
                </button>
                <button
                  type="button"
                  class="menu-item"
                  {...press(fromPanel(exportCurrentProject))}
                >
                  Backup
                  <span class="menu-hint">.json</span>
                </button>
                <button
                  type="button"
                  class="menu-item"
                  {...press(fromPanel(() => void exportMarkdown()))}
                >
                  Markdown
                  <span class="menu-hint">.md</span>
                </button>
              </div>
            </Show>
            <button
              type="button"
              class="menu-item"
              aria-haspopup="dialog"
              {...press(
                fromPanel(() => {
                  returnToShare = false;
                  setShowPreferences(true);
                }),
              )}
            >
              Preferences
            </button>
            <button
              type="button"
              class="menu-item"
              aria-haspopup="dialog"
              {...press(fromPanel(openDeleteMap))}
            >
              Delete map…
            </button>
          </fieldset>
          <AccountControls
            inline
            state={account()}
            beforeNavigate={saveBeforeAuth}
            onRetry={() => void auth.check()}
            onAuthError={() => setMenuOpen(true)}
            shownElsewhere={saveDot().label}
          />
        </Dialog>
      </Show>
      <SaveErrorDialog
        open={saveErrorOpen()}
        onClose={() => {
          setSaveErrorOpen(false);
          canvas.focus({ preventScroll: true });
        }}
        problems={saveProblems()}
        safeInBrowser={
          saving().local &&
          storageReady() &&
          !localSave.message() &&
          !recoveryPending()
        }
        retryingAlone={
          !!localSave.message() || cloudStatus()?.status === "retrying"
        }
        onRetryLocal={
          localSave.message() || recoveryPending() ? retryLocal : undefined
        }
        onRetryCloud={cloudProblem() ? retryCloud : undefined}
      />
      <Dialog
        variant="center"
        size="small"
        open={deleteOpen()}
        onClose={closeDeleteMap}
        title="Delete map?"
        closeLabel="Close delete map"
      >
        <Show when={deleteOpen()}>
          <div class="flex flex-col gap-2 px-6 pt-4 pb-6 text-sm leading-6 text-stone-600">
            <p class="break-words">
              “{truncate(view().name(), 200)}” will be deleted from this browser
              <Show when={deletesCloudCopy()}> and from Mindgrab Cloud</Show>.
              <Show when={deletesCloudCopy()}>
                {" "}
                If you shared it, its link stops working.
              </Show>
            </p>
            {/* Always a line here, so the dialog doesn't jump when the
                count arrives. */}
            <Show
              when={!backlinksQuery.isPlaceholderData}
              fallback={
                <p class="text-stone-500">Checking which maps link to it…</p>
              }
            >
              <Show
                when={backlinks()}
                fallback={<p>No ideas in other maps link to it.</p>}
              >
                {(count) => (
                  <p>
                    {count() === 1
                      ? "1 idea in another map links"
                      : `${count()} ideas in other maps link`}{" "}
                    to it. {count() === 1 ? "It" : "They"} will show “Map not
                    found”.
                  </p>
                )}
              </Show>
            </Show>
            <div class="mt-2 flex justify-end gap-2">
              <button
                type="button"
                class="map-control outlined"
                autofocus
                {...press(closeDeleteMap)}
              >
                Cancel
              </button>
              {/* Not before the ideas linking to it are counted, so the
                  warning above is never missed. */}
              <button
                type="button"
                class="primary-button destructive"
                disabled={
                  backlinksQuery.isPlaceholderData ||
                  deleteMapMutation.isPending
                }
                {...press(confirmDeleteMap)}
              >
                {deleteMapMutation.isPending ? "Deleting…" : "Delete map"}
              </button>
            </div>
          </div>
        </Show>
      </Dialog>
    </section>
  );
}
