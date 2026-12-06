import { expect, test } from "bun:test";
import {
  createChild,
  createProjectDocument,
  LIMITS,
  openProjectDocument,
  renameProject,
  restoreProjectDocument,
  setNodeNote,
} from "../src/project-document";

// What a listener hears, replayed in order, is the document: each change
// sends what came since the last one it heard, including a batch that failed
// partway, so a journal of them never misses one.
test("listeners hear what a batch that failed partway changed", () => {
  const doc = createProjectDocument("p", "Map", { text: "root" });
  const heard: Uint8Array[] = [];
  doc.on("snapshot", (bytes) => heard.push(bytes));
  const root = doc.view().roots[0];
  createChild(doc, root, { text: "first" });
  expect(() =>
    doc.batch(() => {
      createChild(doc, root, { text: "kept" });
      renameProject(doc, " ");
    }),
  ).toThrow();
  renameProject(doc, "Renamed");
  const replica = openProjectDocument("p", heard);
  expect(replica.view()).toEqual(doc.view());
  expect(replica.view().nodes.map((node) => node.text)).toContain("kept");
  replica.destroy();
  doc.destroy();
});

// Text that hardly compresses, so the document grows by about what it adds.
function scattered(length: number, seed: number) {
  let state = seed;
  return Array.from({ length }, () => {
    state = (state * 16807) % 2147483647;
    return String.fromCharCode(0x4e00 + (state % 20_000));
  }).join("");
}

test("an edit that takes the document past its size limit is refused before anyone hears of it", () => {
  const doc = createProjectDocument("p", "Map", { text: "root" });
  const heard: Uint8Array[] = [];
  doc.on("snapshot", (bytes) => heard.push(bytes));
  const root = doc.view().roots[0];
  // Notes of hardly compressible text, until the next one would not fit.
  const note = LIMITS.note;
  let seed = 1;
  let size = doc.snapshot().length;
  while (size < LIMITS.snapshotBytes - note * 12) {
    const id = createChild(doc, root, { text: `idea ${seed}` });
    setNodeNote(doc, id, scattered(note, seed++));
    size = doc.snapshot().length;
  }
  const before = heard.length;
  // Each of these is a small update, but together they pass the limit. The
  // expectation follows every edit that succeeds, including an idea whose
  // note is then refused.
  let accepted = doc.view();
  expect(() => {
    for (let i = 0; i < 40; i++) {
      const id = createChild(doc, root, { text: `last ${i}` });
      accepted = doc.view();
      setNodeNote(doc, id, scattered(note, seed++));
      accepted = doc.view();
    }
  }).toThrow();
  const refused = heard.length;
  expect(refused).toBeGreaterThan(before);
  // What was heard, the rows a journal keeps, reopens to exactly the
  // accepted document, within the limit.
  const replica = restoreProjectDocument("p", heard);
  expect(replica.snapshot().length).toBeLessThanOrEqual(LIMITS.snapshotBytes);
  expect(replica.view()).toEqual(accepted);
  // Nothing more is heard while the document stays past the limit.
  expect(() => renameProject(doc, "Renamed")).toThrow();
  expect(heard.length).toBe(refused);
  replica.destroy();
  doc.destroy();
}, 60_000);
