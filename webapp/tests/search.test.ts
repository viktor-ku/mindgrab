import { expect, test } from "bun:test";
import type { MindMapNode } from "../src/mind-map";
import { searchNodes } from "../src/search";

const ROOTS: MindMapNode[] = [
  {
    id: "root",
    text: "Home",
    next: [
      { id: "cooking", text: "Cooking", map: "recipes" },
      { id: "garden", text: "Garden" },
      { id: "plain", text: "", map: "minirecipes" },
      { id: "trip", text: "Trip recipes" },
    ],
  },
];
const TEXT = new Map(
  ROOTS[0].next?.map((node) => [node.id, node.text]) ?? [],
).set("root", "Home");
const text = (id: string) => TEXT.get(id) ?? "";
const NAMES = new Map([
  ["cooking", "Recipes"],
  ["plain", "Minirecipes"],
]);
const mapName = (id: string) => NAMES.get(id);

test("search finds a map idea by its linked map's name", () => {
  const results = searchNodes(ROOTS, text, "recipes", 50, mapName);
  expect(results.map((result) => result.id)).toEqual([
    "cooking",
    "trip",
    "plain",
  ]);
  expect(results[0]).toEqual({
    id: "cooking",
    text: "Cooking",
    path: ["Home"],
    map: { name: "Recipes", match: [0, 7] },
  });
  // A match in the idea's own text is reported there, not in the map's name.
  expect(results[1].match).toEqual([5, 12]);
  expect(results[1].map).toBeUndefined();
  // A match inside a word ranks after matches at a word's start.
  expect(results[2].map).toEqual({ name: "Minirecipes", match: [4, 11] });
});

test("the idea's own text wins over its map's name", () => {
  const [result] = searchNodes(ROOTS, text, "cook", 50, mapName);
  expect(result).toEqual({
    id: "cooking",
    text: "Cooking",
    path: ["Home"],
    match: [0, 4],
  });
});

test("without map names, search matches idea text only", () => {
  expect(searchNodes(ROOTS, text, "recipes").map((r) => r.id)).toEqual([
    "trip",
  ]);
});
