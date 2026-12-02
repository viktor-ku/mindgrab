import { afterEach, expect, test } from "bun:test";
import { claimCandidates } from "../src/anonymous-claims";
import {
  createChild,
  createProjectDocument,
  createRoot,
  editNodeText,
  isPristineSeed,
  projectForest,
  renameProject,
  setNodeColor,
  setNodeMap,
  setNodeNote,
} from "../src/project-document";
import type { ProjectDocument } from "../src/project-document";
import type {
  CatalogEntry,
  ProjectRepository,
} from "../src/project-repository";
import { generateProjectName } from "../src/project-names";
import { EditHistory } from "../src/undo-history";

const docs: ProjectDocument[] = [];
afterEach(() => {
  for (const doc of docs.splice(0)) doc.destroy();
});

const seed = () => {
  const doc = createProjectDocument(
    crypto.randomUUID(),
    generateProjectName(),
    {
      text: "New idea",
    },
  );
  docs.push(doc);
  return doc;
};
const pristine = (doc: ProjectDocument, ownPreferences = false) => {
  const view = doc.view();
  return isPristineSeed(projectForest(view), view.name, ownPreferences);
};
const root = (doc: ProjectDocument) => doc.view().roots[0];

// Only a pristine seed may be dropped when anonymous work is claimed; any
// real edit must keep the map.
test("only an untouched seed is pristine; any edit keeps the map", () => {
  const untouched = seed();
  expect(untouched.view().nodes[0].color).toBe("slate");
  expect(pristine(untouched)).toBe(true);

  // A map that sets its own colors or connection style is not untouched.
  expect(pristine(seed(), true)).toBe(false);

  const renamed = seed();
  renameProject(renamed, "Podcast plan");
  expect(pristine(renamed)).toBe(false);

  const edited = seed();
  const history = new EditHistory(edited);
  editNodeText(edited, root(edited), 8, 0, "!");
  history.finishGroup();
  expect(pristine(edited)).toBe(false);
  history.undo();
  expect(edited.view().nodes[0].text).toBe("New idea");
  expect(pristine(edited)).toBe(true);

  const noted = seed();
  setNodeNote(noted, root(noted), "remember this");
  expect(pristine(noted)).toBe(false);

  const parent = seed();
  createChild(parent, root(parent), { text: "" });
  expect(pristine(parent)).toBe(false);

  const coloured = seed();
  setNodeColor(coloured, root(coloured), "teal");
  expect(pristine(coloured)).toBe(false);

  const twoRoots = seed();
  createRoot(twoRoots, { text: "" });
  expect(pristine(twoRoots)).toBe(false);
  expect(isPristineSeed([], generateProjectName())).toBe(false);
});

// Just what choosing the maps to claim reads from the anonymous repository.
const repository = (maps: ProjectDocument[], claims: CatalogEntry[] = []) =>
  ({
    list: async () => [
      ...maps.map(
        (doc): CatalogEntry => ({
          id: doc.id,
          name: doc.view().name,
          createdAt: "2026-01-01T00:00:00.000Z",
          registration: "pending",
          ...claims.find((entry) => entry.id === doc.id),
        }),
      ),
    ],
    open: async (id: string) => ({
      doc: maps.find((doc) => doc.id === id),
      close: async () => {},
    }),
    preferences: { levels: async () => ({ map: {} }) },
  }) as unknown as ProjectRepository;

test("a claim skips untouched seeds, but not one a claimed map links to", async () => {
  const linking = seed();
  renameProject(linking, "Hiring");
  const target = seed();
  setNodeMap(linking, root(linking), target.id);
  const unlinked = seed();
  const ids = async (source: ProjectRepository) =>
    (await claimCandidates(source, 7)).map((entry) => entry.id);

  expect(await ids(repository([linking, target, unlinked]))).toEqual([
    linking.id,
    target.id,
  ]);
  // Also when the linking map was copied to the account before.
  const copied: CatalogEntry = {
    id: linking.id,
    name: "Hiring",
    createdAt: "2026-01-01T00:00:00.000Z",
    registration: "registered",
    claim: { ownerId: 7, targetId: linking.id, phase: "complete" },
  };
  expect(await ids(repository([linking, target, unlinked], [copied]))).toEqual([
    target.id,
  ]);
  // A map another account took leaves its seeds behind.
  const elsewhere: CatalogEntry = {
    ...copied,
    claim: { ownerId: 8, targetId: linking.id, phase: "complete" },
  };
  expect(
    await ids(repository([linking, target, unlinked], [elsewhere])),
  ).toEqual([]);
  // The open map left out as an untouched seed still goes when a map the
  // account gets links to it, and stays out when none does.
  const left = async (open: ProjectDocument) =>
    (
      await claimCandidates(repository([linking, target, unlinked]), 7, {
        open: { id: open.id, include: false },
      })
    ).map((entry) => entry.id);
  expect(await left(target)).toEqual([linking.id, target.id]);
  expect(await left(unlinked)).toEqual([linking.id, target.id]);
});
