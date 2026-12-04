import { expect, test } from "bun:test";
import {
  branchEntry,
  branchOutline,
  parseBranchEntries,
  parseOutline,
} from "../src/outline-text";
import type { MindMapNode } from "../src/mind-map";

const texts = (entries: ReturnType<typeof parseOutline>): unknown =>
  entries.map((entry) =>
    entry.children.length ? [entry.text, texts(entry.children)] : entry.text,
  );

test("copied ideas paste back exactly, whatever markers or escapes they start with", () => {
  for (const text of [
    "plain",
    "- dash",
    "# heading",
    "> quote",
    "1. numbered",
    "2024. A good year",
    "\\- escaped dash",
    "\\\\- two backslashes",
    "\\1. escaped number",
    "-no space",
  ]) {
    const node: MindMapNode = { id: "a", text, next: [{ id: "b", text }] };
    const pasted = parseOutline(branchOutline(node, () => text));
    expect(texts(pasted)).toEqual([[text, [text]]]);
  }
});

test("rich copies keep notes and colors for one branch or several, and reject malformed data", () => {
  const nodes: MindMapNode[] = [
    {
      id: "a",
      text: "Trip",
      note: "Book **early**",
      color: "blue",
      next: [{ id: "b", text: "Flights", color: "rose-300" }],
    },
    { id: "c", text: "Budget", next: [] },
  ];
  const entries = nodes.map((node) => branchEntry(node, (id) => id));
  // Several branches are stored as a list.
  expect(parseBranchEntries(JSON.stringify(entries))).toEqual(entries);
  // One branch is stored on its own, as earlier versions wrote it.
  expect(parseBranchEntries(JSON.stringify(entries[0]))).toEqual([entries[0]]);
  for (const data of [
    "",
    "not json",
    "[]",
    "null",
    JSON.stringify([entries[0], { text: 1, children: [] }]),
  ])
    expect(parseBranchEntries(data)).toBeUndefined();
});

test("rich copies keep the map a map idea stands for, and drop malformed links", () => {
  const map = "0b7f4c2e-9a51-4d3c-8e6f-1a2b3c4d5e6f";
  const node: MindMapNode = {
    id: "a",
    text: "Hiring",
    map,
    next: [{ id: "b", text: "Own idea" }],
  };
  const entry = branchEntry(node, (id) => (id === "a" ? "Hiring" : "Own idea"));
  expect(entry.map).toBe(map);
  expect(entry.children[0]).not.toHaveProperty("map");
  expect(parseBranchEntries(JSON.stringify(entry))?.[0].map).toBe(map);
  expect(
    parseBranchEntries(JSON.stringify({ ...entry, map: "../etc" }))?.[0],
  ).not.toHaveProperty("map");
});
