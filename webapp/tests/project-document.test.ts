import { expect, test } from "bun:test";
import {
  createChild,
  createProjectDocument,
  openProjectDocument,
  renameProject,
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
