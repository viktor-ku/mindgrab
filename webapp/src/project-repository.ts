import type { ProjectDocument } from "./project-document";
const PREFERRED_TRIM_SIZE = 10;
import {
  createProjectDocument,
  importProjectDocument,
  isProjectId,
  ORIGIN,
  openProjectDocument,
  projectName,
  readProject,
  renameProject,
} from "./project-document";
import type { NewNode, DocumentView, ProjectState } from "./project-document";
import {
  copyMapPreferences,
  levelRows,
  PreferenceStore,
  resolvePreferences,
  sameSaving,
  savingOf,
} from "./preferences";
import type { SavingPreferences } from "./preferences";

// Fresh Loro storage. Bump to start over in new IndexedDB databases.
export const STORAGE_GENERATION = 2;
const CATALOG_VERSION = 1;
export const ANONYMOUS_NAMESPACE = "anonymous";
export const accountNamespace = (userId: number | string) =>
  `account-${userId}`;

const SNAPSHOTS = "snapshots";
const PROJECTS = "projects";
const PREFERENCES = "preferences";
const LATEST_PROJECT = "latestProject";
const pendingImportKey = (id: string) => `pendingImport/${id}`;
// The mark a deleted map leaves; see `ProjectRepository.remove`.
const DELETED = "deleted/";
interface DeletedMark {
  // Its cloud copy is still to be deleted.
  cloud: boolean;
  // Deleted on another device: the cloud said the account deleted it.
  elsewhere?: boolean;
  // The map this device kept of it, holding the changes made here that the
  // cloud never got; see `ProjectRepository.keep`.
  kept?: string;
  // Not deleted: another device saved a different map under its id, and
  // `kept` is this device's map, whole (see `foreignCopy` in project-sync.ts).
  foreign?: boolean;
}
// What a map imported under a fresh id, because the id its backup names was
// taken elsewhere, took instead; see `ProjectRepository.importedAs`.
const IMPORTED_AS = "importedAs/";
const DEFAULT_OPEN_TIMEOUT_MS = 10_000;
const TRIM_DELAY_MS = 1000;

export interface RepositoryScope {
  // Separates backends that share one browser origin, e.g. local and staging.
  deployment: string;
  // ANONYMOUS_NAMESPACE or accountNamespace(userId).
  namespace: string;
  generation?: number;
}

export function storageNames(scope: RepositoryScope) {
  const { deployment, namespace, generation = STORAGE_GENERATION } = scope;
  if (!deployment || !namespace || !Number.isSafeInteger(generation))
    throw new Error("Invalid storage scope.");
  const base = `mindgrab-loro/${encodeURIComponent(deployment)}/${encodeURIComponent(namespace)}/g${generation}`;
  const projectPrefix = `${base}/project/`;
  return {
    catalog: `${base}/catalog`,
    projectPrefix,
    project: (id: string) => projectPrefix + id,
  };
}

export type StorageFailure =
  | "unavailable"
  | "quota"
  | "blocked"
  | "open"
  | "versionchange"
  | "closed"
  | "aborted";

const MESSAGES: Record<StorageFailure, string> = {
  unavailable: "Browser storage is unavailable.",
  quota: "Browser storage is full.",
  blocked: "Browser storage did not open in time.",
  open: "Browser storage could not be opened.",
  versionchange:
    "Browser storage needs a newer application version. Your local data is retained. Reconnect, close all Mindgrab tabs, and reopen to update; do not clear browser storage.",
  closed: "The browser closed the storage connection.",
  aborted: "The browser did not commit the change.",
};

export class StorageError extends Error {
  readonly reason: StorageFailure;

  constructor(reason: StorageFailure, cause?: unknown) {
    super(MESSAGES[reason], { cause });
    this.name = "StorageError";
    this.reason = reason;
  }
}

export class ProjectExistsError extends Error {
  readonly id: string;

  constructor(id: string) {
    super("This project ID already has local content.");
    this.name = "ProjectExistsError";
    this.id = id;
  }
}

function storageError(error: unknown, fallback: StorageFailure) {
  if (error instanceof StorageError) return error;
  const name = (error as { name?: unknown } | null | undefined)?.name;
  const reason: StorageFailure =
    name === "QuotaExceededError"
      ? "quota"
      : name === "InvalidStateError"
        ? "closed"
        : name === "VersionError"
          ? "versionchange"
          : name === "SecurityError"
            ? "unavailable"
            : fallback;
  return new StorageError(reason, error);
}

function factory(): IDBFactory {
  try {
    if (globalThis.indexedDB) return globalThis.indexedDB;
  } catch (error) {
    throw storageError(error, "unavailable");
  }
  throw new StorageError("unavailable");
}

function deleteDatabase(name: string, timeoutMs: number): Promise<void> {
  return withTimeout(
    new Promise((resolve, reject) => {
      const deletion = factory().deleteDatabase(name);
      deletion.onsuccess = () => resolve();
      deletion.onerror = () => reject(storageError(deletion.error, "aborted"));
    }),
    timeoutMs,
  );
}

async function persistImportedSeed(
  name: string,
  seed: ProjectDocument,
  timeoutMs: number,
) {
  let created = false;
  const db = await openDatabase(name, timeoutMs, (db) => {
    created = true;
    // The Loro snapshot journal; hydration starts only after this commit.
    db.createObjectStore(SNAPSHOTS, { autoIncrement: true });
  });
  if (!db) throw new StorageError("open");
  try {
    if (!created) throw new ProjectExistsError(seed.id);
    const tx = db.transaction([SNAPSHOTS], "readwrite");
    const done = committed(tx);
    try {
      tx.objectStore(SNAPSHOTS).add(seed.snapshot());
    } catch (error) {
      tx.abort();
      await done.catch(() => {});
      throw storageError(error, "aborted");
    }
    await done;
  } finally {
    db.close();
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(storageError(req.error, "aborted"));
  });
}

// Request success precedes commit; only `complete` means the data is durable.
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(storageError(tx.error, "aborted"));
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StorageError("blocked")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Without `upgrade`, resolves undefined instead of creating a missing database.
function openDatabase(
  name: string,
  timeoutMs: number,
  upgrade?: (db: IDBDatabase) => void,
  version?: number,
): Promise<IDBDatabase | undefined> {
  return new Promise((resolve, reject) => {
    let open: IDBOpenDBRequest;
    try {
      open = factory().open(name, version);
    } catch (error) {
      reject(storageError(error, "unavailable"));
      return;
    }
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      finish();
      return true;
    };
    const timer = setTimeout(
      () => settle(() => reject(new StorageError("blocked"))),
      timeoutMs,
    );
    open.onupgradeneeded = () => {
      if (upgrade) upgrade(open.result);
      else open.transaction?.abort();
    };
    open.onerror = () => {
      if (!upgrade && open.error?.name === "AbortError")
        settle(() => resolve(undefined));
      else settle(() => reject(storageError(open.error, "open")));
    };
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      if (!settle(() => resolve(db))) db.close();
    };
  });
}

// Reads a project without creating, hydrating, or writing its database.
async function readStoredView(
  name: string,
  id: string,
  timeoutMs: number,
): Promise<DocumentView | undefined> {
  const db = await openDatabase(name, timeoutMs);
  if (!db) return;
  try {
    if (!db.objectStoreNames.contains(SNAPSHOTS)) return;
    const tx = db.transaction([SNAPSHOTS], "readonly");
    const updates = await request(tx.objectStore(SNAPSHOTS).getAll());
    const doc = openProjectDocument(id, updates);
    const state = readProject(doc);
    doc.destroy();
    return state.status === "ready" ? state.view : undefined;
  } catch {
    return;
  } finally {
    db.close();
  }
}

// What the server said the cloud copy held: at `revision`, exactly the changes
// `head` names, or no document for "". It says nothing about the local copy.
export interface CloudMarker {
  revision: string;
  head: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  createdAt: string;
  // Whether the backend has acknowledged this project's UUID.
  registration: "pending" | "registered";
  // Anonymous source markers bind a one-time claim to one account.
  claim?: {
    ownerId: number;
    targetId: string;
    phase: "pending" | "complete";
    // The source version the copy holds. An edit that lands on the source
    // afterwards (a second tab, a map waiting for a pause in typing) sets
    // `stale`, and the next migration run copies it across.
    version?: string;
    stale?: boolean;
  };
  // A copied target cannot sync or appear in Load before registration succeeds.
  claimPending?: boolean;
  claimSource?: string;
  saving?: SavingPreferences;
  cloudAttempted?: boolean;
  cloud?: CloudMarker;
}

class Catalog {
  readonly name: string;
  readonly timeoutMs: number;
  #connection?: Promise<IDBDatabase>;

  constructor(name: string, timeoutMs: number) {
    this.name = name;
    this.timeoutMs = timeoutMs;
  }

  #open() {
    const forget = () => {
      if (this.#connection === connection) this.#connection = undefined;
    };
    const connection = openDatabase(
      this.name,
      this.timeoutMs,
      (db) => {
        db.createObjectStore(PROJECTS, { keyPath: "id" });
        db.createObjectStore(PREFERENCES);
      },
      CATALOG_VERSION,
    ).then((db) => {
      const open = db as IDBDatabase;
      open.onversionchange = () => {
        open.close();
        forget();
      };
      open.onclose = forget;
      return open;
    });
    connection.catch(forget);
    this.#connection = connection;
    return connection;
  }

  // Reopens once when another tab's upgrade or the browser closed the connection.
  async #transaction(store: string, mode: IDBTransactionMode) {
    for (let attempt = 0; ; attempt++) {
      const db = await (this.#connection ?? this.#open());
      try {
        return db.transaction([store], mode).objectStore(store);
      } catch (error) {
        this.#connection = undefined;
        if (attempt) throw storageError(error, "closed");
      }
    }
  }

  async get(id: string): Promise<CatalogEntry | undefined> {
    return request((await this.#transaction(PROJECTS, "readonly")).get(id));
  }

  async all(): Promise<CatalogEntry[]> {
    return request((await this.#transaction(PROJECTS, "readonly")).getAll());
  }

  // `change` runs inside the transaction; returning its argument skips the write.
  async update(
    id: string,
    change: (entry: CatalogEntry | undefined) => CatalogEntry | undefined,
  ) {
    const store = await this.#transaction(PROJECTS, "readwrite");
    const done = committed(store.transaction);
    let result: CatalogEntry | undefined;
    let written = false;
    const read = store.get(id);
    read.onsuccess = () => {
      result = change(read.result);
      if (result && result !== read.result) {
        store.put(result);
        written = true;
      }
    };
    await done;
    return { entry: result, written };
  }

  async preference(key: string): Promise<unknown> {
    return request((await this.#transaction(PREFERENCES, "readonly")).get(key));
  }

  async setPreference(key: string, value: unknown) {
    const store = await this.#transaction(PREFERENCES, "readwrite");
    if (value === undefined) store.delete(key);
    else store.put(value, key);
    await committed(store.transaction);
  }

  // Like `update`, for one preference: `change` runs inside the transaction,
  // returning its argument skips the write and undefined deletes the key.
  async updatePreference(key: string, change: (value: unknown) => unknown) {
    const store = await this.#transaction(PREFERENCES, "readwrite");
    const done = committed(store.transaction);
    let result: unknown;
    const read = store.get(key);
    read.onsuccess = () => {
      result = change(read.result);
      if (result === read.result) return;
      if (result === undefined) store.delete(key);
      else store.put(result, key);
    };
    await done;
    return result;
  }

  // Every preference whose key starts with `prefix`.
  async preferences(prefix: string): Promise<[string, unknown][]> {
    const store = await this.#transaction(PREFERENCES, "readonly");
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const [keys, values] = await Promise.all([
      request(store.getAllKeys(range)),
      request(store.getAll(range)),
    ]);
    return keys.map((key, index) => [String(key), values[index]]);
  }

  async remove(id: string) {
    const db = await (this.#connection ?? this.#open());
    const tx = db.transaction([PROJECTS, PREFERENCES], "readwrite");
    const done = committed(tx);
    tx.objectStore(PROJECTS).delete(id);
    const preferences = tx.objectStore(PREFERENCES);
    const cursor = preferences.openCursor();
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      const key = String(row.key);
      if (
        key.startsWith(`local/project/${id}/`) ||
        key === pendingImportKey(id) ||
        (key === LATEST_PROJECT && row.value === id)
      )
        row.delete();
      row.continue();
    };
    await done;
  }

  close() {
    this.#connection?.then((db) => db.close()).catch(() => {});
    this.#connection = undefined;
  }
}

export type Durability =
  | { status: "disabled" }
  | { status: "saved" }
  | { status: "saving" }
  | { status: "unsaved"; error: StorageError };

type RelayMessage =
  | { type: "sync"; reply?: boolean }
  // `full`: the whole document, which builds on nothing else.
  | { type: "snapshot"; snapshot: Uint8Array; full?: boolean };

interface PersistenceConnection {
  db: IDBDatabase;
  nextSnapshotKey: number;
  snapshotCount: number;
  destroy(): Promise<void>;
}

// One live document per project per tab, shared by every handle opened on it.
class ProjectSession {
  readonly id: string;
  readonly dbName: string;
  readonly timeoutMs: number;
  readonly onChange: (session: ProjectSession) => void;
  readonly resolveSaving: () => Promise<SavingPreferences>;
  readonly doc: ProjectDocument;
  // Where the map is kept, from the preferences; see setSaving.
  saving: SavingPreferences = { local: true, cloud: true };
  #savingListeners = new Set<(saving: SavingPreferences) => void>();
  metadata: Promise<void> = Promise.resolve();
  catalogName?: string;
  registered = false;
  #persistence?: PersistenceConnection;
  #local = true;
  #changingStorage = false;
  #storageChangeFailed = false;
  #storageChange: Promise<void> = Promise.resolve();
  #disconnected = false;
  #channel?: BroadcastChannel;
  #pending = new Set<Promise<void>>();
  #failure?: StorageError;
  #fullChain: Promise<void> = Promise.resolve();
  #queuedFull?: Promise<void>;
  #trimTimer?: ReturnType<typeof setTimeout>;
  #listeners = new Set<(durability: Durability) => void>();
  #last: Durability = { status: "saved" };
  #closing?: Promise<Durability>;

  constructor(
    id: string,
    dbName: string,
    timeoutMs: number,
    onChange: (session: ProjectSession) => void,
    resolveSaving: () => Promise<SavingPreferences>,
  ) {
    this.id = id;
    this.dbName = dbName;
    this.timeoutMs = timeoutMs;
    this.onChange = onChange;
    this.resolveSaving = resolveSaving;
    this.doc = openProjectDocument(id);
  }

  async hydrate(initialSnapshot?: Uint8Array) {
    try {
      // Where the map is kept decides whether a writable database opens.
      this.saving = await this.resolveSaving();
      this.#local = this.saving.local;
      const db = await openDatabase(this.dbName, this.timeoutMs);
      if (db) {
        try {
          if (db.objectStoreNames.contains(SNAPSHOTS)) {
            const tx = db.transaction([SNAPSHOTS], "readonly");
            for (const update of await request(
              tx.objectStore(SNAPSHOTS).getAll(),
            ))
              this.doc.merge(update, ORIGIN.persistence);
          }
        } finally {
          db.close();
        }
      }
      if (initialSnapshot) this.doc.merge(initialSnapshot, ORIGIN.remote);
      if (!this.#local) {
        if (db) await deleteDatabase(this.dbName, this.timeoutMs);
      } else {
        await this.#connect();
        // A remote baseline is not durable until our full-state write commits.
        if (initialSnapshot) await this.#writeFull();
      }
    } catch (error) {
      await this.#persistence?.destroy().catch(() => {});
      this.doc.destroy();
      throw error;
    }
    this.doc.on("snapshot", this.#onSnapshot);
    this.#openChannel();
    this.onChange(this);
  }

  // Use the Loro snapshot journal, but read without its eager seed write.
  // All writes go through our commit tracking, including opt-in and retries.
  async #connect() {
    const db = await openDatabase(this.dbName, this.timeoutMs, (db) => {
      db.createObjectStore(SNAPSHOTS, { autoIncrement: true });
    });
    if (!db) throw new StorageError("open");
    const persistence: PersistenceConnection = {
      db,
      nextSnapshotKey: 0,
      snapshotCount: 0,
      destroy: async () => {
        db.close();
      },
    };
    this.#persistence = persistence;
    this.#disconnected = false;
    const lost = () => {
      if (this.#persistence === persistence) this.#disconnected = true;
    };
    db.onversionchange = () => {
      db.close();
      lost();
    };
    db.onclose = lost;
    try {
      const store = db
        .transaction([SNAPSHOTS], "readonly")
        .objectStore(SNAPSHOTS);
      const [updates, keys] = await Promise.all([
        request(store.getAll()),
        request(store.getAllKeys()),
      ]);
      for (const update of updates) this.doc.merge(update, persistence);
      persistence.nextSnapshotKey = Number(keys.at(-1) ?? 0) + 1;
      persistence.snapshotCount = keys.length;
    } catch (error) {
      db.close();
      throw storageError(error, "open");
    }
  }

  // A change of where the map is kept: turning local saving on writes the
  // whole map, and turning it off deletes this browser's copy.
  setSaving(saving: SavingPreferences) {
    if (sameSaving(saving, this.saving)) return;
    this.saving = saving;
    if (saving.local !== this.#local) {
      this.#local = saving.local;
      this.#changeStorage();
    }
    for (const listener of this.#savingListeners) listener(saving);
    this.onChange(this);
  }

  onSaving(listener: (saving: SavingPreferences) => void) {
    this.#savingListeners.add(listener);
    return () => {
      this.#savingListeners.delete(listener);
    };
  }

  #onSnapshot = (update: Uint8Array, origin: unknown) => {
    if (origin !== this.#persistence) {
      if (origin !== this.#channel)
        this.#channel?.postMessage({ type: "snapshot", snapshot: update });
      this.#persist(update);
    }
    this.onChange(this);
  };

  #changeStorage() {
    clearTimeout(this.#trimTimer);
    this.#changingStorage = true;
    this.#storageChangeFailed = false;
    const pending = [...this.#pending];
    this.#storageChange = this.#storageChange
      .catch(() => {})
      .then(async () => {
        await Promise.allSettled(pending);
        await this.#persistence?.destroy();
        this.#persistence = undefined;
        if (this.#local) await this.#writeFull();
        else await deleteDatabase(this.dbName, this.timeoutMs);
      })
      .catch((error) => {
        this.#storageChangeFailed = true;
        throw error;
      })
      .finally(() => {
        this.#changingStorage = false;
        // Include edits made while the first full-state transaction committed;
        // until it commits, later edits go to it too.
        if (this.#local && !this.#storageChangeFailed) this.#standIn();
      });
    this.#track(this.#storageChange, true);
  }

  #persist(update: Uint8Array) {
    if (!this.#local || this.#changingStorage) return;
    const persistence = this.#persistence as PersistenceConnection;
    if (
      this.#failure ||
      this.#standingIn ||
      this.#disconnected ||
      !persistence?.db
    ) {
      this.#standIn();
      return;
    }
    this.#unwritten.push(update);
    if (!this.#appending) this.#append(persistence);
    if (++persistence.snapshotCount >= PREFERRED_TRIM_SIZE)
      this.#scheduleTrim();
  }

  // Each update builds on the ones before it, so they are stored one
  // transaction after another, those that come meanwhile together. When one
  // fails, the rest are left unwritten and a full-state write stands in for
  // all of them: a stored update never misses one it builds on.
  #unwritten: Uint8Array[] = [];
  #appending = false;
  #append(persistence: PersistenceConnection) {
    const updates = this.#unwritten.splice(0);
    let write: Promise<void>;
    try {
      const tx = (persistence.db as IDBDatabase).transaction(
        [SNAPSHOTS],
        "readwrite",
      );
      const store = tx.objectStore(SNAPSHOTS);
      for (const update of updates) store.add(update);
      write = committed(tx);
    } catch (error) {
      this.#disconnected = true;
      write = Promise.reject(storageError(error, "closed"));
    }
    this.#appending = true;
    this.#track(write);
    write.then(
      () => {
        this.#appending = false;
        if (!this.#unwritten.length) return;
        if (
          this.#failure ||
          this.#standingIn ||
          this.#disconnected ||
          this.#persistence !== persistence ||
          !persistence.db
        ) {
          this.#unwritten = [];
          this.#standIn();
        } else this.#append(persistence);
      },
      () => {
        this.#appending = false;
        this.#unwritten = [];
        this.#standIn();
      },
    );
  }

  #track(write: Promise<void>, full = false) {
    this.#pending.add(write);
    this.#notify();
    write
      .then(
        () => {
          if (full) this.#failure = undefined;
        },
        (error) => {
          this.#failure = storageError(error, "aborted");
        },
      )
      .finally(() => {
        this.#pending.delete(write);
        this.#notify();
      });
  }

  // A full-state write covers every earlier failed or missing update. At most
  // one waits behind the running one, since it encodes state when it starts.
  #requestFull(): Promise<void> {
    if (this.#queuedFull) return this.#queuedFull;
    const write = this.#fullChain.then(() => {
      this.#queuedFull = undefined;
      return this.#writeFull();
    });
    this.#queuedFull = write;
    this.#fullChain = write.catch(() => {});
    this.#track(write, true);
    return write;
  }
  // Updates that only a pending full-state write stores. Until it commits,
  // later updates go to it too: an append of one could commit while that
  // write still fails, and store an update without one it builds on.
  #standingIn = 0;
  #standIn() {
    this.#standingIn++;
    const done = () => {
      this.#standingIn--;
    };
    this.#requestFull().then(done, done);
  }

  // Same-store readwrite transactions run in creation order, so everything
  // stored before this one is merged into the snapshot that replaces it.
  async #writeFull() {
    if (!this.#local) return;
    if (this.#disconnected || !this.#persistence?.db) {
      await this.#persistence?.destroy().catch(() => {});
      if (!this.#local) return;
      await this.#connect();
    }
    if (!this.#local) return;
    const persistence = this.#persistence as PersistenceConnection;
    const tx = (persistence.db as IDBDatabase).transaction(
      [SNAPSHOTS],
      "readwrite",
    );
    const done = committed(tx);
    const store = tx.objectStore(SNAPSHOTS);
    let key = persistence.nextSnapshotKey - 1;
    const read = store.getAll(
      IDBKeyRange.lowerBound(persistence.nextSnapshotKey),
    );
    read.onsuccess = () => {
      try {
        for (const update of read.result) this.doc.merge(update, persistence);
      } catch {
        tx.abort();
        return;
      }
      if (!this.#local) return;
      const add = store.add(this.doc.snapshot());
      add.onsuccess = () => {
        key = add.result as number;
        store.delete(IDBKeyRange.upperBound(key, true));
      };
    };
    await done;
    persistence.nextSnapshotKey = key + 1;
    persistence.snapshotCount = 1;
  }

  #scheduleTrim() {
    clearTimeout(this.#trimTimer);
    this.#trimTimer = setTimeout(() => {
      this.#trimTimer = undefined;
      this.#requestFull().catch(() => {});
    }, TRIM_DELAY_MS);
  }

  // Cross-tab relay for the same project; each tab also persists what it receives.
  #openChannel() {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(this.dbName);
    const post = (message: RelayMessage) => channel.postMessage(message);
    channel.onmessage = ({ data }: MessageEvent<RelayMessage>) => {
      try {
        if (data.type === "snapshot") {
          try {
            this.doc.merge(data.snapshot, channel);
          } catch {
            // Tabs relay each change as an update, and one that builds on
            // changes this tab missed can't merge. A complete copy can; one
            // that doesn't merge either won't by asking again.
            if (!data.full) post({ type: "sync", reply: true });
          }
        } else if (data.type === "sync") {
          post({
            type: "snapshot",
            snapshot: this.doc.snapshot(),
            full: true,
          });
          if (!data.reply)
            post({
              type: "sync",
              reply: true,
            });
        }
      } catch {
        // A malformed message from another tab must not break this document.
      }
    };
    this.#channel = channel;
    post({ type: "sync" });
  }

  durability(): Durability {
    if (this.#failure) return { status: "unsaved", error: this.#failure };
    return {
      status: this.#pending.size
        ? "saving"
        : this.#local
          ? "saved"
          : "disabled",
    };
  }

  #notify() {
    const next = this.durability();
    const error = (d: Durability) => (d.status === "unsaved" ? d.error : null);
    if (next.status === this.#last.status && error(next) === error(this.#last))
      return;
    this.#last = next;
    for (const listener of this.#listeners) listener(next);
  }

  subscribe(listener: (durability: Durability) => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async settled() {
    while (this.#pending.size) await Promise.allSettled(this.#pending);
  }

  async flush() {
    if (this.#storageChangeFailed && !this.#changingStorage)
      this.#changeStorage();
    await this.#storageChange;
    if (!this.#local) {
      await this.settled();
      return;
    }
    // Retry a full snapshot after a failed browser storage commit.
    if (this.#failure) await this.#requestFull();
    await this.settled();
    if (this.#failure) throw this.#failure;
  }

  close() {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<Durability> {
    this.detachRelay();
    await this.flush().catch(() => {});
    await this.metadata;
    clearTimeout(this.#trimTimer);
    this.doc.off("snapshot", this.#onSnapshot);
    this.#listeners.clear();
    const result = this.durability();
    await this.#persistence?.destroy().catch(() => {});
    this.doc.destroy();
    return result;
  }

  detachRelay() {
    this.#channel?.close();
    this.#channel = undefined;
  }

  resumeRelay() {
    if (!this.#closing && !this.#channel) this.#openChannel();
  }
}

export interface ProjectHandle {
  readonly id: string;
  importedIds?: ReadonlyMap<string, string>;
  // Hydrated; edit it with the project-document commands.
  readonly doc: ProjectDocument;
  // Where the map is kept, from the preferences.
  readonly saving: SavingPreferences;
  onSaving(listener: (saving: SavingPreferences) => void): () => void;
  // "loading" after hydration means no content has arrived for this UUID yet.
  state(): ProjectState;
  durability(): Durability;
  onDurability(listener: (durability: Durability) => void): () => void;
  // Resolves once every change so far is committed; retries after failures.
  flush(): Promise<void>;
  refreshMetadata(): Promise<void>;
  close(): Promise<Durability>;
}

class Handle implements ProjectHandle {
  readonly session: ProjectSession;
  readonly release: () => Promise<Durability>;
  readonly refresh: () => Promise<void>;
  #closed?: Promise<Durability>;
  #subscriptions = new Set<() => void>();

  constructor(
    session: ProjectSession,
    release: () => Promise<Durability>,
    refresh: () => Promise<void>,
  ) {
    this.session = session;
    this.release = release;
    this.refresh = refresh;
  }

  get id() {
    return this.session.id;
  }

  get doc() {
    return this.session.doc;
  }

  get saving() {
    return this.session.saving;
  }

  #assertOpen() {
    if (this.#closed) throw new Error("This project handle is closed.");
  }

  state() {
    return readProject(this.doc);
  }

  durability() {
    return this.session.durability();
  }

  onDurability(listener: (durability: Durability) => void) {
    this.#assertOpen();
    const unsubscribe = this.session.subscribe(listener);
    const remove = () => {
      unsubscribe();
      this.#subscriptions.delete(remove);
    };
    this.#subscriptions.add(remove);
    return remove;
  }

  onSaving(listener: (saving: SavingPreferences) => void) {
    this.#assertOpen();
    const unsubscribe = this.session.onSaving(listener);
    const remove = () => {
      unsubscribe();
      this.#subscriptions.delete(remove);
    };
    this.#subscriptions.add(remove);
    return remove;
  }

  flush() {
    this.#assertOpen();
    return this.session.flush();
  }

  refreshMetadata() {
    this.#assertOpen();
    return this.refresh();
  }

  close() {
    this.#closed ??= (() => {
      for (const remove of this.#subscriptions) remove();
      return this.release();
    })();
    return this.#closed;
  }
}

export interface RepositoryOptions extends RepositoryScope {
  openTimeoutMs?: number;
}

export interface NewProject {
  id?: string;
  name: string;
  root?: NewNode;
  // This map's own saving switches; otherwise it follows those for all maps.
  saving?: SavingPreferences;
}

// A pending source marker is intent, not hiding: the map stays reachable until
// its copy is complete. A reserved target stays hidden until it is released.
const hiddenByClaim = (entry: CatalogEntry) =>
  entry.claim?.phase === "complete" || !!entry.claimPending;

const byName = (a: CatalogEntry, b: CatalogEntry) =>
  a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface SessionRecord {
  refs: number;
  session: Promise<ProjectSession>;
}

// Project documents are the source of truth; the catalog is a rebuildable index.
export class ProjectRepository {
  readonly names: ReturnType<typeof storageNames>;
  readonly scope: RepositoryScope;
  // How this repository's maps look and where they are kept. An account's
  // sync with the cloud; see preferences.ts.
  readonly preferences: PreferenceStore;
  readonly #preferenceListeners = new Set<() => void>();
  readonly #timeoutMs: number;
  readonly #catalog: Catalog;
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #listeners = new Set<() => void>();
  readonly #pendingImports = new Set<string>();
  readonly #memoryEntries = new Map<string, CatalogEntry>();
  readonly #volatile = new Set<string>();
  readonly #registeredCloud = new Set<string>();
  readonly #attemptedCloud = new Set<string>();
  // Cloud markers of maps not kept locally, which have no catalog entry.
  readonly #cloudVersions = new Map<string, CloudMarker>();
  readonly #memoryPreferences = new Map<string, unknown>();
  #latest?: string;
  readonly #channel?: BroadcastChannel;
  #closed = false;
  #detached = false;
  #relaysPaused = false;

  constructor(options: RepositoryOptions) {
    this.scope = options;
    this.names = storageNames(options);
    this.#timeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
    this.#catalog = new Catalog(this.names.catalog, this.#timeoutMs);
    this.preferences = new PreferenceStore(
      {
        read: (key) => {
          this.#assertOpen();
          return this.#catalog.preference(`local/${key}`);
        },
        update: (key, change) => {
          this.#assertOpen();
          return this.#catalog.updatePreference(`local/${key}`, change);
        },
        list: async (prefix) => {
          this.#assertOpen();
          return (await this.#catalog.preferences(`local/${prefix}`)).map(
            ([key, value]) => [key.slice("local/".length), value],
          );
        },
      },
      {
        synced: options.namespace !== ANONYMOUS_NAMESPACE,
        lock: `${this.names.catalog}/preferences`,
        onChange: async () => {
          this.#channel?.postMessage("preferences");
          await this.#applyPreferences();
        },
      },
    );
    if (typeof BroadcastChannel !== "undefined") {
      this.#channel = new BroadcastChannel(this.names.catalog);
      this.#channel.onmessage = ({ data }) => {
        if (data === "preferences") void this.#applyPreferences();
        else this.#emit();
      };
    }
  }

  async #saving(id: string) {
    return savingOf(resolvePreferences(await this.preferences.levels(id)));
  }

  // Every open map takes up where it is now kept, and the catalog and anyone
  // listening learn of the change.
  async #applyPreferences() {
    if (this.#closed) return;
    for (const [id, record] of this.#sessions) {
      const session = await record.session.catch(() => undefined);
      if (!session || this.#sessions.get(id) !== record) continue;
      const saving = await this.#saving(id);
      const restored = saving.local && !session.saving.local;
      session.setSaving(saving);
      // Values kept in memory while the map was too are stored again.
      if (restored)
        for (const [key, value] of this.#memoryPreferences)
          if (key.startsWith(`project/${id}/`))
            await this.setPreference(key, value);
    }
    this.#emit();
    for (const listener of this.#preferenceListeners) listener();
  }

  // Fires for preference changes made in this or another tab, or synced in.
  onPreferenceChange(listener: () => void) {
    this.#preferenceListeners.add(listener);
    return () => {
      this.#preferenceListeners.delete(listener);
    };
  }

  // Seeds only an explicitly new UUID, and registers it after the seed commits.
  async create({ id = crypto.randomUUID(), name, root, saving }: NewProject) {
    // Checked before the new map's saving is stored, so a rejected create
    // leaves an existing map's preferences alone.
    if (saving && (await this.#exists(id))) throw new ProjectExistsError(id);
    if (saving)
      await this.preferences.change({
        set: levelRows("map", id, {
          saveLocally: saving.local,
          saveInCloud: saving.cloud,
        }),
      });
    const seed = createProjectDocument(id, name, root);
    return this.#createFromSeed(id, seed);
  }

  // Imports complete validated content as one update. It keeps `id`, the id
  // its backup names, when no map here has that id, so links to it from
  // other imported maps still lead to it; otherwise, as for a copy of a map
  // still here, it takes a fresh UUID.
  async importContent(content: DocumentView, id?: string) {
    if (id && (await this.#restorable(id)) && !(await this.hasProject(id)))
      try {
        return await this.#importAs(id, content);
      } catch (error) {
        // Another tab took the id meanwhile.
        if (!(error instanceof ProjectExistsError)) throw error;
      }
    return this.#importAs(crypto.randomUUID(), content);
  }

  // A backup of a map deleted here brings it back under its id, so the
  // links that showed "Map not found" lead to it again: its deleted mark
  // goes. Only signed out: the cloud refuses an account's deleted map's id
  // to a new map, as its other devices may still hold the old history, so
  // there the import takes a fresh id and the links follow it. Not while its cloud copy is still to be deleted, which would
  // delete the restored map too; that import takes a fresh id.
  async #restorable(id: string) {
    const mark = (await this.deleted()).get(id);
    if (!mark) return true;
    if (mark.cloud) return false;
    await this.#catalog.setPreference(`${DELETED}${id}`, undefined);
    return true;
  }

  async #importAs(id: string, content: DocumentView) {
    const seed = importProjectDocument(id, content);
    return Object.assign(await this.#createFromSeed(id, seed, true), {
      importedIds: seed.importedIds,
    });
  }

  // Whether this repository has a map with this id in any form: listed,
  // stored, open, being imported, or reserved for a claimed copy.
  async hasProject(id: string) {
    this.#assertOpen();
    return (
      this.#pendingImports.has(id) ||
      this.#memoryEntries.has(id) ||
      !!(await this.#catalog.get(id)) ||
      (await this.#exists(id))
    );
  }

  // Whether a map with this id is open here or stored in this browser.
  async #exists(id: string) {
    if (this.#sessions.has(id)) return true;
    const existing = await openDatabase(
      this.names.project(id),
      this.#timeoutMs,
    );
    existing?.close();
    return !!existing;
  }

  async #createFromSeed(id: string, seed: ProjectDocument, importing = false) {
    if (!(await this.#saving(id)).local) {
      try {
        if (await this.#exists(id)) throw new ProjectExistsError(id);
        const handle = await this.#acquire(id, seed.snapshot());
        await handle.refreshMetadata();
        this.#latest = id;
        return handle;
      } finally {
        seed.destroy();
      }
    }
    if (importing) this.#pendingImports.add(id);
    let handle: ProjectHandle | undefined;
    try {
      if (importing) {
        // Other tabs must not discover a durable seed before its catalog commit.
        await this.#catalog.setPreference(pendingImportKey(id), true);
        await persistImportedSeed(
          this.names.project(id),
          seed,
          this.#timeoutMs,
        );
      }
      handle = await this.#acquire(id);
      if (!importing) {
        if (handle.doc.ready) throw new ProjectExistsError(id);
        handle.doc.merge(seed.snapshot(), ORIGIN.create);
        handle.doc.clearHistory();
      }
      await handle.flush();
      await handle.refreshMetadata();
      if (importing)
        await this.#catalog
          .setPreference(pendingImportKey(id), undefined)
          .catch(() => {});
      else await this.setLatestProject(id).catch(() => {});
      return handle;
    } catch (error) {
      await handle?.close();
      if (importing && !(error instanceof ProjectExistsError)) {
        // Remove durable seed data as well, so catalog recovery cannot surface
        // an import whose catalog transaction failed.
        await this.#catalog.remove(id).catch(() => {});
        await deleteDatabase(this.names.project(id), this.#timeoutMs)
          .then(() =>
            this.#catalog.setPreference(pendingImportKey(id), undefined),
          )
          .catch(() => {});
      } else if (importing) {
        await this.#catalog
          .setPreference(pendingImportKey(id), undefined)
          .catch(() => {});
      }
      throw importing && !(error instanceof ProjectExistsError)
        ? storageError(error, "aborted")
        : error;
    } finally {
      seed.destroy();
      this.#pendingImports.delete(id);
    }
  }

  // Resolves after hydration. Never seeds: an empty document stays "loading".
  async open(
    id: string,
    {
      remember = true,
      initialSnapshot,
    }: { remember?: boolean; initialSnapshot?: Uint8Array } = {},
  ) {
    // Opening would make a deleted map's storage again.
    if (await this.isDeleted(id)) throw new Error("This map was deleted.");
    const handle = await this.#acquire(id, initialSnapshot);
    if (initialSnapshot && handle.saving.cloud)
      handle.doc.merge(initialSnapshot, ORIGIN.remote);
    if (remember) await this.setLatestProject(id).catch(() => {});
    return handle;
  }

  // What a map holds, to show it inside another map: from the live document
  // when this tab has it open, otherwise from what is stored, without opening
  // a session. Undefined when neither has it, such as a map kept only in the
  // cloud.
  async readView(id: string): Promise<DocumentView | undefined> {
    this.#assertOpen();
    const record = this.#sessions.get(id);
    if (record) {
      const session = await record.session.catch(() => undefined);
      const state = session && readProject(session.doc);
      if (state?.status === "ready") return state.view;
    }
    return readStoredView(this.names.project(id), id, this.#timeoutMs);
  }

  // Also registers stored documents whose catalog write was interrupted.
  // `includeDeleted`: also maps marked deleted whose data is still here, as
  // while a delete is under way.
  async list({
    includeClaims = false,
    includeDeleted = false,
  } = {}): Promise<CatalogEntry[]> {
    this.#assertOpen();
    const stored = await this.#storedProjects();
    const deleted = await this.deleted();
    const entries = new Map(
      (await this.#catalog.all()).map((entry) => [entry.id, entry]),
    );
    for (const id of stored ?? [])
      if (!entries.has(id) && !deleted.has(id)) {
        const entry = await this.#recover(id).catch(() => undefined);
        if (entry) entries.set(id, entry);
      }
    for (const [id, entry] of this.#memoryEntries) entries.set(id, entry);
    // Where each map is kept follows the preferences, also for closed maps.
    const resolve = await this.preferences.resolver();
    return [...entries.values()]
      .map((entry) => ({ ...entry, saving: savingOf(resolve(entry.id)) }))
      .filter(
        (entry) =>
          this.#memoryEntries.has(entry.id) ||
          (!this.#volatile.has(entry.id) && (!stored || stored.has(entry.id))),
      )
      .filter((entry) => includeDeleted || !deleted.has(entry.id))
      .filter((entry) => includeClaims || !hiddenByClaim(entry))
      .sort(byName);
  }

  // Deletes a map from this browser for good: its document, catalog entry
  // and device preferences. A mark stays behind, so nothing brings the map
  // back: a sync or another tab that still has it open, or a cloud listing
  // read before the delete. An account's map also has its cloud copy, and
  // with it its share link, deleted by the cloud workspace (see
  // `deleteCloudCopies` in project-sync.ts). `elsewhere`: the account
  // deleted it on another device, so no cloud copy is left to delete.
  async remove(
    id: string,
    {
      elsewhere = false,
      kept,
      foreign,
    }: { elsewhere?: boolean; kept?: string; foreign?: boolean } = {},
  ) {
    await this.markDeleted(id, { elsewhere, kept, foreign });
    if (this.#latest === id) this.#latest = undefined;
    this.#memoryEntries.delete(id);
    this.#volatile.delete(id);
    this.#registeredCloud.delete(id);
    this.#attemptedCloud.delete(id);
    this.#cloudVersions.delete(id);
    for (const key of this.#memoryPreferences.keys())
      if (key.startsWith(`project/${id}/`)) this.#memoryPreferences.delete(key);
    await this.#catalog.remove(id);
    this.#announce();
    // A tab that holds the map open closes its copy when asked; one that
    // doesn't in time leaves it behind, hidden by the mark, until it drops
    // the map and deletes it again.
    await deleteDatabase(this.names.project(id), this.#timeoutMs).catch(
      () => {},
    );
  }

  // The mark alone, first thing when a delete is confirmed: even if the tab
  // closes before `remove` runs, the map is gone from the list, can't be
  // opened, and its cloud copy is still deleted on a later visit.
  async markDeleted(
    id: string,
    {
      elsewhere = false,
      kept,
      foreign,
    }: { elsewhere?: boolean; kept?: string; foreign?: boolean } = {},
  ) {
    this.#assertOpen();
    const mark: DeletedMark = elsewhere
      ? {
          cloud: false,
          elsewhere,
          ...(kept && { kept }),
          ...(foreign && { foreign }),
        }
      : { cloud: this.scope.namespace !== ANONYMOUS_NAMESPACE };
    await this.#catalog.updatePreference(
      `${DELETED}${id}`,
      (value) => value ?? mark,
    );
    // Other tabs learn of it now: this one may close before `remove`.
    this.#announce();
  }

  // Keeps what this device holds of a map about to be deleted, history and
  // all, as a new map under a fresh id beside it, named to say so, with the
  // map's own preferences. Gives the new map's id and name. A map deleted on another
  // device keeps this way the changes made here that the cloud never got.
  async keep(id: string, doc: ProjectDocument) {
    this.#assertOpen();
    const kept = crypto.randomUUID();
    const seed = openProjectDocument(kept, [doc.snapshot()]);
    const base = [...(projectName(doc) || "Untitled map")];
    const name = `${base.length > 100 ? `${base.slice(0, 99).join("")}…` : base.join("")} (kept from this device)`;
    renameProject(seed, name);
    await copyMapPreferences(this.preferences, id, this.preferences, kept);
    const handle = await this.#createFromSeed(kept, seed);
    await handle.close();
    return { id: kept, name };
  }

  // Takes back a mark whose delete could not go ahead.
  async unmarkDeleted(id: string) {
    this.#assertOpen();
    await this.#catalog.setPreference(`${DELETED}${id}`, undefined);
    this.#announce();
  }

  async isDeleted(id: string) {
    return (await this.#catalog.preference(`${DELETED}${id}`)) !== undefined;
  }

  // The maps deleted here, each with whether its cloud copy is still to go
  // and whether it was deleted on another device.
  async deleted(): Promise<Map<string, DeletedMark>> {
    this.#assertOpen();
    return new Map(
      (await this.#catalog.preferences(DELETED)).map(([key, value]) => {
        const mark = value as DeletedMark | undefined;
        return [
          key.slice(DELETED.length),
          {
            cloud: !!mark?.cloud,
            ...(mark?.elsewhere && { elsewhere: true }),
            ...(typeof mark?.kept === "string" && { kept: mark.kept }),
            ...(mark?.foreign && { foreign: true }),
          },
        ];
      }),
    );
  }

  // The cloud copy of a deleted map is gone.
  async markCloudDeleted(id: string) {
    this.#assertOpen();
    await this.#catalog.setPreference(`${DELETED}${id}`, { cloud: false });
  }

  // The maps imported here under a fresh id because the id their backups
  // name was taken elsewhere (another account's, or another map's in the
  // cloud): each such id, with the id the map took instead. Links to the old
  // id lead to the new one; see import-reroutes.ts.
  async importedAs(): Promise<Map<string, string>> {
    this.#assertOpen();
    const moved = new Map<string, string>();
    for (const [key, value] of await this.#catalog.preferences(IMPORTED_AS))
      if (typeof value === "string" && isProjectId(value))
        moved.set(key.slice(IMPORTED_AS.length), value);
    return moved;
  }

  async markImportedAs(original: string, id: string) {
    this.#assertOpen();
    await this.#catalog.setPreference(`${IMPORTED_AS}${original}`, id);
  }

  // Nothing uploads an anonymous map, whatever its cloud switch says.
  hasMemoryOnlyProjects() {
    const anonymous = this.scope.namespace === ANONYMOUS_NAMESPACE;
    return [...this.#memoryEntries.values()].some(
      (entry) => anonymous || entry.saving?.cloud === false,
    );
  }

  async latestProject(): Promise<string | undefined> {
    this.#assertOpen();
    // Another tab may have deleted the map this one remembers.
    if (this.#latest && !(await this.isDeleted(this.#latest)))
      return this.#latest;
    const id = await this.#catalog.preference(LATEST_PROJECT);
    if (typeof id !== "string" || !isProjectId(id)) return;
    if (await this.isDeleted(id)) return;
    const entry = await this.#catalog.get(id);
    if (entry) return hiddenByClaim(entry) ? undefined : id;
    return (await this.#recover(id))?.id;
  }

  setLatestProject(id: string) {
    this.#assertOpen();
    this.#latest = id;
    if (this.#volatile.has(id)) return Promise.resolve();
    return this.#catalog.setPreference(LATEST_PROJECT, id);
  }

  // Device-local values, e.g. `project/<uuid>/view`; never project content.
  preference(key: string) {
    this.#assertOpen();
    if (this.#memoryPreferences.has(key))
      return Promise.resolve(this.#memoryPreferences.get(key));
    if (this.#volatile.has(key.split("/")[1]))
      return Promise.resolve(undefined);
    return this.#catalog.preference(`local/${key}`);
  }

  setPreference(key: string, value: unknown) {
    this.#assertOpen();
    this.#memoryPreferences.set(key, value);
    if (this.#volatile.has(key.split("/")[1])) return Promise.resolve();
    return this.#catalog.setPreference(`local/${key}`, value);
  }

  async isRegistered(id: string) {
    return (
      this.#registeredCloud.has(id) ||
      (await this.#catalog.get(id))?.registration === "registered"
    );
  }

  async cloudAttempted(id: string) {
    return (
      this.#attemptedCloud.has(id) ||
      this.#registeredCloud.has(id) ||
      ((await this.#catalog.get(id))?.cloudAttempted ?? false) ||
      (await this.isRegistered(id))
    );
  }

  async markCloudAttempted(id: string) {
    this.#attemptedCloud.add(id);
    if (this.#volatile.has(id)) return;
    await this.#catalog.update(id, (entry) =>
      entry ? { ...entry, cloudAttempted: true } : entry,
    );
  }

  async markUnregistered(id: string) {
    this.#registeredCloud.delete(id);
    this.#attemptedCloud.delete(id);
    this.#cloudVersions.delete(id);
    await this.#catalog.update(id, (entry) =>
      entry
        ? {
            ...entry,
            registration: "pending",
            cloudAttempted: false,
            cloud: undefined,
          }
        : entry,
    );
  }

  // The last cloud version the server reported for this map, if any.
  async cloudVersion(id: string): Promise<CloudMarker | undefined> {
    return this.#volatile.has(id)
      ? this.#cloudVersions.get(id)
      : (await this.#catalog.get(id))?.cloud;
  }

  // A plain overwrite, not "the higher revision wins": a restored database
  // must not pin a revision the cloud has yet to reach. Nothing shows a
  // marker, so nothing is announced.
  async markCloudVersion(id: string, marker?: CloudMarker) {
    if (this.#volatile.has(id)) {
      if (marker) this.#cloudVersions.set(id, marker);
      else this.#cloudVersions.delete(id);
      return;
    }
    await this.#catalog.update(id, (entry) =>
      !entry ||
      (entry.cloud?.revision === marker?.revision &&
        entry.cloud?.head === marker?.head)
        ? entry
        : { ...entry, cloud: marker },
    );
  }

  // When a map was made, as far as this browser knows.
  async createdAt(id: string) {
    this.#assertOpen();
    return (await this.#catalog.get(id))?.createdAt;
  }

  // When a map downloaded from the cloud was made, if before it came here.
  async setCreatedAt(id: string, createdAt: string) {
    this.#assertOpen();
    const { written } = await this.#catalog.update(id, (entry) =>
      entry && createdAt < entry.createdAt ? { ...entry, createdAt } : entry,
    );
    if (written) this.#announce();
  }

  async markRegistered(id: string) {
    this.#assertOpen();
    this.#registeredCloud.add(id);
    if (this.#volatile.has(id)) return;
    const { written } = await this.#catalog.update(id, (entry) =>
      entry && entry.registration !== "registered"
        ? { ...entry, registration: "registered" }
        : entry,
    );
    if (written) this.#announce();
  }

  // Catalog transactions serialize these markers across tabs. The UUID is
  // chosen before copying, so an interrupted/retried claim reuses its target.
  async beginClaim(id: string, ownerId: number) {
    this.#assertOpen();
    const { entry, written } = await this.#catalog.update(id, (entry) =>
      entry && !entry.claim
        ? { ...entry, claim: { ownerId, targetId: id, phase: "pending" } }
        : entry,
    );
    if (written) this.#announce();
    return entry?.claim;
  }

  // A pending marker left by an account that could not register the copy
  // (offline, 5xx) must not bind the map to that account forever.
  async rebindClaim(id: string, ownerId: number) {
    this.#assertOpen();
    const { entry, written } = await this.#catalog.update(id, (entry) =>
      entry?.claim?.phase === "pending" && entry.claim.ownerId !== ownerId
        ? { ...entry, claim: { ownerId, targetId: id, phase: "pending" } }
        : entry,
    );
    if (written) this.#announce();
    return entry?.claim;
  }

  async rerouteClaim(id: string, ownerId: number, targetId: string) {
    this.#assertOpen();
    const { entry, written } = await this.#catalog.update(id, (entry) =>
      entry?.claim?.ownerId === ownerId && entry.claim.targetId === targetId
        ? { ...entry, claim: { ...entry.claim, targetId: crypto.randomUUID() } }
        : entry,
    );
    if (written) this.#announce();
    return entry?.claim;
  }

  // `createdAt`: when the map being copied was made, which the copy keeps.
  async reserveClaim(
    id: string,
    name: string,
    source: string,
    createdAt = new Date().toISOString(),
  ) {
    this.#assertOpen();
    const { entry, written } = await this.#catalog.update(
      id,
      (entry) =>
        entry ?? {
          id,
          name,
          createdAt,
          registration: "pending",
          claimPending: true,
          claimSource: source,
        },
    );
    if (written) this.#announce();
    return entry?.claimSource === source;
  }

  // A claimed copy whose id the cloud refused: its reservation and what was
  // written under it go, so nothing here takes that id for a map, such as
  // an import deciding whether links to it lead elsewhere.
  async abandonClaim(id: string, source: string) {
    this.#assertOpen();
    const entry = await this.#catalog.get(id);
    if (!entry?.claimPending || entry.claimSource !== source) return;
    await this.#catalog.remove(id);
    this.#announce();
    await deleteDatabase(this.names.project(id), this.#timeoutMs).catch(
      () => {},
    );
  }

  async releaseClaim(id: string) {
    this.#assertOpen();
    const { written } = await this.#catalog.update(id, (entry) =>
      entry?.claimPending ? { ...entry, claimPending: false } : entry,
    );
    if (written) this.#announce();
  }

  async completeClaim(
    id: string,
    ownerId: number,
    targetId: string,
    version: string,
  ) {
    this.#assertOpen();
    const { written } = await this.#catalog.update(id, (entry) =>
      entry?.claim?.ownerId === ownerId && entry.claim.targetId === targetId
        ? {
            ...entry,
            claim: { ownerId, targetId, phase: "complete", version },
          }
        : entry,
    );
    if (written) this.#announce();
  }

  // Fires for catalog changes made in this or another tab.
  onCatalogChange(listener: () => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // Closes this tab's connections only; stored data and other tabs are untouched.
  async close() {
    if (this.#closed) return;
    this.detach();
    this.#closed = true;
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.allSettled(
      sessions.map(({ session }) => session.then((open) => open.close())),
    );
    this.#catalog.close();
  }

  // Fence channels/listeners immediately; a failed flush can keep the document
  // in memory for recovery without exposing it in the next workspace.
  detach() {
    this.#detached = true;
    this.#channel?.close();
    this.#listeners.clear();
    for (const { session } of this.#sessions.values())
      void session.then((open) => open.detachRelay()).catch(() => {});
  }

  setRelaysPaused(paused: boolean) {
    if (this.#detached || this.#closed) return;
    this.#relaysPaused = paused;
    for (const { session } of this.#sessions.values())
      void session
        .then((open) => {
          if (this.#detached || this.#relaysPaused) open.detachRelay();
          else open.resumeRelay();
        })
        .catch(() => {});
  }

  #assertOpen() {
    if (this.#closed || this.#detached)
      throw new Error("The project repository is closed.");
  }

  async #acquire(
    id: string,
    initialSnapshot?: Uint8Array,
  ): Promise<ProjectHandle> {
    this.#assertOpen();
    let record = this.#sessions.get(id);
    if (!record) {
      const session = new ProjectSession(
        id,
        this.names.project(id),
        this.#timeoutMs,
        (changed) => this.#metadataChanged(changed),
        () => this.#saving(id),
      );
      const created: SessionRecord = {
        refs: 0,
        session: session.hydrate(initialSnapshot).then(() => session),
      };
      created.session.catch(() => {
        if (this.#sessions.get(id) === created) this.#sessions.delete(id);
      });
      this.#sessions.set(id, created);
      record = created;
    }
    record.refs++;
    const current = record;
    const session = await current.session.catch((error) => {
      current.refs--;
      throw error;
    });
    if (this.#detached || this.#relaysPaused) session.detachRelay();
    return new Handle(
      session,
      () => this.#release(id, current, session),
      () => this.#queueRefresh(session),
    );
  }

  async #release(id: string, record: SessionRecord, session: ProjectSession) {
    if (--record.refs > 0 || !session.saving.local) return session.durability();
    if (this.#sessions.get(id) === record) this.#sessions.delete(id);
    return session.close();
  }

  #metadataChanged(session: ProjectSession) {
    if (!session.saving.local) this.#volatile.add(session.id);
    else this.#volatile.delete(session.id);
    if (this.#pendingImports.has(session.id)) return;
    const name = projectName(session.doc);
    if (name === undefined) return;

    this.#queueRefresh(session).catch(() => {});
  }

  #queueRefresh(session: ProjectSession) {
    const refresh = session.metadata.then(() => this.#refresh(session));
    session.metadata = refresh.catch(() => {});
    return refresh;
  }

  // Waits for document commits, so the index never points at unsaved content.
  async #refresh(session: ProjectSession) {
    await session.settled();
    if (session.durability().status === "unsaved") return;
    const name = projectName(session.doc);
    if (name === undefined) return;
    // A deleted map still open somewhere stays out of the catalog.
    if (await this.isDeleted(session.id)) return;
    const saving = session.saving;
    if (!saving.local) {
      const previous = await this.#catalog.get(session.id);
      if (previous?.registration === "registered")
        this.#registeredCloud.add(session.id);
      if (previous?.cloudAttempted) this.#attemptedCloud.add(session.id);
      if (previous?.cloud) this.#cloudVersions.set(session.id, previous.cloud);
      this.#memoryEntries.set(session.id, {
        id: session.id,
        name,
        createdAt: previous?.createdAt ?? new Date().toISOString(),
        registration: this.#registeredCloud.has(session.id)
          ? "registered"
          : "pending",
        saving,
      });
      await this.#catalog.remove(session.id);
      session.registered = false;
      this.#announce();
      return;
    }
    this.#memoryEntries.delete(session.id);
    const ready =
      session.registered || readProject(session.doc).status === "ready";
    const { entry, written } = await this.#catalog.update(
      session.id,
      (entry) => {
        if (entry) {
          const claim = entry.claim;
          const stale =
            claim?.phase === "complete" &&
            claim.version !== undefined &&
            claim.version !== session.doc.version() &&
            !claim.stale;
          if (stale) entry = { ...entry, claim: { ...claim, stale } };
          return entry.name === name &&
            entry.saving?.local === saving.local &&
            entry.saving?.cloud === saving.cloud
            ? entry
            : { ...entry, name, saving };
        }
        if (!ready) return;
        return {
          id: session.id,
          name,
          saving,
          createdAt: new Date().toISOString(),
          registration: this.#registeredCloud.has(session.id)
            ? "registered"
            : "pending",
          cloud: this.#cloudVersions.get(session.id),
        };
      },
    );
    if (entry) {
      // The catalog holds the marker again.
      this.#cloudVersions.delete(session.id);
      session.registered = true;
      session.catalogName = entry.name;
    }
    if (written) this.#announce();
  }

  async #storedProjects() {
    const idb = factory();
    if (typeof idb.databases !== "function") return;
    const { projectPrefix } = this.names;
    const ids = new Set<string>();
    for (const { name } of await idb.databases()) {
      const id = name?.startsWith(projectPrefix)
        ? name.slice(projectPrefix.length)
        : "";
      if (isProjectId(id)) ids.add(id);
    }
    return ids;
  }

  async #recover(id: string) {
    if (
      this.#pendingImports.has(id) ||
      (await this.#catalog.preference(pendingImportKey(id))) ||
      (await this.isDeleted(id))
    )
      return;
    const stored = await readStoredView(
      this.names.project(id),
      id,
      this.#timeoutMs,
    );
    if (stored === undefined) return;
    const { name } = stored;
    const saving = await this.#saving(id);
    const { entry, written } = await this.#catalog.update(
      id,
      (entry) =>
        entry ?? {
          id,
          name,
          saving,
          createdAt: new Date().toISOString(),
          registration: "pending",
        },
    );
    if (written) this.#announce();
    return entry;
  }

  #announce() {
    this.#channel?.postMessage("catalog");
    this.#emit();
  }

  #emit() {
    if (this.#detached || this.#closed) return;
    for (const listener of this.#listeners) listener();
  }
}
