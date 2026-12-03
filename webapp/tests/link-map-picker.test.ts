import { describe, expect, test } from "bun:test";
import {
  choosable,
  clipName,
  filterMaps,
  type LinkMapChoice,
  linkMapRows,
  mapChoiceDetail,
  truncate,
  usedInLabel,
} from "../src/link-map-picker";

const map = (name: string, id = name): LinkMapChoice => ({
  id,
  name,
  usedIn: 0,
});

const names = (maps: LinkMapChoice[]) => maps.map((choice) => choice.name);

const MAPS = [
  map("Spring launch"),
  map("Contractor hires"),
  map("hiring loop"),
  map("Q4 hiring"),
  map("Hiring Loop v2"),
];

test("an empty filter keeps every map, by name and ignoring case", () => {
  expect(names(filterMaps(MAPS, ""))).toEqual([
    "Contractor hires",
    "hiring loop",
    "Hiring Loop v2",
    "Q4 hiring",
    "Spring launch",
  ]);
  expect(names(filterMaps(MAPS, "   "))).toHaveLength(MAPS.length);
});

test("names that start with the filter come before names that hold it", () => {
  expect(names(filterMaps(MAPS, "HIR"))).toEqual([
    "hiring loop",
    "Hiring Loop v2",
    "Contractor hires",
    "Q4 hiring",
  ]);
});

test("the filter ignores the spaces around it and drops maps it is not in", () => {
  expect(names(filterMaps(MAPS, "  loop "))).toEqual([
    "hiring loop",
    "Hiring Loop v2",
  ]);
  expect(filterMaps(MAPS, "budget")).toEqual([]);
});

test("numbers in names sort by value, and equal names keep a steady order", () => {
  expect(
    filterMaps(
      [map("Plan 10"), map("Plan 2"), map("plan", "b"), map("Plan", "a")],
      "plan",
    ).map((choice) => choice.id),
  ).toEqual(["a", "b", "Plan 2", "Plan 10"]);
});

test("linking offers a new map named after the filter, last", () => {
  expect(linkMapRows(MAPS, " Interview ", "link")).toEqual([
    { kind: "new", name: "Interview" },
  ]);
  const rows = linkMapRows(MAPS, "hiring", "link");
  expect(rows.at(-1)).toEqual({ kind: "new", name: "hiring" });
  expect(
    rows.slice(0, -1).map((row) => row.kind === "map" && row.map.name),
  ).toEqual(["hiring loop", "Hiring Loop v2", "Q4 hiring"]);
});

test("no new map when the filter is empty or already names a map", () => {
  expect(linkMapRows(MAPS, "", "link").some((row) => row.kind === "new")).toBe(
    false,
  );
  expect(
    linkMapRows(MAPS, "Hiring loop ", "link").some((row) => row.kind === "new"),
  ).toBe(false);
});

test("typing the open map's name shows it, unchoosable, instead of a new map", () => {
  const rows = linkMapRows(MAPS, "  HOME ", "link", "Home");
  expect(rows).toEqual([{ kind: "open", name: "Home" }]);
  expect(rows.map(choosable)).toEqual([false]);
  // Other maps that hold the name still follow it, and can be chosen.
  const more = linkMapRows(
    [...MAPS, map("Home garden")],
    "home",
    "link",
    "Home",
  );
  expect(more.map((row) => row.kind)).toEqual(["open", "map"]);
  expect(more.map(choosable)).toEqual([false, true]);
  // Copying says the same.
  expect(linkMapRows(MAPS, "home", "copy", "Home")).toEqual([
    { kind: "open", name: "Home" },
  ]);
});

test("the open map shows only for its whole name", () => {
  expect(linkMapRows(MAPS, "hom", "link", "Home")).toEqual([
    { kind: "new", name: "hom" },
  ]);
  expect(linkMapRows(MAPS, "", "link", "Home")).toHaveLength(MAPS.length);
  expect(
    linkMapRows(MAPS, "", "link", "").some((row) => row.kind === "open"),
  ).toBe(false);
});

test("copying never offers a new map", () => {
  expect(linkMapRows(MAPS, "Interview", "copy")).toEqual([]);
  expect(linkMapRows([], "Interview", "copy")).toEqual([]);
});

test("the line under a map counts the maps that use it", () => {
  expect(usedInLabel(0)).toBeUndefined();
  expect(usedInLabel(1)).toBe("Used in 1 map");
  expect(usedInLabel(3)).toBe("Used in 3 maps");
});

test("clipName keeps names that fit and cuts long ones by bytes at a word", () => {
  expect(clipName("Recipes")).toBe("Recipes");
  const words = "Quarterly planning ".repeat(20);
  const clipped = clipName(words);
  expect(new TextEncoder().encode(clipped).length).toBeLessThanOrEqual(200);
  // Whole words only: what follows the cut is a space.
  expect(words.startsWith(clipped)).toBe(true);
  expect(words[clipped.length]).toBe(" ");
  // Four bytes a character: 50 fit, though 100 UTF-16 units would not.
  const emoji = "🍲".repeat(80);
  expect(clipName(emoji)).toBe("🍲".repeat(50));
  // One long word is cut where the bytes run out.
  expect(clipName("a".repeat(300))).toBe("a".repeat(200));
});

test("names are cut between whole characters, never inside an emoji", () => {
  const family = "👨‍👩‍👧";
  const clipped = clipName(`abcdefghijklmn${family.repeat(12)}`);
  expect(new TextEncoder().encode(clipped).length).toBeLessThanOrEqual(200);
  expect(clipped.endsWith(family)).toBe(true);
  const flags = clipName(`a${"🇯🇵".repeat(30)}`);
  expect(flags).toBe(`a${"🇯🇵".repeat(24)}`);
  // Notices shorten long names the same way.
  expect(truncate("🇯🇵".repeat(25), 30)).toBe(`${"🇯🇵".repeat(7)}…`);
  expect(truncate("Recipes", 30)).toBe("Recipes");
  expect(truncate("Quarterly planning", 10)).toBe("Quarterly…");
});

describe("mapChoiceDetail", () => {
  const map = (id: string, name: string, usedIn = 0) => ({
    id,
    name,
    usedIn,
    createdAt: "2026-12-01T10:00:00.000Z",
  });
  test("names when a map was made only when another shares its name", () => {
    const a = map("a", "Recipes", 1);
    const b = map("b", " recipes ");
    const c = map("c", "Pantry");
    expect(mapChoiceDetail(a, [a, b, c])).toMatch(/^Made .+ · Used in 1 map$/);
    expect(mapChoiceDetail(b, [a, b, c])).toMatch(/^Made /);
    expect(mapChoiceDetail(c, [a, b, c])).toBeUndefined();
    expect(mapChoiceDetail(a, [a, c])).toBe("Used in 1 map");
  });
  test("tells apart twins made within the same minute by their seconds", () => {
    const a = { ...map("a", "Recipes"), createdAt: "2026-12-01T10:00:05.000Z" };
    const b = { ...map("b", "Recipes"), createdAt: "2026-12-01T10:00:40.000Z" };
    const later = {
      ...map("c", "Pantry"),
      createdAt: "2026-12-01T10:00:40.000Z",
    };
    const detailA = mapChoiceDetail(a, [a, b]);
    const detailB = mapChoiceDetail(b, [a, b]);
    expect(detailA).not.toBe(detailB);
    // Twins a day apart keep the shorter date.
    const old = {
      ...map("d", "Recipes"),
      createdAt: "2026-11-01T10:00:00.000Z",
    };
    expect(mapChoiceDetail(old, [old, b])?.length).toBeLessThan(
      detailB?.length ?? 0,
    );
    expect(mapChoiceDetail(later, [a, b, later])).toBeUndefined();
    // The same second: the start of each id tells them apart.
    const c = { ...map("c1c1c1c1", "Recipes"), createdAt: b.createdAt };
    expect(mapChoiceDetail(c, [b, c])).toContain("id c1c1c1");
    expect(mapChoiceDetail(b, [b, c])).toContain("id b");
    expect(mapChoiceDetail(a, [a, b])).not.toContain("id");
  });
});
