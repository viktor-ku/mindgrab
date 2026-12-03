import { expect, test } from "bun:test";
import {
  projectForest,
  importProjectDocument,
  deleteSubtree,
} from "../src/project-document";
import type { ColorPreferences } from "../src/preferences";
import type {
  ProjectFile,
  ProjectFileNode,
} from "../src/project-import-export";
import {
  exportProjectDocument,
  PROJECT_FILE_VERSION,
  parseProjectFile,
  prepareProjectImport,
  projectFileFromContent,
  projectMarkdown,
  serializeProjectFile,
} from "../src/project-import-export";
import { parseOutline } from "../src/outline-text";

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
const complex = (): ProjectFile => ({
  ...file([
    {
      ...leaf("root", "Ideas\nHäid mõtteid 😀 日本語"),
      color: "teal",
      position: { x: -20.5, y: 14 },
      children: [
        {
          ...leaf("first", "First"),
          children: [leaf("grandchild", "\n")],
        },
        { ...leaf("second", "Second"), position: { x: 230, y: -40 } },
      ],
    },
    leaf("another-root", "Another root"),
  ]),
  preferences: {
    viewport: { left: 10, top: -12, zoom: 1.25 },
    anchor: { id: "root", centerY: 30 },
  },
});

test("export contains canonical live content and omits history and stale preferences", () => {
  const { content } = prepareProjectImport(complex());
  const doc = importProjectDocument(crypto.randomUUID(), content);
  const root = doc.view().roots[0];
  deleteSubtree(doc, root);
  const view = doc.view();
  doc.destroy();
  const exported = projectFileFromContent(view, {
    anchor: { id: root, centerY: 10 },
  });
  expect(exported.preferences?.anchor).toBeUndefined();
  expect(exported.project.nodes).toEqual(projectForest(view));
  expect(exported.project.nodes.map((node) => node.text)).toEqual([
    "Another root",
  ]);
  const json = serializeProjectFile(view);
  for (const forbidden of [
    "owner",
    "credential",
    "token",
    "schemaVersion",
    "placement",
    "rank",
    "deleted",
    "awareness",
    "undo",
    "clientID",
    "clock",
  ])
    expect(json).not.toContain(`"${forbidden}"`);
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

test("version 3 and 4 files still import and export as the current version", () => {
  for (const version of [3, 4]) {
    const old = { ...file([leaf("old")]), version };
    const parsed = parseProjectFile(JSON.stringify(old));
    expect(parsed.version).toBe(PROJECT_FILE_VERSION);
    const { content } = prepareProjectImport(parsed);
    expect(content.nodes[0].note).toBe("");
    expect(content.legacy).toBeUndefined();
    expect(projectFileFromContent(content).version).toBe(PROJECT_FILE_VERSION);
  }
});

test("an older map's colors from its document reach its backup", () => {
  const colors = {
    quick: ["sky-400"],
    newIdeas: "lime-200",
  } satisfies ColorPreferences;
  const { content } = prepareProjectImport(file([leaf("root")]));
  const exported = projectFileFromContent({
    ...content,
    legacy: { colors, links: "freeform" },
  });
  expect(exported.preferences?.colors).toEqual(colors);
  expect(exported.preferences?.links).toBe("freeform");
  // What the map uses now wins over what its document still keeps.
  const current = projectFileFromContent(
    { ...content, legacy: { colors, links: "freeform" } },
    { links: "square" },
  );
  expect(current.preferences?.links).toBe("square");
});

test("a backup keeps which map each map idea stands for, and drops bad links", () => {
  const linked = crypto.randomUUID();
  const input = file([
    {
      ...leaf("root"),
      children: [{ ...leaf("template", "Hiring"), map: linked }],
    },
  ]);
  const { content } = prepareProjectImport(
    parseProjectFile(JSON.stringify(input)),
  );
  const doc = importProjectDocument(crypto.randomUUID(), content);
  try {
    const exported = parseProjectFile(serializeProjectFile(doc.view()));
    expect(exported.project.nodes[0].children[0].map).toBe(linked);
    expect(exported.project.nodes[0]).not.toHaveProperty("map");
  } finally {
    doc.destroy();
  }
  // A bad link on one idea makes it a plain idea; the rest still imports.
  const bad = file([
    {
      ...leaf("root"),
      map: "not-a-map",
      children: [
        { ...leaf("number"), map: 7 as unknown as string },
        { ...leaf("kept"), map: linked },
      ],
    },
  ]);
  const imported = prepareProjectImport(parseProjectFile(JSON.stringify(bad)));
  expect(imported.content.nodes.map((node) => [node.text, node.map])).toEqual([
    ["root", undefined],
    ["number", undefined],
    ["kept", linked],
  ]);
  const plain = importProjectDocument(crypto.randomUUID(), imported.content);
  try {
    expect(plain.view().nodes.filter((node) => node.map)).toHaveLength(1);
  } finally {
    plain.destroy();
  }
});

test("a backup names its map's id, and older or damaged ids import without one", () => {
  const id = crypto.randomUUID();
  const doc = importProjectDocument(
    id,
    prepareProjectImport(file([leaf("root")])).content,
  );
  try {
    const json = exportProjectDocument(doc);
    expect(JSON.parse(json).project.id).toBe(id);
    const parsed = parseProjectFile(json);
    expect(parsed.project.id).toBe(id);
    expect(prepareProjectImport(parsed).id).toBe(id);
    // Content alone has no id to name.
    expect(serializeProjectFile(doc.view())).not.toContain(id);
  } finally {
    doc.destroy();
  }
  // A version 8 backup has none, and imports under a fresh id.
  const older = parseProjectFile(
    JSON.stringify({ ...file([leaf("root")]), version: 8 }),
  );
  expect(older.version).toBe(PROJECT_FILE_VERSION);
  expect(prepareProjectImport(older).id).toBeUndefined();
  // An id that isn't a map id is dropped, not the backup.
  for (const bad of ["not-a-map", 7, ""]) {
    const damaged = file([leaf("root")]);
    const value = {
      ...damaged,
      project: { ...damaged.project, id: bad },
    };
    const parsed = parseProjectFile(JSON.stringify(value));
    expect(parsed.project.id).toBeUndefined();
    expect(prepareProjectImport(parsed).id).toBeUndefined();
  }
  // Capitals, as from a hand edit, name the same map, and so do its links.
  const mapId = crypto.randomUUID();
  const linked = crypto.randomUUID();
  const shouted = file([
    {
      ...leaf("root"),
      children: [{ ...leaf("a"), map: linked.toUpperCase() }],
    },
  ]);
  const parsed = parseProjectFile(
    JSON.stringify({
      ...shouted,
      project: { ...shouted.project, id: mapId.toUpperCase() },
    }),
  );
  expect(prepareProjectImport(parsed).id).toBe(mapId);
  expect(parsed.project.nodes[0].children[0].map).toBe(linked);
});

test("an outline links map ideas to their maps' share links, or names the maps", () => {
  const roots = [
    {
      id: "root",
      next: [
        { id: "cooking", map: "recipes" },
        { id: "shared", map: "trips" },
        { id: "same", map: "recipes" },
        { id: "gone", map: "deleted" },
        { id: "odd", map: "odd-map" },
      ],
    },
  ];
  const texts: Record<string, string> = {
    root: "Home",
    cooking: "Cooking",
    shared: "Trips [2026]\nSecond line",
    same: "recipes",
    gone: "Old map",
    odd: "- Plans",
  };
  const maps: Record<string, { name: string; url?: string }> = {
    recipes: { name: "Recipes" },
    trips: { name: "Trips", url: "https://mindgrab.app/s/abc123" },
    "odd-map": { name: "Weekly\nplans" },
  };
  const markdown = projectMarkdown(
    "Home",
    roots,
    (id) => texts[id],
    undefined,
    (map) => maps[map],
  );
  expect(markdown).toBe(
    [
      "# Home",
      "",
      "- Home",
      "  - Cooking → Recipes",
      "  - [Trips \\[2026\\]](https://mindgrab.app/s/abc123)",
      "    Second line",
      "  - recipes →",
      "  - Old map",
      "  - \\- Plans → Weekly plans",
      "",
    ].join("\n"),
  );
  // Pasted back, each map idea is one plain idea in its place.
  expect(parseOutline(markdown)).toEqual([
    {
      text: "Home",
      children: [
        {
          text: "Home",
          children: [
            { text: "Cooking → Recipes", children: [] },
            {
              text: "[Trips \\[2026\\]](https://mindgrab.app/s/abc123)",
              children: [{ text: "Second line", children: [] }],
            },
            { text: "recipes →", children: [] },
            { text: "Old map", children: [] },
            { text: "- Plans → Weekly plans", children: [] },
          ],
        },
      ],
    },
  ]);
});

test("without linked maps, an outline writes map ideas as plain ideas", () => {
  expect(
    projectMarkdown("Home", [{ id: "a", map: "recipes" }], () => "Cooking"),
  ).toBe("# Home\n\n- Cooking\n");
});
