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
  for (const wrong of ["nonsense", 7, `${map}x`, map.toUpperCase()])
    expect(appSearchSchema.parse({ map: wrong, tab: "colors" })).toEqual({
      map: undefined,
      tab: "colors",
    });
});
