import type { MapShape } from "./map-thumb";
import { LIMITS } from "./project-document";

// A map the link picker offers: another map an idea can stand for.
export interface LinkMapChoice {
  id: string;
  name: string;
  shape?: MapShape;
  // How many maps already link to it.
  usedIn: number;
  // When it was made (ISO), to tell apart maps of the same name.
  createdAt?: string;
}

// How the picked map joins the idea: linked, so the idea follows the map, or
// copied in as the idea's children.
export type LinkMapMode = "link" | "copy";

// A row of the picker: a map to pick, a new map named after the filter, or
// the open map, which the filter names but an idea in it can't link to.
export type LinkMapRow =
  | { kind: "map"; map: LinkMapChoice }
  | { kind: "new"; name: string }
  | { kind: "open"; name: string };

// Whether a row can be highlighted and taken.
export const choosable = (row: LinkMapRow) => row.kind !== "open";

const fold = (text: string) => text.trim().toLocaleLowerCase();

const byName = (a: LinkMapChoice, b: LinkMapChoice) =>
  a.name.localeCompare(b.name, undefined, {
    sensitivity: "base",
    numeric: true,
  }) || a.id.localeCompare(b.id);

// The maps whose names hold the query, ignoring case: names that start with it
// first, then names that hold it further in, each by name. An empty query
// keeps every map, by name.
export function filterMaps(
  maps: readonly LinkMapChoice[],
  query: string,
): LinkMapChoice[] {
  const wanted = fold(query);
  const ranked: { map: LinkMapChoice; rank: number }[] = [];
  for (const map of maps) {
    const at = fold(map.name).indexOf(wanted);
    if (at >= 0) ranked.push({ map, rank: at === 0 ? 0 : 1 });
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || byName(a.map, b.map))
    .map((entry) => entry.map);
}

// What the picker lists for a query: the matching maps and, when linking, a
// new map named after the query, unless the query is empty or already names
// a map. A query that names the open map (`open`; `maps` leaves it out)
// lists that map first, as one that can't be chosen, and offers no new map.
export function linkMapRows(
  maps: readonly LinkMapChoice[],
  query: string,
  mode: LinkMapMode,
  open?: string,
): LinkMapRow[] {
  const name = query.trim();
  const names = (other: string) => !!name && fold(other) === fold(name);
  const isOpen = open !== undefined && names(open);
  const rows: LinkMapRow[] = isOpen ? [{ kind: "open", name: open }] : [];
  for (const map of filterMaps(maps, query)) rows.push({ kind: "map", map });
  if (
    mode === "link" &&
    name &&
    !isOpen &&
    !maps.some((map) => names(map.name))
  )
    rows.push({ kind: "new", name });
  return rows;
}

// The line under a map's name, or nothing for a map no other map uses.
export function usedInLabel(count: number) {
  if (count <= 0) return undefined;
  return `Used in ${count} ${count === 1 ? "map" : "maps"}`;
}

const MADE = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
// For twins made within the same minute, as a backup re-imported at once.
const MADE_EXACTLY = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});
const madeAt = (map: Dated) =>
  map.createdAt && !Number.isNaN(Date.parse(map.createdAt))
    ? new Date(map.createdAt)
    : undefined;

type Dated = { id: string; name: string; createdAt?: string };

// When a map was made, for telling it from others of the same name (a
// copy, or a re-imported backup): to the minute, to the second for twins
// made within the same minute, with the start of the id for the same second.
// Nothing for a map no other shares its name with.
export function twinLabel(map: Dated, maps: readonly Dated[]) {
  const name = map.name.trim().toLocaleLowerCase();
  const twins = maps.filter(
    (other) =>
      other.id !== map.id && other.name.trim().toLocaleLowerCase() === name,
  );
  const date = madeAt(map);
  if (!twins.length || !date) return undefined;
  const label = MADE.format(date);
  const exact = MADE_EXACTLY.format(date);
  const close = twins.some((twin) => {
    const other = madeAt(twin);
    return other && MADE.format(other) === label;
  });
  const same = twins.some((twin) => {
    const other = madeAt(twin);
    return other && MADE_EXACTLY.format(other) === exact;
  });
  return `Made ${close ? exact : label}${same ? ` · id ${map.id.slice(0, 6)}` : ""}`;
}

// The line under a map in the picker: when it was made, if another map
// shares its name, and how many maps use it.
export function mapChoiceDetail(
  map: LinkMapChoice,
  maps: readonly LinkMapChoice[],
) {
  const made = twinLabel(map, maps);
  return (
    [made, usedInLabel(map.usedIn)].filter(Boolean).join(" · ") || undefined
  );
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Text cut to at most `length` UTF-16 units with an ellipsis, between whole
// characters.
export function truncate(text: string, length: number) {
  if (text.length <= length) return text;
  let cut = "";
  for (const { segment } of graphemes.segment(text)) {
    if (cut.length + segment.length > length - 1) break;
    cut += segment;
  }
  return `${cut.trimEnd()}…`;
}

// A map name within the bytes a name may take, cut at a word where one is
// near, not in the middle of one.
export function clipName(text: string, bytes = LIMITS.nameBytes) {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= bytes) return text;
  let cut = "";
  let used = 0;
  // Whole characters, so an emoji made of several code points stays whole.
  for (const { segment } of graphemes.segment(text)) {
    used += encoder.encode(segment).length;
    if (used > bytes) break;
    cut += segment;
  }
  const space = cut.search(/\s\S*$/);
  return (space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd();
}
