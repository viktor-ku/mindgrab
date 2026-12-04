import { relinkMaps } from "./anonymous-claims";
import type { DocumentView } from "./project-document";
import type { ProjectRepository } from "./project-repository";

// Backups name their map's id, and an import keeps it while it is free, so
// links between imported maps still lead somewhere. One whose id is taken
// elsewhere, by another account or by another of the account's cloud maps,
// takes a fresh one, and the repository remembers which (see
// `ProjectRepository.importedAs`). These keep the links to the old id
// leading to the new one, whichever map was imported first.

// Whether a map imported under a new id is still here: once it is deleted,
// the links to its old id are left to whatever comes under that id next.
async function stillHere(repository: ProjectRepository, id: string) {
  return !(await repository.isDeleted(id)) && (await repository.hasProject(id));
}

// The ids imported maps gave way, with the ids they took, for those no map
// here has and whose new map is still here: a link to a map that is here
// leads there as it is.
export async function importReroutes(repository: ProjectRepository) {
  const moved = await repository.importedAs();
  for (const [original, id] of [...moved])
    if (
      (await repository.hasProject(original)) ||
      !(await stillHere(repository, id))
    )
      moved.delete(original);
  return moved;
}

// Whether `id` is a map here, or one imported here under another id and
// still here: a backup of it imports as a copy.
export async function importedHere(repository: ProjectRepository, id: string) {
  if (await repository.hasProject(id)) return true;
  const moved = (await repository.importedAs()).get(id);
  return !!moved && (await stillHere(repository, moved));
}

// Content about to be imported, its links following the maps that moved.
export function relinkContent(
  content: DocumentView,
  moved: ReadonlyMap<string, string>,
): DocumentView {
  if (!content.nodes.some((node) => node.map && moved.has(node.map)))
    return content;
  return {
    ...content,
    nodes: content.nodes.map((node) => {
      const map = node.map && moved.get(node.map);
      return map ? { ...node, map } : node;
    }),
  };
}

// Points the links in maps already here at the new ids, each as an edit that
// syncs like any other. Maps that link to none of them are only read.
export async function relinkImported(
  repository: ProjectRepository,
  moved: ReadonlyMap<string, string>,
) {
  if (!moved.size) return;
  for (const entry of await repository.list()) {
    const view = await repository.readView(entry.id);
    if (!view?.nodes.some((node) => node.map && moved.has(node.map))) continue;
    const handle = await repository.open(entry.id, { remember: false });
    try {
      if (relinkMaps(handle.doc, moved)) await handle.flush();
    } finally {
      await handle.close();
    }
  }
}
