import { For, Match, Show, Switch } from "solid-js";
import { LockIcon } from "./icons";
import type { DocumentView } from "./project-document";

// How an idea that links to another map shows that map. `ready` has its name
// and shape; `private` is a map a share link may not show; `missing` is a map
// that was deleted or is not on this device or account. `loading` stands in until it is read.
export type MapIdeaLook =
  | { kind: "ready"; name: string; shape?: MapShape }
  | { kind: "loading" }
  | { kind: "private" }
  | { kind: "missing" };

// The line under a map idea's text: the linked map's name, unless the text
// already says it.
export function mapIdeaSubtitle(look: MapIdeaLook, text: string) {
  switch (look.kind) {
    case "ready":
      return look.name.trim().toLocaleLowerCase() ===
        text.trim().toLocaleLowerCase()
        ? undefined
        : look.name;
    case "private":
      return "Private map";
    case "missing":
      return "Map not found";
    case "loading":
      return undefined;
  }
}

// What a screen reader hears after a map idea's text: that it is one, and
// its map's name where the text doesn't say it.
export function mapIdeaCue(look: MapIdeaLook, text: string) {
  const subtitle = mapIdeaSubtitle(look, text);
  return look.kind === "ready" && subtitle
    ? `, map: ${subtitle}`
    : subtitle
      ? `, ${subtitle.toLocaleLowerCase()}`
      : ", map";
}

// The outline of a map, small enough to draw on an idea: its central idea and
// the lengths of the first ideas under it. A map idea shows the map it
// stands for this way, so two templates can be told apart at a glance.
export interface MapShape {
  // Relative lengths of the first ideas under the central one, from 0 to 1.
  branches: number[];
}

// Drawn ideas past this many would be too thin to see.
const MAX_BRANCHES = 5;

export function mapShape(view: DocumentView): MapShape {
  const root = view.nodes.find((node) => node.id === view.roots[0]);
  const children = (root?.children ?? [])
    .slice(0, MAX_BRANCHES)
    .map((id) => view.nodes.find((node) => node.id === id));
  return {
    branches: children.map((child) =>
      // Longer text draws a longer bar, within a range that stays readable.
      Math.min(1, 0.45 + [...(child?.text ?? "")].length / 40),
    ),
  };
}

// The view box the drawing is laid out in.
const WIDTH = 52;
const HEIGHT = 38;
const ROOT = { x: 3, y: 15, width: 13, height: 8 };
const SPINE = 22;
const BRANCH_X = 28;
const BAR = 6;

// A map's shape in ink: the central idea as a solid block, the first ideas as
// lighter bars on a spine. With no ideas yet, a dashed slot shows where
// they will go. Decorative: the idea's text says which map it is.
export function MapThumb(props: { shape?: MapShape; class?: string }) {
  const branches = () => props.shape?.branches ?? [];
  const rows = () => {
    const count = branches().length;
    if (!count) return [];
    const step = count > 1 ? (HEIGHT - 4 - BAR) / (count - 1) : 0;
    const top = count > 1 ? 2 : (HEIGHT - BAR) / 2;
    return branches().map((length, index) => ({
      y: top + index * step,
      width: Math.round((WIDTH - BRANCH_X - 2) * length),
    }));
  };
  const spine = () => {
    const all = rows();
    if (!all.length) return "";
    const first = all[0].y + BAR / 2;
    const last = all[all.length - 1].y + BAR / 2;
    const middle = ROOT.y + ROOT.height / 2;
    const arms = all
      .map((row) => `M${SPINE} ${row.y + BAR / 2} H${BRANCH_X}`)
      .join(" ");
    return `M${ROOT.x + ROOT.width} ${middle} H${SPINE} M${SPINE} ${Math.min(first, middle)} V${Math.max(last, middle)} ${arms}`;
  };
  return (
    <svg
      class={`map-thumb ${props.class ?? ""}`}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
    >
      <rect
        x={ROOT.x}
        y={ROOT.y}
        width={ROOT.width}
        height={ROOT.height}
        rx="1"
        fill="currentColor"
      />
      <Show
        when={rows().length}
        fallback={
          <>
            <path
              d={`M${ROOT.x + ROOT.width} ${ROOT.y + ROOT.height / 2} H${SPINE}`}
              fill="none"
              stroke="currentColor"
              stroke-opacity="0.45"
              stroke-width="1.4"
            />
            <rect
              x={BRANCH_X - 1}
              y="9"
              width="20"
              height="20"
              rx="2"
              fill="none"
              stroke="currentColor"
              stroke-opacity="0.4"
              stroke-width="1.4"
              stroke-dasharray="3 2.5"
            />
          </>
        }
      >
        <path
          d={spine()}
          fill="none"
          stroke="currentColor"
          stroke-opacity="0.45"
          stroke-width="1.4"
        />
        <For each={rows()}>
          {(row) => (
            <rect
              x={BRANCH_X}
              y={row.y}
              width={row.width}
              height={BAR}
              rx="1"
              fill="currentColor"
              fill-opacity="0.38"
            />
          )}
        </For>
      </Show>
    </svg>
  );
}

// A made-up shape under the lock of a map a share link can't show, so no
// detail of the private map leaks.
const PRIVATE_SHAPE: MapShape = { branches: [0.7, 0.55] };

// A map whose shape wasn't read (one of many linked from a shared map, or a
// read that failed) shows a faint stand-in rather than the empty-map slot.
const UNKNOWN_SHAPE: MapShape = { branches: [0.6, 0.8, 0.5] };

// The thumbnail on a map idea, for each state of its link.
export function MapIdeaThumb(props: { look: MapIdeaLook }) {
  return (
    <span class="map-idea-thumb" data-kind={props.look.kind}>
      <Switch>
        <Match when={props.look.kind === "ready" && props.look}>
          {(look) => (
            <Show
              when={look().shape}
              fallback={
                <MapThumb shape={UNKNOWN_SHAPE} class="map-idea-thumb-veiled" />
              }
            >
              {(shape) => <MapThumb shape={shape()} />}
            </Show>
          )}
        </Match>
        <Match when={props.look.kind === "private"}>
          <MapThumb shape={PRIVATE_SHAPE} class="map-idea-thumb-veiled" />
          <LockIcon class="map-idea-lock" />
        </Match>
        <Match when={props.look.kind === "missing"}>
          <svg class="map-thumb" viewBox="0 0 52 38" aria-hidden="true">
            <rect
              x="3"
              y="15"
              width="13"
              height="8"
              rx="1"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-dasharray="3 2"
            />
            <path
              d="M16 19 H21 M31 12 L43 26 M43 12 L31 26"
              fill="none"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </svg>
        </Match>
      </Switch>
    </span>
  );
}
