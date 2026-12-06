import init, {
  ProjectState as WasmState,
} from "./generated/mindgrab-state/mindgrab_state";
import type {
  Command,
  CommandResult,
  LegacyPreferences,
  Node as RustNode,
  ProjectView as RustView,
  ViewChanges,
} from "./generated/mindgrab-state/model";
import type { MindMapNode, NodePosition } from "./mind-map";
import type { NodeColor } from "./node-colors";
import { isGeneratedProjectName } from "./project-names";

// WASM is loaded before any editor or repository can create a document.
const bun = (
  globalThis as unknown as {
    Bun?: { file(path: URL): { arrayBuffer(): Promise<ArrayBuffer> } };
  }
).Bun;
await init(
  bun && typeof window === "undefined"
    ? {
        module_or_path: await bun
          .file(
            new URL(
              "./generated/mindgrab-state/mindgrab_state_bg.wasm",
              import.meta.url,
            ),
          )
          .arrayBuffer(),
      }
    : undefined,
);
export const SCHEMA_VERSION = 1;
export const LIMITS = {
  nodes: 10_000,
  text: 65_536,
  note: 65_536,
  nameBytes: 200,
  // MAX_GAP in Rust: the most space one gap keeps.
  gap: 1e9,
  // MAX_SNAPSHOT_BYTES in Rust: the largest whole document.
  snapshotBytes: 10 * 1024 * 1024,
} as const;
export const ORIGIN = {
  create: Symbol("create"),
  local: Symbol("local"),
  remote: Symbol("remote"),
  persistence: Symbol("persistence"),
  import: Symbol("import"),
} as const;
// New ideas start slate. Maps made before that started blue, so their
// untouched seed still counts as untouched.
export const DEFAULT_NODE_COLOR: NodeColor = "slate";
const EARLIER_DEFAULT_NODE_COLOR: NodeColor = "blue";
export const isProjectId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    id,
  );
export type DocumentView = RustView;
export type ProjectState =
  | { status: "ready"; view: DocumentView }
  | { status: "loading" }
  | { status: "invalid"; message: string };
export interface NewNode {
  text?: string;
  note?: string;
  color?: NodeColor;
  position?: NodePosition;
  gap?: number;
  endGap?: number;
  // The map it stands for, making it a map idea.
  map?: string;
  // The space the idea takes, taken first from a gap where it goes.
  fill?: number;
}
export interface ForestNode {
  id: string;
  text: string;
  note?: string;
  color: NodeColor;
  position?: NodePosition;
  gap?: number;
  endGap?: number;
  map?: string;
  children: ForestNode[];
}
// Hears each change as Loro bytes that bring a replica holding the previous
// version up to this one: an update, or a whole snapshot for a document that
// had nothing before.
export type SnapshotListener = (snapshot: Uint8Array, origin: unknown) => void;

// The view as this document last read it from Rust, kept up to date change
// by change.
interface Mirror {
  version: string;
  format: string;
  schemaVersion: number;
  name: string;
  legacy?: LegacyPreferences;
  roots: string[];
  nodes: Map<string, RustNode>;
}
// How the view changed between two versions, for a reader that keeps up.
export interface ViewChange {
  from: string;
  to: string;
  // Start over: `nodes` is every idea.
  reset: boolean;
  // Ideas new or changed since `from`, as they are at `to`.
  nodes: readonly RustNode[];
  // Ideas gone since `from`.
  removed: readonly string[];
  // An idea came, went or moved, or changed more than its text or note.
  structure: boolean;
}
const sameShape = (a: RustNode, b: RustNode) =>
  a.parent === b.parent &&
  a.depth === b.depth &&
  a.color === b.color &&
  a.gap === b.gap &&
  a.endGap === b.endGap &&
  a.map === b.map &&
  a.position?.x === b.position?.x &&
  a.position?.y === b.position?.y &&
  a.children.length === b.children.length &&
  a.children.every((child, index) => child === b.children[index]);

// This class owns browser lifetimes and notifications. Document behavior lives
// in mindgrab-state; TypeScript never mutates a Loro container.
export class ProjectDocument {
  readonly id: string;
  importedIds?: ReadonlyMap<string, string>;
  #state?: WasmState;
  #snapshots = new Set<SnapshotListener>();
  #before = new Set<() => void>();
  #destroyed = false;
  constructor(id: string, state?: WasmState) {
    this.id = id;
    this.#state = state;
  }
  get ready() {
    return !!this.#state;
  }
  native() {
    if (!this.#state || this.#destroyed)
      throw new Error("The project has not loaded.");
    return this.#state;
  }
  version() {
    return this.#state ? Array.from(this.#state.version()).join(",") : "";
  }
  // Names this document's version by its latest changes, in a few bytes
  // however long its history. Undefined before the document loads, and for
  // one with too many concurrent changes to name.
  head() {
    return this.#state?.head();
  }
  // The native version of the replica whose `head` this is. Undefined unless
  // this document holds every change it names.
  versionAt(head: string) {
    return this.#state?.versionAt(head);
  }
  snapshot() {
    return this.#state?.snapshot() ?? new Uint8Array();
  }
  // The changes this document has beyond `version`, another replica's native
  // version. A peer that holds that version merges these instead of receiving
  // the complete history again.
  updatesSince(version: Uint8Array) {
    return this.native().updatesSince(version);
  }
  #mirror?: Mirror;
  #change?: ViewChange;
  #shown?: { version: string; view: RustView };
  // Brings the mirror to this version with what changed since it was read,
  // so an edit costs what it touched, not the size of the map.
  #sync(): Mirror {
    const version = this.version();
    if (this.#mirror?.version === version) return this.#mirror;
    let changes: ViewChanges;
    try {
      changes = JSON.parse(this.native().viewChanges());
    } catch (error) {
      // Rust starts over after a rejected answer; so does the mirror.
      this.#mirror = undefined;
      throw error;
    }
    const from = this.#mirror?.version ?? "";
    const previous = changes.reset ? undefined : this.#mirror;
    const nodes = previous?.nodes ?? new Map<string, RustNode>();
    let structure =
      !previous || changes.roots !== null || changes.removed.length > 0;
    for (const id of changes.removed) nodes.delete(id);
    for (const node of changes.nodes) {
      const old = nodes.get(node.id);
      if (!old || !sameShape(old, node)) structure = true;
      nodes.set(node.id, node);
    }
    this.#mirror = {
      version,
      format: changes.format,
      schemaVersion: changes.schemaVersion,
      name: changes.name,
      legacy: changes.legacy,
      roots: changes.roots ?? previous?.roots ?? [],
      nodes,
    };
    this.#change = {
      from,
      to: version,
      reset: !previous,
      nodes: previous ? changes.nodes : [...nodes.values()],
      removed: changes.removed,
      structure,
    };
    return this.#mirror;
  }
  // How the view changed since `version`, which a reader saw: only what
  // changed when it kept up, else everything.
  changesSince(version: string): ViewChange {
    const mirror = this.#sync();
    if (version === mirror.version)
      return {
        from: version,
        to: version,
        reset: false,
        nodes: [],
        removed: [],
        structure: false,
      };
    if (this.#change?.from === version) return this.#change;
    return {
      from: version,
      to: mirror.version,
      reset: true,
      nodes: [...mirror.nodes.values()],
      removed: [],
      structure: true,
    };
  }
  // The whole map as it is now, parents first and each parent's children in
  // order, built once per version however many readers ask. Readers share
  // it, so none may change it.
  view(): RustView {
    const mirror = this.#sync();
    if (this.#shown?.version === mirror.version) return this.#shown.view;
    const nodes: RustNode[] = [];
    const pending = [...mirror.roots].reverse();
    while (pending.length) {
      const node = mirror.nodes.get(pending.pop()!);
      if (!node) continue;
      nodes.push(node);
      for (let i = node.children.length - 1; i >= 0; i--)
        pending.push(node.children[i]);
    }
    const view: RustView = {
      format: mirror.format,
      schemaVersion: mirror.schemaVersion,
      name: mirror.name,
      ...(mirror.legacy && { legacy: mirror.legacy }),
      roots: [...mirror.roots],
      nodes,
    };
    this.#shown = { version: mirror.version, view };
    return view;
  }
  name() {
    return this.#sync().name;
  }
  legacy() {
    return this.#sync().legacy;
  }
  // One idea's text or note, without the whole map; undefined when the idea
  // isn't in it.
  field(id: string, field: "text" | "note"): string | undefined {
    try {
      return this.native().field(id, field === "note");
    } catch {
      return undefined;
    }
  }
  on(name: "snapshot", listener: SnapshotListener): void;
  on(name: "beforeChange", listener: () => void): void;
  on(
    name: "snapshot" | "beforeChange",
    listener: SnapshotListener | (() => void),
  ) {
    if (name === "snapshot") this.#snapshots.add(listener as SnapshotListener);
    else this.#before.add(listener as () => void);
  }
  off(name: "snapshot", listener: SnapshotListener): void;
  off(name: "beforeChange", listener: () => void): void;
  off(
    name: "snapshot" | "beforeChange",
    listener: SnapshotListener | (() => void),
  ) {
    if (name === "snapshot")
      this.#snapshots.delete(listener as SnapshotListener);
    else this.#before.delete(listener as () => void);
  }
  change<T>(action: () => T, origin: unknown = ORIGIN.local): T {
    if (this.#destroyed) throw new Error("This document is closed.");
    for (const listener of this.#before) listener();
    const version = this.version();
    const result = action();
    if (this.#snapshots.size && this.version() !== version) {
      const bytes = this.#publish();
      for (const listener of this.#snapshots) listener(bytes, origin);
    }
    return result;
  }
  // What listeners last heard: the version it brought them to, and about how
  // large the whole document was then, at most.
  #published?: { version: Uint8Array; size: number };
  // Everything since listeners last heard, so an edit to a large map costs
  // what the edit does, and an earlier change that failed partway still
  // reaches them. Without such a version it is the whole document.
  #publish() {
    const published = this.#published;
    let bytes: Uint8Array;
    let size: number;
    if (published) {
      bytes = this.native().updatesSince(published.version);
      // A whole document holds what an update adds twice, as history and
      // as state, so it grows by about twice the update; four times and
      // 1 KiB bounds it (see a_snapshot_grows_by_at_most_four_times_an_update
      // in mindgrab-state). One that may have outgrown the limit, which a
      // replica replaying the update would refuse, is exported in full, and
      // the export refuses it before anyone hears of it.
      size = published.size + 4 * bytes.length + 1024;
      if (size > LIMITS.snapshotBytes) size = this.snapshot().length;
    } else {
      bytes = this.snapshot();
      size = bytes.length;
    }
    this.#published = { version: this.native().version(), size };
    return bytes;
  }
  dispatch(command: Command): CommandResult {
    if (this.#batching)
      return JSON.parse(this.native().dispatch(JSON.stringify(command)));
    return this.change(() =>
      JSON.parse(this.native().dispatch(JSON.stringify(command))),
    );
  }
  #batching = false;
  // Applies many commands as one change, so observers (persistence, sync and
  // the view) process a large paste once instead of once per node.
  batch<T>(action: () => T): T {
    if (this.#batching) return action();
    return this.change(() => {
      this.#batching = true;
      try {
        return action();
      } finally {
        this.#batching = false;
      }
    });
  }
  merge(bytes: Uint8Array, origin: unknown = ORIGIN.remote) {
    if (!bytes.length) return;
    this.change(() => {
      if (this.#state) this.#state.merge(bytes);
      else this.#state = WasmState.fromSnapshot(bytes);
    }, origin);
  }
  // Replays a row of this map's own journal. Its size was checked when it was
  // written (see #publish), so it is not measured again: what was accepted
  // always reopens.
  restore(bytes: Uint8Array, origin: unknown = ORIGIN.persistence) {
    if (!bytes.length) return;
    this.change(() => {
      if (this.#state) this.#state.restore(bytes);
      else this.#state = WasmState.fromSnapshot(bytes);
    }, origin);
  }
  clearHistory() {
    this.native().clearHistory();
  }
  destroy() {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#snapshots.clear();
    this.#before.clear();
    this.#state?.free();
    this.#state = undefined;
  }
}

export function createProjectDocument(
  id: string,
  name: string,
  root?: NewNode,
) {
  const doc = new ProjectDocument(id, new WasmState(name));
  if (root) createRoot(doc, root);
  doc.clearHistory();
  return doc;
}
export function openProjectDocument(
  id: string,
  snapshots: Iterable<Uint8Array> = [],
  origin: unknown = ORIGIN.persistence,
) {
  const doc = new ProjectDocument(id);
  try {
    for (const bytes of snapshots) doc.merge(bytes, origin);
    if (doc.ready) doc.clearHistory();
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
// Opens a map from the rows of its own journal.
export function restoreProjectDocument(id: string, rows: Iterable<Uint8Array>) {
  const doc = new ProjectDocument(id);
  try {
    for (const bytes of rows) doc.restore(bytes);
    if (doc.ready) doc.clearHistory();
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
// Whether the document is loaded and valid, without reading the whole map.
export function projectStatus(doc: ProjectDocument): ProjectState["status"] {
  if (!doc.ready) return "loading";
  try {
    doc.name();
    return "ready";
  } catch {
    return "invalid";
  }
}
export function readProject(doc: ProjectDocument): ProjectState {
  if (!doc.ready) return { status: "loading" };
  try {
    return { status: "ready", view: doc.view() };
  } catch (error) {
    return { status: "invalid", message: String(error) };
  }
}
export function projectName(doc: ProjectDocument) {
  return doc.ready ? doc.name() : undefined;
}
// Preferences an older map keeps in its document, until they become its own
// preferences and are forgotten.
export function legacyPreferences(
  doc: ProjectDocument,
): LegacyPreferences | undefined {
  return doc.ready ? doc.legacy() : undefined;
}
export function forgetLegacyPreferences(doc: ProjectDocument) {
  return doc.dispatch({ type: "forgetLegacyPreferences" }).changed;
}
export function projectMindMap(view: DocumentView): MindMapNode[] {
  const entries = new Map<string, MindMapNode>();
  for (const node of view.nodes)
    entries.set(node.id, {
      id: node.id,
      text: node.text,
      ...(node.note && { note: node.note }),
      color: node.color,
      ...(node.position && { position: node.position }),
      ...(node.gap && { gap: node.gap }),
      ...(node.endGap && { endGap: node.endGap }),
      ...(node.map && { map: node.map }),
    });
  for (const node of view.nodes)
    if (node.children.length)
      entries.get(node.id)!.next = node.children.map((id) => entries.get(id)!);
  return view.roots.map((id) => entries.get(id)!);
}
export function projectForest(content: DocumentView): ForestNode[] {
  const convert = (nodes: MindMapNode[]): ForestNode[] =>
    nodes.map(({ next, ...node }) => ({
      ...node,
      color: node.color ?? DEFAULT_NODE_COLOR,
      children: convert(next ?? []),
    }));
  return convert(projectMindMap(content));
}
// The untouched seed every new map starts from: one "New idea" root with no
// content and a generated name. A rename is work, so it counts as an edit,
// and so does choosing the map's own colors or connection style, which the
// caller passes as `ownPreferences`.
export function isPristineSeed(
  forest: ForestNode[],
  name: string,
  ownPreferences = false,
) {
  if (forest.length !== 1 || !isGeneratedProjectName(name)) return false;
  if (ownPreferences) return false;
  const [root] = forest;
  return (
    root.text === "New idea" &&
    !root.note &&
    (root.color === DEFAULT_NODE_COLOR ||
      root.color === EARLIER_DEFAULT_NODE_COLOR) &&
    !root.position &&
    !root.map &&
    root.children.length === 0
  );
}
function create(
  doc: ProjectDocument,
  parent: string | null,
  init: NewNode = {},
  index: number | null = null,
) {
  const id = doc.dispatch({
    type: "createNode",
    parent,
    index,
    text: init.text ?? "",
    color: init.color ?? DEFAULT_NODE_COLOR,
    ...(init.fill && { fill: init.fill }),
  }).createdNode!;
  if (init.note) setNodeNote(doc, id, init.note);
  if (init.position)
    doc.dispatch({ type: "setPosition", id, position: init.position });
  if (init.gap || init.endGap)
    doc.dispatch({
      type: "setGaps",
      id,
      gap: init.gap ?? null,
      endGap: init.endGap ?? null,
    });
  if (init.map) setNodeMap(doc, id, init.map);
  return id;
}
export const createNodeAt = (
  doc: ProjectDocument,
  parent: string | null,
  index: number,
  init: NewNode = {},
) => create(doc, parent, init, index);
export const createRoot = (doc: ProjectDocument, init: NewNode = {}) =>
  create(doc, null, init);
export const createChild = (
  doc: ProjectDocument,
  parent: string,
  init: NewNode = {},
) => create(doc, parent, init);
export function createSibling(
  doc: ProjectDocument,
  id: string,
  init: NewNode = {},
) {
  const sibling = doc.dispatch({
    type: "createSibling",
    id,
    text: init.text ?? "",
    color: init.color ?? DEFAULT_NODE_COLOR,
    ...(init.fill && { fill: init.fill }),
  }).createdNode!;
  if (init.note) setNodeNote(doc, sibling, init.note);
  return sibling;
}
export const renameProject = (doc: ProjectDocument, name: string) =>
  doc.dispatch({ type: "rename", name }).changed;
export const editNodeText = (
  doc: ProjectDocument,
  id: string,
  index: number,
  deleteCount: number,
  insert: string,
) => doc.dispatch({ type: "editText", id, index, deleteCount, insert }).changed;
export const replaceNodeText = (
  doc: ProjectDocument,
  id: string,
  text: string,
) => doc.dispatch({ type: "setText", id, text }).changed;
export const setNodeNote = (doc: ProjectDocument, id: string, note: string) =>
  doc.dispatch({ type: "setNote", id, note }).changed;
export const editNodeNote = (
  doc: ProjectDocument,
  id: string,
  index: number,
  deleteCount: number,
  insert: string,
) => doc.dispatch({ type: "editNote", id, index, deleteCount, insert }).changed;
// `gap` is the space the branch took, kept empty so no other idea moves.
export const deleteSubtree = (doc: ProjectDocument, id: string, gap?: number) =>
  doc.dispatch({
    type: "deleteNode",
    id,
    ...(gap && { gap: Math.min(gap, LIMITS.gap) }),
  }).changed;
export const setNodeColor = (
  doc: ProjectDocument,
  id: string,
  color: NodeColor,
  branch = false,
) =>
  doc.dispatch({ type: branch ? "colorBranch" : "setColor", id, color })
    .changed;
// Links an idea to another map, making it a map idea, or unlinks it.
export const setNodeMap = (
  doc: ProjectDocument,
  id: string,
  map: string | null,
) => doc.dispatch({ type: "setMap", id, map }).changed;
export const reorderNode = (
  doc: ProjectDocument,
  id: string,
  direction: -1 | 1,
) => doc.dispatch({ type: "reorderNode", id, direction }).changed;
export const moveNode = (
  doc: ProjectDocument,
  id: string,
  parent: string | null,
  index: number,
) => doc.dispatch({ type: "moveNode", id, parent, index }).changed;
// Returns the branch to automatic placement.
export function clearPositions(doc: ProjectDocument, ids: Iterable<string>) {
  let changed = false;
  for (const id of ids)
    changed =
      doc.dispatch({ type: "setPosition", id, position: null }).changed ||
      changed;
  return changed;
}
// Closes the space kept where ideas were deleted, above and inside these ideas.
export function clearGaps(doc: ProjectDocument, ids: Iterable<string>) {
  let changed = false;
  for (const id of ids)
    changed =
      doc.dispatch({ type: "setGaps", id, gap: null, endGap: null }).changed ||
      changed;
  return changed;
}
export const translateSubtree = (
  doc: ProjectDocument,
  id: string,
  positions: ReadonlyMap<string, NodePosition>,
  delta: NodePosition,
) =>
  doc.dispatch({
    type: "translateSubtree",
    id,
    positions: Object.fromEntries(
      [...positions].map(([key, { x, y }]) => [key, { x, y }]),
    ),
    delta,
  }).changed;
export function importProjectDocument(id: string, view: DocumentView) {
  const doc = createProjectDocument(id, view.name);
  const ids = new Map<string, string>();
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  try {
    const pending = view.roots
      .toReversed()
      .map((id) => ({ id, parent: null as string | null }));
    while (pending.length) {
      const { id: oldId, parent } = pending.pop()!;
      const node = nodes.get(oldId);
      if (!node || ids.has(oldId))
        throw new Error("Invalid project hierarchy.");
      const newId = create(doc, parent, {
        ...node,
        position: node.position ?? undefined,
      });
      ids.set(oldId, newId);
      pending.push(
        ...node.children.toReversed().map((id) => ({ id, parent: newId })),
      );
    }
    if (ids.size !== nodes.size) throw new Error("Invalid project hierarchy.");
    doc.importedIds = ids;
    doc.clearHistory();
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
}
