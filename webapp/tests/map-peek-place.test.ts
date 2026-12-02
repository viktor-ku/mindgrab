import { expect, test } from "bun:test";
import { PEEK_HEIGHT, PEEK_WIDTH, placePeek } from "../src/map-peek-place";

const desktop = { width: 1440, height: 900 };
const rect = (left: number, top: number, width = 160, height = 48) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

test("opens to the right of the idea, centred on it", () => {
  expect(placePeek(rect(300, 400), desktop)).toEqual({
    kind: "card",
    left: 472,
    top: 424 - PEEK_HEIGHT / 2,
    width: PEEK_WIDTH,
    height: PEEK_HEIGHT,
  });
});

test("flips to the left when the right has no room", () => {
  const place = placePeek(rect(1200, 400), desktop);
  expect(place).toMatchObject({ kind: "card", left: 1200 - 12 - PEEK_WIDTH });
});

test("stays clear of the toolbars at the top and bottom", () => {
  expect(placePeek(rect(300, 10), desktop)).toMatchObject({ top: 72 });
  expect(placePeek(rect(300, 860), desktop)).toMatchObject({
    top: 900 - 72 - PEEK_HEIGHT,
  });
});

test("goes below a wide idea that leaves no room at either side", () => {
  const place = placePeek(rect(200, 100, 700), { width: 1000, height: 900 });
  expect(place).toMatchObject({ kind: "card", top: 160 });
  if (place.kind !== "card") throw new Error("Expected a card.");
  expect(place.left).toBeGreaterThanOrEqual(12);
  expect(place.left + place.width).toBeLessThanOrEqual(1000 - 12);
});

test("shrinks into a short window", () => {
  const place = placePeek(rect(100, 100), { width: 1000, height: 300 });
  expect(place).toMatchObject({ kind: "card", top: 12, height: 276 });
});

test("becomes a bottom sheet on phones", () => {
  expect(placePeek(rect(100, 300), { width: 390, height: 844 })).toEqual({
    kind: "sheet",
  });
});

test("stays inside the window when the idea is out past its edge", () => {
  const window = { width: 800, height: 900 };
  const place = placePeek(rect(1200, 400), window);
  expect(place.kind).toBe("card");
  if (place.kind !== "card") return;
  expect(place.left).toBeGreaterThanOrEqual(12);
  expect(place.left + place.width).toBeLessThanOrEqual(window.width - 12);
});
