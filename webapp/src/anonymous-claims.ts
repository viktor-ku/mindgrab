import { LoroApi, SyncError } from "./loro-api";
import {
  isPristineSeed,
  ORIGIN,
  projectForest,
  readProject,
  setNodeMap,
} from "./project-document";
import type { ProjectDocument } from "./project-document";
import { copyMapPreferences, resolvePreferences } from "./preferences";
import { accountNamespace, ANONYMOUS_NAMESPACE } from "./project-repository";
import type {
  CatalogEntry,
  ProjectHandle,
  ProjectRepository,
} from "./project-repository";

// The map the user is looking at. The caller decides whether it migrates
// (a pristine seed is skipped while the account may already have maps); a
// complete marker keeps it listed until that tab has swapped to the copy.
export interface OpenCandidate {
  id: string;
  include: boolean;
}

export interface OpenClaim extends OpenCandidate {
  // Awaited after the copy is released and before the source marker completes,
  // inside the per-project lock, so the tab can swap to the copy without ever
  // stranding edits: a throw leaves the marker pending and the next run
  // re-copies the whole snapshot.
  beforeComplete: (sourceId: string, targetId: string) => Promise<void>;
}

// Whether a map is an untouched seed, and the maps its ideas link to. A map
// that cannot be read is not known to be empty, so it stays a candidate.
async function inspect(
  source: ProjectRepository,
  id: string,
  { seed = true } = {},
) {
  try {
    const handle = await source.open(id, { remember: false });
    try {
      const state = readProject(handle.doc);
      if (state.status !== "ready") return { pristine: false, links: [] };
      const links = state.view.nodes.flatMap((node) =>
        node.map ? [node.map] : [],
      );
      if (!seed) return { pristine: false, links };
      // Read after the document: adopting an older map's preferences in
      // another tab stores them before the document forgets its own copy.
      const own = (await source.preferences.levels(id)).map;
      return {
        pristine: isPristineSeed(
          projectForest(state.view),
          state.view.name,
          Object.keys(own).length > 0 || !!state.view.legacy,
        ),
        links,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return { pristine: false, links: [] };
  }
}

// Whether the migration still has something to copy for this entry.
export const waitingToCopy = (entry: CatalogEntry) =>
  !entry.claim || entry.claim.phase === "pending" || !!entry.claim.stale;

// Memory-only maps are left alone. Pending markers of any owner are intent
// and can be re-bound; complete markers of other owners are never touched,
// and an owner's own come back only for the open map or for edits made after
// the copy. Untouched seeds other than the open map are not worth copying,
// unless a map the account gets links to one: its link would lead nowhere.
export async function claimCandidates(
  source: ProjectRepository,
  ownerId: number,
  { open }: { open?: OpenCandidate } = {},
) {
  const entries = await source.list({ includeClaims: true });
  const candidates = new Set<CatalogEntry>();
  // The untouched seeds left behind for now, by id.
  const seeds = new Map<string, CatalogEntry>();
  // Maps the account has or gets, whose links have not been read yet.
  const unread: CatalogEntry[] = [];
  const linked = new Set<string>();
  for (const entry of entries) {
    if (entry.saving?.local === false) continue;
    if (entry.claim?.phase === "complete") {
      if (entry.claim.ownerId !== ownerId) continue;
      // Copied already: its links count even when it isn't copied again.
      unread.push(entry);
      if (entry.id === open?.id || entry.claim.stale) candidates.add(entry);
      continue;
    }
    if (entry.id === open?.id) {
      if (open.include) {
        candidates.add(entry);
        unread.push(entry);
      }
      // Left out as an untouched seed, unless a map the account gets links
      // to it.
      else seeds.set(entry.id, entry);
      continue;
    }
    if (entry.claim) {
      candidates.add(entry);
      unread.push(entry);
      continue;
    }
    const { pristine, links } = await inspect(source, entry.id);
    if (pristine) {
      seeds.set(entry.id, entry);
      continue;
    }
    for (const id of links) linked.add(id);
    candidates.add(entry);
  }
  // A seed links nothing, so one pass over the rest finds every seed needed.
  if (seeds.size)
    for (const entry of unread)
      for (const id of (await inspect(source, entry.id, { seed: false })).links)
        linked.add(id);
  for (const id of linked) {
    const seed = seeds.get(id);
    if (seed) candidates.add(seed);
  }
  // In catalog order, as before.
  return entries.filter((entry) => candidates.has(entry));
}

// A tab killed right after a keystroke saves the edit but never flags it.
// Opening a copied source re-checks its version against the marker, so one
// pass per page load finds those; the flagged maps then copy as usual.
export async function flagLateEdits(
  source: ProjectRepository,
  ownerId: number,
) {
  for (const entry of await source.list({ includeClaims: true })) {
    const { claim } = entry;
    if (claim?.phase !== "complete" || claim.ownerId !== ownerId) continue;
    if (claim.stale) continue;
    try {
      const handle = await source.open(entry.id, { remember: false });
      try {
        await handle.refreshMetadata();
      } finally {
        await handle.close();
      }
    } catch {
      // An unreadable source has no edits to find.
    }
  }
  return true;
}

// The maps an account's copies moved to new ids, because theirs was taken
// (see rerouteClaim): the id links still name, to the copy's. Only finished
// copies count, as a pending one may move again.
export function claimReroutes(
  entries: readonly CatalogEntry[],
  ownerId: number,
) {
  const moved = new Map<string, string>();
  for (const { id, claim } of entries)
    if (
      claim?.ownerId === ownerId &&
      claim.phase === "complete" &&
      claim.targetId !== id
    )
      moved.set(id, claim.targetId);
  return moved;
}

// Points a copy's map ideas at the new ids of the maps they link to, as one
// change that syncs like any edit. Whether anything changed; a second run
// finds nothing to change.
export function relinkMaps(
  doc: ProjectDocument,
  moved: ReadonlyMap<string, string>,
) {
  if (!moved.size) return false;
  const state = readProject(doc);
  if (state.status !== "ready") return false;
  const changes = state.view.nodes.flatMap((node) => {
    const map = node.map && moved.get(node.map);
    return map ? [{ id: node.id, map }] : [];
  });
  if (!changes.length) return false;
  doc.batch(() => {
    for (const { id, map } of changes) setNodeMap(doc, id, map);
  });
  return true;
}

const CONFLICT_ATTEMPTS = 5;

// The source marker commits before copying or registration. Targets remain
// hidden from cloud/background workers until their local copy and registration
// have committed. Every retry merges the exact Loro snapshot history.
export async function claimAnonymousProjects(
  source: ProjectRepository,
  destination: ProjectRepository,
  ownerId: number,
  signal: AbortSignal,
  api = new LoroApi(undefined, undefined, ownerId),
  {
    open,
    onHeld,
  }: {
    open?: OpenClaim;
    // A map the account has already, from another device, was copied under
    // a new id: its name, to say why the account now has two.
    onHeld?: (name: string) => void;
  } = {},
) {
  if (
    source.scope.namespace !== ANONYMOUS_NAMESPACE ||
    destination.scope.namespace !== accountNamespace(ownerId) ||
    source.scope.deployment !== destination.scope.deployment
  )
    throw new Error("Invalid anonymous project destination.");
  const claimed: string[] = [];
  // The maps the account keeps in the cloud, read once per run. Registering
  // one of their ids would succeed, as it is the account's own, and the copy
  // would merge into that map; such an id is taken like another account's.
  let inCloud: Promise<Set<string>> | undefined;
  const keptOut = async (id: string) =>
    Object.keys((await destination.preferences.levels(id)).map).length > 0;
  // The account keeps the id out of the cloud, as with all its maps kept out:
  // another device may hold a map under it that the cloud never saw, which a
  // copy going to the cloud would merge with.
  const unseen = async (id: string) =>
    !resolvePreferences(await destination.preferences.levels(id)).saveInCloud;
  const cloudHas = async (id: string) => {
    inCloud ??= api
      .list(signal)
      .then((projects) => new Set(projects.map((p) => p.projectId)));
    try {
      return (await inCloud).has(id);
    } catch (error) {
      inCloud = undefined;
      throw error;
    }
  };
  // The finished copies' new ids, and `moving`'s, about to finish.
  const reroutes = async (moving?: { id: string; targetId: string }) => {
    const moved = claimReroutes(
      await source.list({ includeClaims: true }),
      ownerId,
    );
    if (moving && moving.targetId !== moving.id)
      moved.set(moving.id, moving.targetId);
    return moved;
  };
  // A map copied under a new id leaves the links to it in the account's other
  // copies naming its old one, which leads nowhere or to another map. Every
  // finished copy the account still has is pointed at the new ids.
  const relinkCopies = async (moved: ReadonlyMap<string, string>) => {
    if (!moved.size) return;
    const kept = new Set((await destination.list()).map((entry) => entry.id));
    for (const { claim } of await source.list({ includeClaims: true })) {
      if (claim?.ownerId !== ownerId || claim.phase !== "complete") continue;
      if (!kept.has(claim.targetId)) continue;
      signal.throwIfAborted();
      const target = await destination.open(claim.targetId, {
        remember: false,
      });
      try {
        if (relinkMaps(target.doc, moved)) await target.flush();
      } finally {
        await target.close();
      }
    }
  };
  // Picks up anything typed since the last copy and records what the copy now
  // holds. An edit racing this is flagged stale by the final metadata refresh.
  // The copy's own links follow the maps copied under new ids.
  const seal = async (
    original: ProjectHandle,
    target: ProjectHandle,
    targetId: string,
  ) => {
    const moved = await reroutes({ id: original.id, targetId });
    const version = original.doc.version();
    target.doc.merge(original.doc.snapshot(), ORIGIN.import);
    relinkMaps(target.doc, moved);
    await target.flush();
    await source.completeClaim(original.id, ownerId, targetId, version);
    await original.refreshMetadata();
  };
  const copyLateEdits = async (id: string, targetId: string) => {
    const original = await source.open(id, { remember: false });
    try {
      signal.throwIfAborted();
      const target = await destination.open(targetId, { remember: false });
      try {
        await seal(original, target, targetId);
      } finally {
        await target.close();
      }
    } finally {
      await original.close();
    }
  };
  const copy = async (entry: CatalogEntry) => {
    signal.throwIfAborted();
    let marker = await source.beginClaim(entry.id, ownerId);
    if (!marker) return;
    if (marker.phase === "complete") {
      if (marker.ownerId !== ownerId) return;
      // Late edits reach the copy first: the swap below may wait a long time
      // for a pause in typing.
      if (marker.stale) await copyLateEdits(entry.id, marker.targetId);
      // Another tab finished this map; this tab still has to swap to the copy.
      if (entry.id === open?.id)
        await open.beforeComplete(entry.id, marker.targetId);
      return;
    }
    if (marker.ownerId !== ownerId) {
      marker = await source.rebindClaim(entry.id, ownerId);
      if (!marker || marker.ownerId !== ownerId) return;
    }
    const original = await source.open(entry.id, { remember: false });
    // Whether its id gave way to one of the account's maps.
    let held = false;
    try {
      await original.flush();
      signal.throwIfAborted();
      for (let attempt = 0; attempt < CONFLICT_ATTEMPTS; attempt++) {
        signal.throwIfAborted();
        const targetId = marker.targetId;
        // Recover an orphaned document before deciding this UUID is free.
        const claimSource = `${source.names.catalog}/${entry.id}`;
        const ours = (await destination.list({ includeClaims: true })).some(
          (held) => held.id === targetId && held.claimSource === claimSource,
        );
        signal.throwIfAborted();
        // A copy this claim made already, cut short, is taken up again.
        // The account's map under this id may be kept out of the cloud on
        // another device: its own preferences say it is there.
        const inAccount =
          !ours && ((await cloudHas(targetId)) || (await keptOut(targetId)));
        held ||= inAccount;
        // So a map bound for the cloud takes a fresh id in place of its own,
        // which a backup may have brought from such a device. A fresh id is
        // the claim's own, and needs no such care.
        const mayBeHeld =
          !ours &&
          targetId === entry.id &&
          original.saving.cloud &&
          (await unseen(targetId));
        if (
          inAccount ||
          mayBeHeld ||
          !(await destination.reserveClaim(
            targetId,
            entry.name,
            claimSource,
            entry.createdAt,
          ))
        ) {
          marker = await source.rerouteClaim(entry.id, ownerId, targetId);
          if (!marker || marker.ownerId !== ownerId) return;
          continue;
        }
        const target = await destination.open(targetId, { remember: false });
        // Set when the cloud refuses this id: the copy under it goes.
        let refused = false;
        try {
          signal.throwIfAborted();
          target.doc.merge(original.doc.snapshot(), ORIGIN.import);
          await target.flush();
          signal.throwIfAborted();
          await target.refreshMetadata();
          const view = await source.preference(`project/${entry.id}/view`);
          signal.throwIfAborted();
          if (view !== undefined)
            await destination.setPreference(`project/${targetId}/view`, view);
          signal.throwIfAborted();
          // A cloud-off map migrates locally only: the copy keeps cloud saving
          // off, so sync never uploads it. A cloud-on map is
          // registered before release, so a UUID owned elsewhere is rerouted
          // before the copy can appear in Load.
          if (original.saving.cloud && target.saving.cloud) {
            try {
              await destination.markCloudAttempted(targetId);
              // A copy kept in the cloud unlike the account's other maps
              // says so before it appears there: the account's other devices
              // would otherwise take it for one to keep out, and delete it.
              if (
                (await destination.preferences.levels(targetId)).map
                  .saveInCloud !== undefined
              )
                await destination.preferences.sync(api, signal);
              await api.register(targetId, signal, {
                fresh: true,
                createdAt: entry.createdAt,
              });
            } catch (error) {
              signal.throwIfAborted();
              if (
                error instanceof SyncError &&
                error.code === "project_id_conflict"
              ) {
                refused = true;
                marker = await source.rerouteClaim(entry.id, ownerId, targetId);
                if (!marker || marker.ownerId !== ownerId) return;
                continue;
              }
              throw error;
            }
            signal.throwIfAborted();
            await destination.markRegistered(targetId);
          }
          signal.throwIfAborted();
          // The copy belongs to the account, so what the map used, such as
          // its colors or staying out of the cloud, becomes the account's for
          // it, even where it came from the preferences for all maps here.
          // Only once its id is its own: the account's preferences under an
          // id the cloud refused are another device's map's, such as staying
          // out of the cloud.
          await copyMapPreferences(
            source.preferences,
            entry.id,
            destination.preferences,
            targetId,
          );
          signal.throwIfAborted();
          await destination.releaseClaim(targetId);
          // The other copies' links follow before this copy is marked
          // finished, so a run cut short here does it again.
          if (targetId !== entry.id)
            await relinkCopies(await reroutes({ id: entry.id, targetId }));
          if (entry.id === open?.id)
            await open.beforeComplete(entry.id, targetId);
          await seal(original, target, targetId);
          claimed.push(targetId);
          if (held && targetId !== entry.id) onHeld?.(entry.name);
          return;
        } finally {
          await target.close();
          if (refused)
            await destination
              .abandonClaim(targetId, claimSource)
              .catch(() => {});
        }
      }
      throw new Error(
        "Could not assign a project ID. Your local work is retained; retry adding it.",
      );
    } finally {
      await original.close();
    }
  };
  const claim = (entry: CatalogEntry) =>
    globalThis.navigator?.locks
      ? navigator.locks.request(
          `${source.names.catalog}/claim/${entry.id}`,
          { signal },
          () => copy(entry),
        )
      : copy(entry);
  const candidates = await claimCandidates(source, ownerId, { open });
  const active = candidates.find((entry) => entry.id === open?.id);
  // One map that cannot be copied must not hold back the rest. The failure
  // still surfaces after them, so the run is retried.
  const failures: unknown[] = [];
  // The open map's claim waits for the user to pause typing, so it runs
  // beside the others instead of delaying them.
  const results = await Promise.allSettled([
    active ? claim(active) : undefined,
    (async () => {
      for (const entry of candidates) {
        if (entry === active) continue;
        signal.throwIfAborted();
        await claim(entry).catch((error: unknown) => {
          if (
            signal.aborted ||
            (error instanceof SyncError && error.kind === "auth")
          )
            throw error;
          failures.push(error);
        });
      }
    })(),
  ]);
  // Copies finished side by side may each have missed the other's new id.
  if (claimed.length) await relinkCopies(await reroutes());
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
  if (failures.length) throw failures[0];
  return claimed;
}
