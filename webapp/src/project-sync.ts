import { QueryObserver } from "@tanstack/solid-query";
import type { QueryClient } from "@tanstack/solid-query";
import { backendEndpoint } from "./backend";
import { LoroApi, decodeBase64, SyncError } from "./loro-api";
import type { CloudSnapshot } from "./loro-api";
import {
  isProjectId,
  ORIGIN,
  openProjectDocument,
  projectName,
} from "./project-document";
import type { ProjectDocument } from "./project-document";
import type {
  CloudMarker,
  ProjectHandle,
  ProjectRepository,
} from "./project-repository";
import { saveRetryDelay } from "./query-client";

export type CloudStatus =
  | { status: "saving" | "saved" | "offline" | "disabled" | "deleting" }
  | { status: "retrying" | "auth" | "blocked"; message: string };
export interface SyncProvider {
  connect(): void;
  disconnect(): void;
  destroy(): void;
  // `revision` is the cloud revision the notification names, when it names one.
  on(
    name: "sync",
    listener: (synced: boolean, revision?: string) => void,
  ): void;
  on(
    name: "connection-close",
    listener: (event: CloseEvent | null) => void,
  ): void;
}
function notifiedRevision(message: unknown) {
  try {
    const revision: unknown = JSON.parse(String(message))?.revision;
    return typeof revision === "string" ? revision : undefined;
  } catch {
    return undefined;
  }
}
// Sockets carry commit notifications only. Every document merge goes through
// the authenticated, transactional HTTP API and the same shared Rust core.
export function websocketProvider(
  id: string,
  _doc: ProjectDocument,
  ownerId?: number,
): SyncProvider {
  let socket: WebSocket | undefined;
  let destroyed = false;
  const listeners = new Map<string, (...event: never[]) => void>();
  return {
    connect() {
      if (destroyed || (socket && socket.readyState < WebSocket.CLOSING))
        return;
      const url = new URL(backendEndpoint(`/ws/project/${id}`));
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("ownerId", String(ownerId));
      const current = new WebSocket(url);
      socket = current;
      current.onmessage = ({ data }) => {
        if (socket === current)
          listeners.get("sync")?.(
            true as never,
            notifiedRevision(data) as never,
          );
      };
      current.onclose = (event) => {
        if (socket === current) {
          socket = undefined;
          listeners.get("connection-close")?.(event as never);
        }
      };
    },
    disconnect() {
      const current = socket;
      socket = undefined;
      current?.close();
    },
    destroy() {
      destroyed = true;
      this.disconnect();
      listeners.clear();
    },
    on(name: string, listener: (...event: never[]) => void) {
      listeners.set(name, listener);
    },
  };
}
// The version and head of a committed cloud snapshot, or undefined while the
// cloud has none.
function committedVersion(id: string, snapshot: Uint8Array) {
  if (!snapshot.length) return undefined;
  const remote = openProjectDocument(id, [snapshot]);
  try {
    return { version: remote.native().version(), head: remote.head() };
  } finally {
    remote.destroy();
  }
}
// Whether `data`, the cloud's copy of the document's map, is a different map
// under the same id: a history of its own, made by none of the peers that
// made this one. A backup imports as new changes, so a backup of a map that
// never reached the cloud, imported on another device and saved to the cloud
// from there, is one. The cloud refuses to save such a map into another
// ("unrelated_history"), for a device that read the copy before it was there.
function foreignCopy(doc: ProjectDocument, data: Uint8Array) {
  return doc.ready && !!data.length && doc.native().unrelated(data);
}
// Thrown when the cloud copy is another map; see `foreignCopy`.
class ForeignCopy extends Error {}
// Whether the document holds anything the cloud copy at `committed` lacks.
function unsaved(doc: ProjectDocument, committed?: Uint8Array) {
  return doc.ready && (!committed || committed.join(",") !== doc.version());
}
// What the cloud copy lacks: the whole document while the cloud has none, and
// afterwards only the changes made since `committed`, never the complete
// history again.
export function pendingUpload(doc: ProjectDocument, committed?: Uint8Array) {
  if (!unsaved(doc, committed)) return undefined;
  return committed ? doc.updatesSince(committed) : doc.snapshot();
}
export interface SyncOptions {
  api?: LoroApi;
  provider?: (id: string, doc: ProjectDocument) => SyncProvider;
  // Syncs only on syncNow(): no retries, polling or focus/reconnect refetches.
  manual?: boolean;
  onStatus?: (status: CloudStatus) => void;
  // The revision a listing just reported for the map. A map whose marker
  // names it is not read before uploading.
  revision?: string;
  // The map was deleted on another device, and the changes made here that
  // the cloud never got are kept in a new map: the deleted map's name, and
  // the new map's. `foreign`: the map was not deleted, but another device
  // saved a different map under its id, and this device's map is kept in the
  // new map whole.
  onKept?: (
    name: string,
    kept: { id: string; name: string },
    foreign?: boolean,
  ) => void;
  // Whether something is being typed into the map that it does not hold
  // yet, such as a new name: a change of its own for `onKept`.
  drafting?: () => boolean;
}
const unavailable = () =>
  new SyncError("Cloud saving is unavailable. Retrying…");
const fenced = () => new DOMException("Disposed", "AbortError");

// One map's cloud work at a time across tabs: its syncs, and deleting its
// cloud copy.
function withCloudLock<T>(
  repository: ProjectRepository,
  id: string,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  return globalThis.navigator?.locks
    ? navigator.locks.request(
        `${repository.names.catalog}/cloud/${id}`,
        { signal },
        work,
      )
    : work();
}

// Deletes the cloud copies, share links with them, of the maps deleted on
// this device. Each waits for a sync of its map that is under way, and a
// sync waiting behind it finds the map deleted and saves nothing.
export async function deleteCloudCopies(
  repository: ProjectRepository,
  api: LoroApi,
  signal: AbortSignal,
) {
  for (const [id, mark] of await repository.deleted()) {
    if (!mark.cloud) continue;
    signal.throwIfAborted();
    await withCloudLock(repository, id, signal, async () => {
      await api.remove(id, signal);
      await repository.markCloudDeleted(id);
    });
  }
}

// One query per project lifetime. Query serializes runs, retries transient
// failures with backoff, pauses while offline, and refetches on focus,
// reconnect and a slow poll. Local edits join a running sync, which uploads
// until nothing is pending; socket notifications restart it.
export class ProjectSync {
  readonly handle: ProjectHandle;
  readonly repository: ProjectRepository;
  readonly api: LoroApi;
  readonly #options: SyncOptions;
  readonly #abort = new AbortController();
  readonly #queryKey: readonly string[];
  readonly #observer: QueryObserver<null, Error, null, null, readonly string[]>;
  #provider?: SyncProvider;
  #registered = false;
  #registrationChecked = false;
  #deleted = false;
  #registrationStarted = false;
  // What the server last said the cloud copy holds, and that as a version of
  // this document. Every sync asks again before choosing what to upload,
  // unless a listing just vouched for the marker, so a save whose
  // acknowledgement was lost is never sent a second time.
  #cloud?: CloudMarker;
  #committed?: Uint8Array;
  // The listing's revision for the map, for the first sync only: later ones
  // run after the listing has aged.
  #listed?: string;
  #paused = false;
  #authPaused = false;
  // Set when the socket said the map is unavailable and a read was forced;
  // cleared by the next notification, so a socket that keeps closing falls
  // back to reconnecting at most once a second.
  #forced = false;
  #status: CloudStatus = { status: "saving" };
  readonly #stopSaving: () => void;
  constructor(
    handle: ProjectHandle,
    repository: ProjectRepository,
    options: SyncOptions = {},
  ) {
    this.handle = handle;
    this.repository = repository;
    this.#options = options;
    this.#listed = options.revision;
    this.api =
      options.api ??
      new LoroApi(
        undefined,
        undefined,
        Number(repository.scope.namespace.replace("account-", "")),
      );
    this.#queryKey = [
      "cloud-sync",
      repository.names.catalog,
      handle.id,
      crypto.randomUUID(),
    ];
    this.#observer = new QueryObserver(
      this.api.queryClient,
      this.#queryOptions(),
    );
    this.#observer.subscribe(({ fetchStatus }) => {
      if (fetchStatus === "paused") this.#offline();
    });
    handle.doc.on("snapshot", this.#onSnapshot);
    this.#stopSaving = handle.onSaving(this.#onSaving);
  }
  get status() {
    return this.#status;
  }
  get destroyed() {
    return this.#abort.signal.aborted;
  }
  #queryOptions() {
    const manual = !!this.#options.manual;
    return {
      queryKey: this.#queryKey,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        this.#run(AbortSignal.any([this.#abort.signal, signal])),
      enabled: !manual && !this.#paused,
      networkMode: "online" as const,
      refetchInterval: 30_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: (_count: number, error: Error) =>
        !manual && error instanceof SyncError,
      retryDelay: saveRetryDelay,
      gcTime: 0,
    };
  }
  // Restart cancels an in-flight run; otherwise a request joins it.
  #trigger(restart: boolean) {
    if (this.destroyed || this.#paused || this.#options.manual) return;
    void this.#observer.refetch({ cancelRefetch: restart });
  }
  #alive(signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.#paused || !this.handle.saving.cloud) throw fenced();
  }
  #setStatus(status: CloudStatus) {
    if (!this.destroyed) {
      this.#status = status;
      this.#options.onStatus?.(status);
    }
  }
  #pause(status: CloudStatus & { message: string }) {
    this.#paused = true;
    this.#authPaused = status.status === "auth";
    this.#provider?.disconnect();
    this.#setStatus(status);
    this.#observer.setOptions(this.#queryOptions());
  }
  #onSnapshot = (_bytes: Uint8Array, origin: unknown) => {
    if (!this.handle.saving.cloud) return;
    if (origin === ORIGIN.remote || origin === this.#provider || this.#paused)
      return;
    this.#setStatus({ status: "saving" });
    this.#trigger(false);
  };
  // Turned off, the next run deletes the cloud copy; turned on again after
  // that, the map registers and uploads as a new one.
  #onSaving = () => {
    if (!this.handle.saving.cloud) {
      this.#provider?.destroy();
      this.#provider = undefined;
      this.#trigger(true);
      return;
    }
    if (this.#deleted) {
      this.#deleted = false;
      this.#registered = false;
      this.#cloud = undefined;
      this.#committed = undefined;
    }
    if (this.#paused) return;
    this.#setStatus({ status: "saving" });
    this.#trigger(false);
  };
  #offline() {
    this.#provider?.disconnect();
    this.#setStatus(
      this.handle.saving.cloud
        ? { status: "offline" }
        : this.#deleted
          ? { status: "disabled" }
          : {
              status: "retrying",
              message:
                "Cloud deletion pending. Reconnect to delete the existing cloud copy.",
            },
    );
  }
  pauseForAuth(message: string) {
    this.#pause({ status: "auth", message });
  }
  retry() {
    if (this.destroyed || this.#authPaused) return;
    this.#paused = false;
    this.#observer.setOptions(this.#queryOptions());
    this.#trigger(true);
  }
  async syncNow(): Promise<void> {
    if (this.destroyed || this.#paused) return;
    await this.#observer.refetch({ cancelRefetch: false });
  }
  async #run(signal: AbortSignal): Promise<null> {
    try {
      await withCloudLock(this.repository, this.handle.id, signal, async () => {
        try {
          await this.#sync(signal);
        } catch (error) {
          if (error instanceof ForeignCopy) return this.#foreign(signal);
          if (!(error instanceof SyncError && error.code === "project_deleted"))
            throw error;
          await this.#deletedElsewhere(signal);
        }
      });
    } catch (error) {
      if (signal.aborted || this.#paused) throw error;
      // Opting out fenced this run; the next one deletes the cloud copy.
      if (
        !this.handle.saving.cloud &&
        error instanceof DOMException &&
        error.name === "AbortError"
      )
        return this.#run(signal);
      const failure = error instanceof SyncError ? error : unavailable();
      if (failure.kind !== "retry") {
        this.#pause({ status: failure.kind, message: failure.message });
        return null;
      }
      this.#setStatus({
        status: "retrying",
        message: !this.handle.saving.cloud
          ? "Cloud deletion pending. Reconnect to finish deleting the cloud copy."
          : failure.message,
      });
      throw failure;
    }
    return null;
  }
  // The account deleted this map's cloud copy since this device registered
  // it, so it was deleted on another device: it is deleted here too, as a
  // delete here would, with no cloud copy left to delete. Unless it only
  // left the cloud, its cloud saving turned off on that device, which sends
  // that to the account before deleting the copy (see below): the account's
  // preferences, taken up first, then fence this run, and the next one
  // finds the map kept out of the cloud.
  // Changes made here that the cloud never got, such as ideas added offline
  // or text typed since, were not the other device's to delete: they are
  // kept in a new map beside it (see `ProjectRepository.keep`).
  async #deletedElsewhere(signal: AbortSignal) {
    await this.repository.preferences.sync(this.api, signal);
    this.#alive(signal);
    const { id, doc } = this.handle;
    const kept =
      unsaved(doc, this.#committed) || this.#options.drafting?.()
        ? await this.repository.keep(id, doc)
        : undefined;
    await this.repository.remove(id, { elsewhere: true, kept: kept?.id });
    this.#setStatus({ status: "disabled" });
    if (kept) this.#options.onKept?.(projectName(doc) ?? "", kept);
  }
  // Another device saved a different map under this map's id; see
  // `foreignCopy`. Merging the two would show every idea of both. This
  // device's map goes on, whole, in a new map beside it, and leaves the id to
  // the cloud's, which comes down with the next listing (see
  // `discoverProjects`).
  async #foreign(signal: AbortSignal) {
    this.#alive(signal);
    const { id, doc } = this.handle;
    const kept = await this.repository.keep(id, doc);
    await this.repository.remove(id, {
      elsewhere: true,
      kept: kept.id,
      foreign: true,
    });
    this.#setStatus({ status: "disabled" });
    this.#options.onKept?.(projectName(doc) ?? "", kept, true);
  }
  async #sync(signal: AbortSignal): Promise<void> {
    // A map deleted here, perhaps in another tab, is not saved again: that
    // would register it anew and bring its cloud copy back.
    if (await this.repository.isDeleted(this.handle.id)) {
      this.#setStatus({ status: "disabled" });
      return;
    }
    if (!this.handle.saving.cloud) {
      if (
        !this.#deleted &&
        (this.#registrationStarted ||
          this.#registered ||
          (await this.repository.cloudAttempted(this.handle.id)))
      ) {
        this.#setStatus({ status: "deleting" });
        // The account learns the map left the cloud before its copy goes, so
        // its other devices keep theirs rather than delete them.
        await this.repository.preferences.sync(this.api, signal);
        signal.throwIfAborted();
        // The account keeps the map in the cloud after all, such as one
        // another device just put there: its copy stays, and this one syncs.
        if (this.handle.saving.cloud) return this.#sync(signal);
        await this.api.remove(this.handle.id, signal, { keptOut: true });
        signal.throwIfAborted();
        await this.repository.markUnregistered(this.handle.id);
        this.#registered = false;
        this.#registrationStarted = false;
        this.#cloud = undefined;
        this.#committed = undefined;
      }
      this.#deleted = true;
      this.#setStatus({ status: "disabled" });
      return;
    }
    if (!this.#registrationChecked) {
      this.#registered = await this.repository.isRegistered(this.handle.id);
      this.#registrationChecked = true;
      this.#alive(signal);
    }
    const stored = await this.repository.cloudVersion(this.handle.id);
    this.#alive(signal);
    this.#recall(stored);
    // Pulling a remote change is not saving: only registration or an upload
    // shows "saving", so socket notifications don't flash it.
    if (!this.#registered || unsaved(this.handle.doc, this.#committed))
      this.#setStatus({ status: "saving" });
    if (!this.#registered) {
      this.#registrationStarted = true;
      await this.repository.markCloudAttempted(this.handle.id);
      this.#alive(signal);
      // A map whose own switch keeps it in the cloud, unlike the account's
      // other maps, says so before it appears there: the account's other
      // devices would otherwise take it for one to keep out, and delete it.
      if (
        (await this.repository.preferences.levels(this.handle.id)).map
          .saveInCloud !== undefined
      ) {
        await this.repository.preferences.sync(this.api, signal);
        this.#alive(signal);
      }
      const createdAt = await this.repository.createdAt(this.handle.id);
      this.#alive(signal);
      try {
        await this.api.register(this.handle.id, signal, { createdAt });
      } catch (error) {
        // The account deleted a map under this id, such as a copy of this
        // one from a backup, and its id takes no map again; or another
        // account holds it. This device's map is kept under a new id, as for
        // a map deleted on another device.
        if (error instanceof SyncError && error.code === "project_id_conflict")
          throw new SyncError(error.message, "blocked", "project_deleted");
        throw error;
      }
      this.#alive(signal);
      await this.repository.markRegistered(this.handle.id);
      this.#alive(signal);
      this.#registered = true;
    }
    // A listing that names the marker's revision has just said the cloud copy
    // did not move, so there is nothing to read.
    const listed = this.#listed;
    this.#listed = undefined;
    if (
      listed === undefined ||
      !this.#cloud?.head ||
      listed !== this.#cloud.revision
    )
      await this.#read(signal);
    // Edits made during an upload are uploaded by the same run.
    let whole = false;
    let resent = false;
    let reread = false;
    for (;;) {
      const upload = whole
        ? this.handle.doc.snapshot()
        : pendingUpload(this.handle.doc, this.#committed);
      if (!upload) break;
      whole = false;
      this.#setStatus({ status: "saving" });
      let receipt: CloudSnapshot;
      try {
        receipt = await this.api.merge(this.handle.id, upload, signal);
      } catch (error) {
        // The cloud copy is another map: one saved under this id by another
        // device since this one read it empty (see `foreignCopy`).
        if (error instanceof SyncError && error.code === "unrelated_history")
          throw new ForeignCopy();
        // The cloud copy no longer holds what these changes build on: it was
        // deleted and created again since it was read. Send the whole
        // document, once.
        if (
          resent ||
          !(error instanceof SyncError) ||
          error.code !== "missing_dependencies"
        )
          throw error;
        whole = resent = true;
        continue;
      }
      this.#alive(signal);
      if (await this.#apply(receipt, signal)) continue;
      // The cloud copy holds more than this save and what was read before it:
      // another device saved in between. Read that, once.
      if (reread) throw unavailable();
      reread = true;
      await this.#read(signal);
    }
    this.#connect().connect();
    this.#setStatus({ status: "saved" });
  }
  // Takes up the newest marker this document can use, the stored one on a
  // tie: another tab may have saved since this one last did. A marker is of
  // use only while the document holds every change its head names.
  #recall(stored?: CloudMarker) {
    let cloud: CloudMarker | undefined;
    let committed: Uint8Array | undefined;
    for (const marker of [stored, this.#cloud]) {
      if (!marker) continue;
      if (cloud && BigInt(marker.revision) <= BigInt(cloud.revision)) continue;
      const version = marker.head
        ? this.handle.doc.versionAt(marker.head)
        : undefined;
      if (marker.head && !version) continue;
      cloud = marker;
      committed = version;
    }
    this.#cloud = cloud;
    this.#committed = committed;
  }
  // Asks for what the cloud copy holds beyond the marker, or beyond this
  // document when there is no marker to name.
  async #read(signal: AbortSignal) {
    const { id, doc } = this.handle;
    const marker = this.#cloud;
    const since = marker?.head || (doc.head() ?? "");
    const reply = await this.api.changes(
      id,
      marker ? { revision: marker.revision, since } : { since },
      signal,
    );
    this.#alive(signal);
    if (await this.#apply(reply, signal)) return;
    // The answer builds on something this document lacks, so the marker was
    // no guide: forget it and take the complete copy.
    this.#cloud = undefined;
    this.#committed = undefined;
    await this.repository.markCloudVersion(id, undefined);
    this.#alive(signal);
    const complete = await this.api.changes(id, { since: "" }, signal);
    this.#alive(signal);
    if (!(await this.#apply(complete, signal))) throw unavailable();
  }
  // Merges what the cloud answered and takes its version as committed. False
  // when the answer does not fit this document; the marker is then untouched.
  async #apply(reply: CloudSnapshot, signal: AbortSignal) {
    const { id, doc } = this.handle;
    const update = reply.encoding === "loro-update";
    // No head: the cloud copy has not moved since the revision asked about.
    if (update && reply.head === undefined)
      return reply.revision === this.#cloud?.revision;
    // Stays "" for a cloud copy that holds no document yet.
    let head: string | undefined = "";
    let version: Uint8Array | undefined;
    if (update || reply.data) {
      const data = decodeBase64(reply.data);
      // Until the cloud holds something of this device's, the copy may be
      // another map's: one saved there since this device read it empty, as
      // while this device's first save failed.
      if (!this.#committed && foreignCopy(doc, data)) throw new ForeignCopy();
      try {
        doc.merge(data, ORIGIN.remote);
      } catch (error) {
        if (update) return false;
        throw error;
      }
      head = reply.head;
      version = head === undefined ? undefined : doc.versionAt(head);
      if (!version) {
        if (update) return false;
        ({ version, head } = committedVersion(id, data) ?? {});
      }
    }
    // Before anything is awaited, so an edit made meanwhile is measured
    // against the copy just merged.
    const before = { cloud: this.#cloud, committed: this.#committed };
    const cloud =
      head === undefined ? undefined : { revision: reply.revision, head };
    this.#cloud = cloud;
    this.#committed = version;
    try {
      await this.handle.flush();
      this.#alive(signal);
      await this.handle.refreshMetadata();
      this.#alive(signal);
      await this.repository.markCloudVersion(id, cloud);
      this.#alive(signal);
    } catch (error) {
      // Until it is stored, the marker must not let a retry's "unchanged"
      // answer skip the writes that failed: the retry reads from the older
      // one, and merging what comes back again changes nothing.
      if (this.#cloud === cloud) {
        this.#cloud = before.cloud;
        this.#committed = before.committed;
      }
      throw error;
    }
    return true;
  }
  #connect() {
    if (this.#provider) return this.#provider;
    const provider = this.#options.provider
      ? this.#options.provider(this.handle.id, this.handle.doc)
      : websocketProvider(this.handle.id, this.handle.doc, this.api.ownerId);
    this.#provider = provider;
    // A notification naming the marker's revision brings nothing new: it is
    // the one sent on connect, its periodic repeat, or the echo of this
    // tab's own save.
    provider.on("sync", (_synced, revision) => {
      this.#forced = false;
      if (revision === undefined || revision !== this.#cloud?.revision)
        this.#trigger(true);
    });
    provider.on("connection-close", (event) => {
      if (this.destroyed || this.#paused || !event) return;
      // A map the account no longer has, such as one deleted on another
      // device, is read again: the sync finds out what became of it.
      if (event.code === 1008 && event.reason !== "Project unavailable")
        this.#pause({
          status: event.reason === "Sign in again" ? "auth" : "blocked",
          message: event.reason,
        });
      else if (this.#options.manual) return;
      // Read at once, even right after a sync: the map is likely deleted.
      else if (event.code === 1008 && !this.#forced) {
        this.#forced = true;
        this.#trigger(true);
      }
      // Reconnect through a sync, at most once a second.
      else
        void this.api.queryClient.prefetchQuery({
          ...this.#queryOptions(),
          staleTime: 1000,
        });
    });
    return provider;
  }
  destroy() {
    if (this.destroyed) return;
    this.#abort.abort();
    this.handle.doc.off("snapshot", this.#onSnapshot);
    this.#stopSaving();
    this.#provider?.destroy();
    this.#observer.destroy();
    this.api.queryClient.removeQueries({
      queryKey: this.#queryKey,
      exact: true,
    });
  }
}

// Merge discovery into local content. Uninitialized projects never receive a default root.
// `listed` is each cloud project's revision. Maps this device already has are
// left to their own sync, except `stalled`, a map whose sync stopped: a cloud
// copy that has moved since is merged into it here.
export async function discoverProjects(
  repository: ProjectRepository,
  api: LoroApi,
  signal: AbortSignal,
  stalled?: string,
) {
  // Read before the listing: a map whose cloud copy was deleted before the
  // listing was asked for, yet is in it, was restored since (a backup
  // imported under its id). Its mark goes, and it comes back here. A map
  // whose cloud copy is still to be deleted stays deleted: a listing read
  // before the delete still names it.
  const deleted = await repository.deleted();
  const projects = await api.list(signal);
  const listed = new Map(
    projects.map((project) => [project.projectId, project.revision]),
  );
  for (const project of projects)
    if (deleted.get(project.projectId)?.cloud === false) {
      await repository.unmarkDeleted(project.projectId);
      deleted.delete(project.projectId);
    }
  const knownProjects = new Map(
    (await repository.list()).map((entry) => [entry.id, entry]),
  );
  // One map that cannot be stored or read must not hold back the others. The
  // first such failure is handed back for the caller to report afterwards.
  let unreadable: unknown;
  for (const project of projects) {
    signal.throwIfAborted();
    const known = knownProjects.get(project.projectId);
    // A map downloaded before shows when it was made, not when it came.
    if (
      known &&
      project.createdAt &&
      project.createdAt < known.createdAt &&
      !deleted.has(project.projectId)
    )
      await repository.setCreatedAt(project.projectId, project.createdAt);
    if (
      deleted.has(project.projectId) ||
      (known &&
        (project.projectId !== stalled || known.saving?.cloud === false))
    )
      continue;
    try {
      if (
        known &&
        project.revision ===
          (await repository.cloudVersion(project.projectId))?.revision
      )
        continue;
      const handle = await importCloudProject(
        repository,
        api,
        project.projectId,
        signal,
      );
      await handle.close();
      if (project.createdAt)
        await repository.setCreatedAt(project.projectId, project.createdAt);
    } catch (error) {
      // A cloud that is busy or unreachable for one map may serve the next;
      // signing in again or a refusal holds for every map.
      if (
        signal.aborted ||
        (error instanceof SyncError && error.kind !== "retry")
      )
        throw error;
      unreadable ??= error;
    }
  }
  return { listed, unreadable };
}

// Downloads one of the account's maps this device does not have yet, such as
// one just made on another device, before it is called missing. Whether the
// map is here now: false when the account has no such map, or none with a
// document yet, and for a map deleted here.
export async function fetchCloudProject(
  repository: ProjectRepository,
  api: LoroApi,
  id: string,
  signal: AbortSignal,
) {
  if (!isProjectId(id) || (await repository.isDeleted(id))) return false;
  if ((await repository.list()).some((entry) => entry.id === id)) return true;
  let snapshot: CloudSnapshot;
  try {
    snapshot = await api.snapshot(id, signal);
  } catch (error) {
    if (
      error instanceof SyncError &&
      (error.code === "project_not_found" || error.code === "project_deleted")
    )
      return false;
    throw error;
  }
  if (!snapshot.data) return false;
  const handle = await importCloudProject(
    repository,
    api,
    id,
    signal,
    snapshot,
  );
  await handle.close();
  return true;
}

// Stores one cloud project locally, marks it registered and leaves it open.
async function importCloudProject(
  repository: ProjectRepository,
  api: LoroApi,
  id: string,
  signal: AbortSignal,
  read?: CloudSnapshot,
) {
  const snapshot = read ?? (await api.snapshot(id, signal));
  signal.throwIfAborted();
  const data = decodeBase64(snapshot.data);
  // Inspect cloud preferences before opening any writable local database.
  const handle = await repository.open(id, {
    remember: false,
    initialSnapshot: data,
  });
  try {
    signal.throwIfAborted();
    await handle.flush();
    signal.throwIfAborted();
    await handle.refreshMetadata();
    signal.throwIfAborted();
    await repository.markRegistered(handle.id);
    // The next sync of this map then has nothing to read. A head too long to
    // name leaves no marker.
    const head = data.length ? snapshot.head : "";
    if (head !== undefined)
      await repository.markCloudVersion(handle.id, {
        revision: snapshot.revision,
        head,
      });
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

// A browser without local projects for an account opens the account's most
// recently changed cloud map, so signing in never needs to seed an empty one.
// Projects this device keeps out of the cloud, and claim copies that are not
// registered yet, are skipped.
export async function openLatestCloudProject(
  repository: ProjectRepository,
  api: LoroApi,
  signal: AbortSignal,
): Promise<ProjectHandle | null> {
  const recent = await api.recent(signal);
  signal.throwIfAborted();
  const known = new Map(
    (await repository.list({ includeClaims: true })).map((entry) => [
      entry.id,
      entry,
    ]),
  );
  const deleted = await repository.deleted();
  const latest = recent.find(({ projectId }) => {
    const entry = known.get(projectId);
    return (
      entry?.saving?.cloud !== false &&
      !entry?.claimPending &&
      !deleted.has(projectId)
    );
  });
  if (!latest) return null;
  const handle = await importCloudProject(
    repository,
    api,
    latest.projectId,
    signal,
  );
  if (latest.createdAt)
    await repository.setCreatedAt(handle.id, latest.createdAt).catch(() => {});
  await repository.setLatestProject(handle.id).catch(() => {});
  return handle;
}

const silentProvider = (): SyncProvider => ({
  connect() {},
  disconnect() {},
  destroy() {},
  on() {},
});

// Reconcile inactive local projects too, so navigating away does not strand
// persisted edits. Only the active project keeps a live socket.
export class CloudWorkspace {
  readonly repository: ProjectRepository;
  readonly api: LoroApi;
  readonly #abort = new AbortController();
  readonly #onStatus: (status: CloudStatus | undefined) => void;
  readonly #onCatalog: () => void;
  // See `SyncOptions.onKept`; for the maps not open, whose syncs run here.
  readonly #onKept?: SyncOptions["onKept"];
  // See `SyncOptions.drafting`; for the open map.
  readonly #drafting?: SyncOptions["drafting"];
  #active?: ProjectSync;
  #background?: ProjectSync;
  readonly #queryKey: readonly string[];
  readonly #observer: QueryObserver<null, Error, null, null, readonly string[]>;
  readonly #stopQuery: () => void;
  // A listing every few seconds, much lighter than a pass, which starts a
  // pass when the account's maps change: one deleted, made or restored on
  // another device reaches this one within moments, not with the next pass.
  readonly #watch: QueryObserver<null, Error, null, null, readonly string[]>;
  readonly #stopWatch: () => void;
  #listed?: Map<string, string>;
  #authPaused = false;

  constructor(
    repository: ProjectRepository,
    onStatus: (status: CloudStatus | undefined) => void,
    onCatalog: () => void,
    api?: LoroApi,
    queryClient?: QueryClient,
    { onKept, drafting }: Pick<SyncOptions, "onKept" | "drafting"> = {},
  ) {
    this.repository = repository;
    this.api =
      api ??
      new LoroApi(
        undefined,
        undefined,
        Number(repository.scope.namespace.replace("account-", "")),
        queryClient,
      );
    this.#onStatus = onStatus;
    this.#onCatalog = onCatalog;
    this.#onKept = onKept;
    this.#drafting = drafting;
    this.#queryKey = [
      "cloud-workspace",
      repository.names.catalog,
      crypto.randomUUID(),
    ];
    this.#observer = new QueryObserver(this.api.queryClient, {
      queryKey: this.#queryKey,
      queryFn: () => this.#refresh(),
      networkMode: "online",
      refetchInterval: 30_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      retry: (_count, error) =>
        !this.#abort.signal.aborted &&
        !(error instanceof SyncError && error.kind === "auth"),
      retryDelay: saveRetryDelay,
      gcTime: 0,
    });
    this.#stopQuery = this.#observer.subscribe(() => {});
    this.#watch = new QueryObserver(this.api.queryClient, {
      queryKey: [...this.#queryKey, "listing"] as readonly string[],
      queryFn: () => this.#watchListing(),
      networkMode: "online",
      refetchInterval: 5_000,
      retry: false,
      gcTime: 0,
    });
    this.#stopWatch = this.#watch.subscribe(() => {});
  }
  async #watchListing(): Promise<null> {
    if (this.#abort.signal.aborted || this.#authPaused) return null;
    const listed = new Map(
      (await this.api.list(this.#abort.signal)).map((project) => [
        project.projectId,
        project.revision,
      ]),
    );
    const before = this.#listed;
    this.#listed = listed;
    // A map made, deleted or changed on another device (a rename shows on
    // the ideas linking it) is synced now. The open map syncs itself.
    const open = this.#active?.handle.id;
    if (
      before &&
      (before.size !== listed.size ||
        [...listed].some(
          ([id, revision]) =>
            !before.has(id) || (id !== open && before.get(id) !== revision),
        ))
    )
      this.refresh();
    return null;
  }
  activate(handle: ProjectHandle) {
    if (this.#abort.signal.aborted || this.#authPaused) return;
    this.#active?.destroy();
    this.#onStatus({ status: "saving" });
    this.#active = new ProjectSync(handle, this.repository, {
      api: this.api,
      drafting: this.#drafting,
      onStatus: (status) => {
        if (this.#abort.signal.aborted) return;
        if (status.status === "auth") this.#pauseForAuth(status.message);
        else this.#onStatus(status);
      },
    });
  }
  detach() {
    this.#active?.destroy();
    this.#active = undefined;
    this.#onStatus(undefined);
  }
  retry() {
    this.#active?.retry();
    if (this.#authPaused || this.#abort.signal.aborted) return;
    void this.#observer.refetch({ cancelRefetch: false });
  }
  // A pass now, rather than with the next poll: a map just made here is saved
  // to the cloud at once.
  refresh() {
    if (this.#authPaused || this.#abort.signal.aborted) return;
    void this.#observer.refetch({ cancelRefetch: false });
  }
  // Syncs one of the maps not open now, as a pass does, rather than with the
  // next pass: a map peeked into shows changes, or leaves once it is deleted
  // on another device, within moments.
  async check(id: string) {
    if (this.#authPaused || this.#abort.signal.aborted) return;
    if (id === this.#active?.handle.id) return;
    if (!(await this.repository.list()).some((entry) => entry.id === id))
      return;
    const handle = await this.repository.open(id, { remember: false });
    const sync = new ProjectSync(handle, this.repository, {
      api: this.api,
      provider: silentProvider,
      manual: true,
      onKept: this.#onKept,
    });
    try {
      await sync.syncNow();
      if (sync.status.status === "auth")
        this.#pauseForAuth(sync.status.message);
    } finally {
      sync.destroy();
      await handle.close();
    }
  }
  // Deletes the cloud copies of maps just deleted here now, rather than with
  // the next pass, which retries any that fail.
  async deleteCloudCopies() {
    if (this.#authPaused || this.#abort.signal.aborted) return;
    await deleteCloudCopies(this.repository, this.api, this.#abort.signal);
  }
  async #refresh(): Promise<null> {
    if (this.#abort.signal.aborted || this.#authPaused) return null;
    const signal = this.#abort.signal;
    try {
      // First, so a listing below no longer names them.
      await deleteCloudCopies(this.repository, this.api, signal);
      // One unreadable map must not hold back the uploads of the others; it
      // still fails the pass afterwards, so the pass is retried.
      const active = this.#active;
      const discovered = await discoverProjects(
        this.repository,
        this.api,
        signal,
        active?.status.status === "blocked" ? active.handle.id : undefined,
      );
      let { unreadable } = discovered;
      signal.throwIfAborted();
      this.#onCatalog();
      for (const entry of await this.repository.list()) {
        signal.throwIfAborted();
        if (entry.id === this.#active?.handle.id) continue;
        let handle: ProjectHandle;
        try {
          handle = await this.repository.open(entry.id, { remember: false });
        } catch (error) {
          unreadable ??= error;
          continue;
        }
        try {
          signal.throwIfAborted();
          const sync = new ProjectSync(handle, this.repository, {
            api: this.api,
            provider: silentProvider,
            manual: true,
            revision: discovered.listed.get(entry.id),
            onKept: this.#onKept,
          });
          this.#background = sync;
          await sync.syncNow();
          signal.throwIfAborted();
          if (sync.status.status === "auth") {
            throw new SyncError(sync.status.message, "auth");
          }
        } finally {
          this.#background?.destroy();
          this.#background = undefined;
          await handle.close();
        }
      }
      if (unreadable) throw unreadable;
    } catch (error) {
      if (signal.aborted) return null;
      if (error instanceof SyncError && error.kind === "auth") {
        this.#pauseForAuth(error.message);
      }
      throw error;
    }
    return null;
  }
  #pauseForAuth(message: string) {
    if (this.#authPaused || this.#abort.signal.aborted) return;
    this.#authPaused = true;
    this.#observer.setOptions({ ...this.#observer.options, enabled: false });
    this.#watch.setOptions({ ...this.#watch.options, enabled: false });
    this.#active?.pauseForAuth(message);
    this.#background?.pauseForAuth(message);
    this.#onStatus({ status: "auth", message });
  }
  destroy() {
    this.#abort.abort();
    this.#stopQuery();
    this.#observer.destroy();
    this.#stopWatch();
    this.#watch.destroy();
    this.api.queryClient.removeQueries({
      queryKey: [...this.#queryKey, "listing"],
      exact: true,
    });
    void this.api.queryClient.cancelQueries({
      queryKey: this.#queryKey,
      exact: true,
    });
    this.api.queryClient.removeQueries({
      queryKey: this.#queryKey,
      exact: true,
    });
    this.#active?.destroy();
    this.#background?.destroy();
  }
}
