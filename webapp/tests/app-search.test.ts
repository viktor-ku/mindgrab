import { expect, test } from "bun:test";
import { appSearchSchema } from "../src/app-search";

test("the editor's address keeps a map id and drops anything else there", () => {
  const map = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  expect(
    appSearchSchema.parse({
      map,
      preferences: true,
      tab: "colors",
      error: "x",
    }),
  ).toEqual({ map, preferences: true, tab: "colors", error: "x" });
  // Text that is no map id stays, for the editor to say no map has it.
  for (const text of ["nonsense", `${map}x`])
    expect(appSearchSchema.parse({ map: text }).map).toBe(text);
  for (const odd of [true, {}, null])
    expect(appSearchSchema.parse({ map: odd }).map).toBe(JSON.stringify(odd));
  for (const empty of ["", "  "])
    expect(appSearchSchema.parse({ map: empty, tab: "colors" })).toEqual({
      map: undefined,
      tab: "colors",
    });
  // Odd forms of a map asked for still ask for one, so the editor can say
  // it isn't here (or open it).
  expect(appSearchSchema.parse({ map: 7 }).map).toBe("7");
  expect(appSearchSchema.parse({ map: "x".repeat(300) }).map).toHaveLength(200);
  expect(appSearchSchema.parse({ map: ` ${map} ` }).map).toBe(map);
  expect(appSearchSchema.parse({ map: [map, "other"] }).map).toBe(map);
});

test("a map id in capitals names the same map", () => {
  const map = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  expect(appSearchSchema.parse({ map: map.toUpperCase() }).map).toBe(map);
});
