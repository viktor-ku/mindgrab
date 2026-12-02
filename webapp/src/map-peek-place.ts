// Where a peek into a linked map opens: a card beside the map idea it shows,
// or a sheet along the bottom of a phone.

export const PEEK_WIDTH = 420;
export const PEEK_HEIGHT = 340;
// Narrower than this, the peek is a bottom sheet.
export const PEEK_SHEET_BELOW = 640;
// Between the card and the idea it shows.
const GAP = 12;
// From the window's sides.
const EDGE = 12;
// Room kept above and below for the map's toolbars, while there is enough.
const BARS = 72;

export type PeekPlace =
  | { kind: "card"; left: number; top: number; width: number; height: number }
  | { kind: "sheet" };

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

// To the idea's right if it fits, else its left, else below or above it, and
// as a last resort over it. Always inside the window.
export function placePeek(
  anchor: Rect,
  window: { width: number; height: number },
): PeekPlace {
  if (window.width < PEEK_SHEET_BELOW) return { kind: "sheet" };
  const tall = window.height - 2 * BARS >= PEEK_HEIGHT;
  const roomTop = tall ? BARS : EDGE;
  const roomBottom = window.height - (tall ? BARS : EDGE);
  const width = Math.min(PEEK_WIDTH, window.width - 2 * EDGE);
  const height = Math.max(0, Math.min(PEEK_HEIGHT, roomBottom - roomTop));
  // Kept inside the window, also for an idea out past its edge.
  const card = (left: number, top: number): PeekPlace => ({
    kind: "card",
    left: Math.round(clamp(left, EDGE, window.width - EDGE - width)),
    top: Math.round(clamp(top, roomTop, roomBottom - height)),
    width,
    height,
  });
  const besideTop = clamp(
    (anchor.top + anchor.bottom) / 2 - height / 2,
    roomTop,
    roomBottom - height,
  );
  if (anchor.right + GAP + width <= window.width - EDGE)
    return card(anchor.right + GAP, besideTop);
  if (anchor.left - GAP - width >= EDGE)
    return card(anchor.left - GAP - width, besideTop);
  const left = clamp(
    (anchor.left + anchor.right) / 2 - width / 2,
    EDGE,
    window.width - EDGE - width,
  );
  if (anchor.bottom + GAP + height <= roomBottom)
    return card(left, anchor.bottom + GAP);
  if (anchor.top - GAP - height >= roomTop)
    return card(left, anchor.top - GAP - height);
  return card(left, besideTop);
}
