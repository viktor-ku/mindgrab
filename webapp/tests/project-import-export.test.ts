import { expect, test } from "bun:test";
import { importProjectDocument } from "../src/project-document";
import type { ColorPreferences } from "../src/preferences";
import type {
  ProjectFile,
  ProjectFileNode,
} from "../src/project-import-export";
import {
  PROJECT_FILE_VERSION,
  parseProjectFile,
  prepareProjectImport,
  serializeProjectFile,
} from "../src/project-import-export";

const leaf = (id: string, text = id): ProjectFileNode => ({
  id,
  text,
  color: "blue",
  children: [],
});
const file = (nodes: ProjectFileNode[] = []): ProjectFile => ({
  format: "mindgrab-project",
  version: PROJECT_FILE_VERSION,
  project: { name: "Planning", nodes },
});

test("a backup round-trips notes and how the map looks", () => {
  const colors = {
    quick: ["sky-400", "slate", "mauve-950"],
    newIdeas: "lime-200",
  } satisfies ColorPreferences;
  const input = {
    ...file([
      {
        ...leaf("root"),
        color: "sky-400",
        note: "Details 🦀\n\nSecond paragraph",
        children: [{ ...leaf("child"), note: "child details" }],
      },
      leaf("empty"),
    ]),
    preferences: { colors, links: "square" },
  } satisfies ProjectFile;
  const { content, preferences } = prepareProjectImport(
    parseProjectFile(JSON.stringify(input)),
  );
  // The colors and connection style become the new map's preferences, not
  // part of its document.
  expect(preferences?.colors).toEqual(colors);
  expect(preferences?.links).toBe("square");
  const doc = importProjectDocument(crypto.randomUUID(), content);
  try {
    expect(doc.view().legacy).toBeUndefined();
    expect(doc.view().nodes[0].color).toBe("sky-400");
    const exported = parseProjectFile(
      serializeProjectFile(doc.view(), { colors, links: "square" }),
    );
    expect(exported.version).toBe(PROJECT_FILE_VERSION);
    expect(exported.preferences?.colors).toEqual(colors);
    expect(exported.preferences?.links).toBe("square");
    expect(exported.project.nodes[0].note).toBe(input.project.nodes[0].note);
    expect(exported.project.nodes[0].children[0].note).toBe("child details");
    expect(exported.project.nodes[1]).not.toHaveProperty("note");
    expect(doc.view().nodes[2].note).toBe("");
  } finally {
    doc.destroy();
  }
});
