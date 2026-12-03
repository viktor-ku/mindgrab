import { describe, expect, test } from "bun:test";
import { readSharedEntry } from "../src/shared-trail";

describe("a share link's history entry", () => {
  test("reads the trail and the look kept with it", () => {
    const state = {
      __TSR_index: 3,
      key: "abc",
      sharedTrail: [{ token: "home-link", name: "Home", index: 2 }],
      sharedLook: {
        left: 10,
        top: -4,
        zoom: 0.8,
        selected: "idea",
        collapsed: ["branch"],
      },
    };
    expect(readSharedEntry(state)).toEqual({
      sharedTrail: [{ token: "home-link", name: "Home", index: 2 }],
      sharedLook: {
        left: 10,
        top: -4,
        zoom: 0.8,
        selected: "idea",
        collapsed: ["branch"],
      },
    });
  });

  test("starts without a trail when the entry has none", () => {
    for (const state of [undefined, null, "text", 4, {}, { __TSR_index: 0 }])
      expect(readSharedEntry(state)).toEqual({
        sharedTrail: [],
        sharedLook: undefined,
      });
  });

  test("drops what does not read, keeping the rest", () => {
    expect(
      readSharedEntry({
        sharedTrail: [{ token: "", name: "Home", index: 1 }],
        sharedLook: { left: 0, top: 0, zoom: 1, collapsed: ["a"] },
      }),
    ).toEqual({
      sharedTrail: [],
      sharedLook: { left: 0, top: 0, zoom: 1, collapsed: ["a"] },
    });
    expect(
      readSharedEntry({
        sharedTrail: [{ token: "home-link", name: "Home", index: 1 }],
        sharedLook: { left: "far", top: 0, zoom: 0, collapsed: [] },
      }),
    ).toEqual({
      sharedTrail: [{ token: "home-link", name: "Home", index: 1 }],
      sharedLook: undefined,
    });
  });
});
