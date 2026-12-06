import { batch, createSignal, onCleanup, untrack } from "solid-js";
import type { Accessor, Setter } from "solid-js";
import type { MindMapNode } from "./mind-map";
import type { LegacyPreferences } from "./generated/mindgrab-state/model";
import {
  legacyPreferences,
  projectMindMap,
  projectStatus,
} from "./project-document";
import type { ProjectDocument, ProjectState } from "./project-document";
export interface ProjectView {
  status: Accessor<ProjectState["status"]>;
  name: Accessor<string>;
  // Colors and a connection style an older map still keeps in its document.
  legacy: Accessor<LegacyPreferences | undefined>;
  forest: Accessor<MindMapNode[]>;
  text(id: string): string;
  note(id: string): string;
  // The map an idea stands for, when it is a map idea.
  map(id: string): string | undefined;
  // Every map the map's ideas stand for, each once.
  maps: Accessor<string[]>;
}
export function createProjectView(doc: ProjectDocument): ProjectView {
  return createReplaceableProjectView(doc).view;
}
/**
 * One view of the documents shown in turn, as a shared map replaces its
 * document with each revision. Ideas and structure that did not change keep
 * their identity, so nothing on screen is rebuilt for them.
 */
export function createReplaceableProjectView(first?: ProjectDocument) {
  let doc = first;
  const [status, setStatus] = createSignal<ProjectState["status"]>("loading");
  const [name, setName] = createSignal("");
  const [legacy, setLegacy] = createSignal(
    doc ? legacyPreferences(doc) : undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const [forest, setForest] = createSignal<MindMapNode[]>([]);
  const texts = new Map<string, [Accessor<string>, Setter<string>]>();
  const notes = new Map<string, [Accessor<string>, Setter<string>]>();
  const links = new Map<
    string,
    [Accessor<string | undefined>, Setter<string | undefined>]
  >();
  const [maps, setMaps] = createSignal<string[]>([], {
    equals: (a, b) => a.join() === b.join(),
  });
  // The document version the view shows, so each refresh reads only what
  // changed since.
  let seen = "";
  // The structure of the forest last set, as of a full read: a shared map
  // shows each revision as a new document, read in full, and keeps its
  // forest while the structure is the same.
  let structure = "";
  function textSignal(id: string) {
    const signal = texts.get(id) ?? createSignal("");
    texts.set(id, signal);
    return signal;
  }
  function noteSignal(id: string) {
    const signal = notes.get(id) ?? createSignal("");
    notes.set(id, signal);
    return signal;
  }
  function linkSignal(id: string) {
    const signal = links.get(id) ?? createSignal<string | undefined>();
    links.set(id, signal);
    return signal;
  }
  function refresh() {
    if (!doc) {
      batch(() => {
        setStatus("loading");
        setForest([]);
        setMaps([]);
      });
      seen = "";
      structure = "";
      return;
    }
    const current = doc;
    const status = projectStatus(current);
    batch(() => {
      setStatus(status);
      setLegacy(legacyPreferences(current));
      if (status !== "ready") {
        // The next map shows in full.
        seen = "";
        structure = "";
        setForest([]);
        setMaps([]);
        return;
      }
      setName(current.name());
      // Typing changes one idea's text: only its signal is set, and the map
      // around it is left alone.
      const change = current.changesSince(seen);
      seen = change.to;
      let linksChanged = change.reset || change.removed.length > 0;
      for (const node of change.nodes) {
        textSignal(node.id)[1](node.text);
        noteSignal(node.id)[1](node.note);
        if (node.map || links.has(node.id)) {
          // Untracked: a view shown inside a computation mustn't rerun it.
          if (untrack(linkSignal(node.id)[0]) !== node.map) linksChanged = true;
          linkSignal(node.id)[1](node.map);
        }
      }
      if (!change.structure && !linksChanged) return;
      const view = current.view();
      if (linksChanged)
        setMaps(
          [
            ...new Set(
              view.nodes.flatMap((node) => (node.map ? [node.map] : [])),
            ),
          ].sort(),
        );
      // Only an idea's text or note changed: the forest stands.
      if (!change.structure) return;
      if (change.reset) {
        const next = JSON.stringify([
          view.roots,
          view.nodes.map(({ text, note, ...node }) => node),
        ]);
        if (next === structure) return;
        structure = next;
      } else structure = "";
      setForest(projectMindMap(view));
    });
  }
  function show(next?: ProjectDocument) {
    if (next === doc) return;
    doc?.off("snapshot", refresh);
    doc = next;
    seen = "";
    doc?.on("snapshot", refresh);
    refresh();
  }
  doc?.on("snapshot", refresh);
  onCleanup(() => doc?.off("snapshot", refresh));
  refresh();
  const view: ProjectView = {
    status,
    name,
    legacy,
    forest,
    text: (id) => textSignal(id)[0](),
    note: (id) => noteSignal(id)[0](),
    map: (id) => linkSignal(id)[0](),
    maps,
  };
  return { view, show };
}
