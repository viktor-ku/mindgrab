import type { NodeSize } from "./mind-map";
import { NODE_MIN_HEIGHT } from "./mind-map";

// Large maps mount only the ideas in view, yet layout needs every idea's
// size. Ideas off screen are measured here from markup that sizes as their
// card does, many in one layout; ideas on screen report their own size.

// The classes that decide an idea's size, shared with the Node component so
// what is measured here is what is drawn there.
export const IDEA_CLASS = {
  node: "map-node absolute w-max leading-6",
  plain: "max-w-56",
  map: "max-w-72 map-idea",
  root: "map-node-root",
  card: "map-node-card relative flex items-center gap-2 box-border border",
  text: "min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere text-left",
  collapse:
    "rounded-md border border-current/15 bg-current/8 px-1.5 text-[10px] leading-4 font-semibold whitespace-nowrap",
} as const;

// What an idea's size depends on.
export interface IdeaShape {
  // As drawn: "New idea" for an empty one.
  text: string;
  root: boolean;
  note: boolean;
  // How many ideas a folded idea hides; undefined when it isn't folded.
  collapsed?: number;
  // For a map idea: how its map shows, and the map's name under its text.
  map?: { kind: string; subtitle?: string };
}

export const ideaKey = (shape: IdeaShape) =>
  [
    shape.root ? 1 : 0,
    shape.note ? 1 : 0,
    shape.collapsed ?? "",
    shape.map ? `${shape.map.kind}:${shape.map.subtitle ?? ""}` : "",
    shape.text,
  ].join("\u0000");

export const collapsedLabel = (count: number) =>
  `+${count} ${count === 1 ? "idea" : "ideas"}`;

function card(shape: IdeaShape) {
  const node = document.createElement("div");
  node.className = `${IDEA_CLASS.node} ${shape.map ? IDEA_CLASS.map : IDEA_CLASS.plain}${shape.root ? ` ${IDEA_CLASS.root}` : ""}`;
  const body = document.createElement("div");
  body.className = IDEA_CLASS.card;
  body.style.minHeight = `${NODE_MIN_HEIGHT}px`;
  // Buttons, as on the canvas, so browser styles for them apply here too.
  const text = document.createElement("button");
  text.className = IDEA_CLASS.text;
  if (shape.map) {
    const label = document.createElement("span");
    label.className = "map-idea-label";
    const title = document.createElement("span");
    title.dataset.ideaText = "";
    title.textContent = shape.text;
    label.append(title);
    if (shape.map.subtitle) {
      const subtitle = document.createElement("small");
      subtitle.className = "map-idea-subtitle";
      subtitle.textContent = shape.map.subtitle;
      label.append(subtitle);
    }
    text.append(label);
  } else text.textContent = shape.text;
  body.append(text);
  if (shape.note) {
    const badge = document.createElement("span");
    badge.className = "note-badge";
    body.append(badge);
  }
  if (shape.collapsed !== undefined) {
    const collapse = document.createElement("button");
    collapse.className = IDEA_CLASS.collapse;
    collapse.textContent = collapsedLabel(shape.collapsed);
    body.append(collapse);
  }
  if (shape.map) {
    const thumb = document.createElement("span");
    thumb.className = "map-idea-thumb";
    body.append(thumb);
  }
  node.append(body);
  return node;
}

// The sizes of `shapes`, in order, laid out together inside `host`: one
// layout for all of them, however many there are.
export function measureIdeas(
  host: HTMLElement,
  shapes: readonly IdeaShape[],
): NodeSize[] {
  if (!shapes.length) return [];
  const cards = shapes.map(card);
  host.replaceChildren(...cards);
  // Layout sizes are in canvas units, as a ResizeObserver reports them;
  // offsetWidth would round them.
  const sizes = cards.map((node) => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  });
  host.replaceChildren();
  return sizes;
}
