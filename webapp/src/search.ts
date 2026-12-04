import type { MindMapNode } from "./mind-map";

export interface SearchResult {
  id: string;
  text: string;
  // Ancestor texts from the root down to the parent.
  path: string[];
  // Character range of the first match within `text`, absent when only the
  // linked map's name matched.
  match?: [number, number];
  // A map idea found by the name of the map it stands for, with the range of
  // the match within that name.
  map?: { name: string; match: [number, number] };
}

// Case- and accent-insensitive, one UTF-16 unit per input unit so match
// offsets index the original text.
function fold(text: string) {
  return Array.from(text, (character) =>
    character
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .padEnd(character.length, " ")
      .slice(0, character.length),
  ).join("");
}

// Where `needle` first occurs in `value`, and whether that is a word's start.
function find(value: string, needle: string) {
  const folded = fold(value);
  const index = folded.indexOf(needle);
  if (index === -1) return undefined;
  return {
    match: [index, index + needle.length] as [number, number],
    wordStart: index === 0 || /[\s\p{P}]/u.test(folded[index - 1]),
  };
}

// Every node, including those inside folded branches, in reading order.
// Matches at the start of a word rank before matches inside a word. A map
// idea also matches by its linked map's name (`mapName`, when it is known),
// as its card shows that name too.
export function searchNodes(
  roots: readonly MindMapNode[],
  text: (id: string) => string,
  query: string,
  limit = 50,
  mapName: (id: string) => string | undefined = () => undefined,
): SearchResult[] {
  const needle = fold(query.trim());
  if (!needle) return [];
  const starts: SearchResult[] = [];
  const inside: SearchResult[] = [];
  const visit = (nodes: readonly MindMapNode[], path: string[]) => {
    for (const node of nodes) {
      const value = text(node.id);
      const add = (wordStart: boolean, found: Partial<SearchResult>) =>
        (wordStart ? starts : inside).push({
          id: node.id,
          text: value,
          path,
          ...found,
        });
      const found = find(value, needle);
      const name = found ? undefined : mapName(node.id);
      const byMap = name === undefined ? undefined : find(name, needle);
      if (found) add(found.wordStart, { match: found.match });
      else if (name !== undefined && byMap)
        add(byMap.wordStart, { map: { name, match: byMap.match } });
      visit(node.next ?? [], [...path, value.trim() || "New idea"]);
    }
  };
  visit(roots, []);
  return [...starts, ...inside].slice(0, limit);
}
