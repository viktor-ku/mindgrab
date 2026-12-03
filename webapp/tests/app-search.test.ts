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
  for (const wrong of [7, "", "x".repeat(201)])
    expect(appSearchSchema.parse({ map: wrong, tab: "colors" })).toEqual({
      map: undefined,
      tab: "colors",
    });
});

test("a map id in capitals names the same map", () => {
  const map = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  expect(appSearchSchema.parse({ map: map.toUpperCase() }).map).toBe(map);
});
