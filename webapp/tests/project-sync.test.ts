import { afterEach, expect, test } from "bun:test";
import { LoroApi, SyncError } from "../src/loro-api";
import type { CloudSnapshot } from "../src/loro-api";
import {
  createProjectDocument,
  editNodeText,
  openProjectDocument,
} from "../src/project-document";
import type { SavingPreferences } from "../src/preferences";
import type { ProjectDocument } from "../src/project-document";
import type {
  CloudMarker,
  ProjectHandle,
  ProjectRepository,
} from "../src/project-repository";
import { ProjectSync } from "../src/project-sync";
const controllers: ProjectSync[] = [];
const docs: ProjectDocument[] = [];
afterEach(() => {
  for (const sync of controllers.splice(0)) sync.destroy();
  for (const doc of docs.splice(0)) doc.destroy();
});
const keep = (doc: ProjectDocument) => {
  docs.push(doc);
  return doc;
};
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
type Held = { revision?: string; since: string };
// The cloud as the webapp sees it.
class Server extends LoroApi {
  doc: ProjectDocument;
  merges: Uint8Array[] = [];
  reads: Held[] = [];
  registrations = 0;
  deletions = 0;
  // Moves with every change to the cloud copy and never starts over.
  revision = 0;
  // Document bytes sent to the client.
  downloaded = 0;
  lost = false;
  // The account deleted the map, on another device.
  gone = false;
  mergeGate?: Promise<void>;
  constructor(id: string) {
    super();
    this.doc = keep(openProjectDocument(id));
  }
  #reply(
    encoding: CloudSnapshot["encoding"],
    data: Uint8Array = new Uint8Array(),
    head?: string,
  ): CloudSnapshot {
    this.downloaded += data.length;
    return {
      projectId: this.doc.id,
      revision: String(this.revision),
      encoding,
      data: Buffer.from(data).toString("base64"),
      ...(head === undefined ? {} : { head }),
      durable: true,
    };
  }
  // Starts the counters over, to measure what follows.
  restart() {
    this.merges = [];
    this.reads = [];
    this.downloaded = 0;
  }
  // A save, from this client or from another device.
  receive(bytes: Uint8Array) {
    const before = this.doc.version();
    this.doc.merge(bytes);
    if (this.doc.version() !== before) this.revision++;
  }
  override async register(id: string) {
    this.registrations++;
    return {
      projectId: id,
      schemaVersion: 1 as const,
      format: "mindgrab-loro-v1" as const,
      name: null,
    };
  }
  override async list() {
    return [
      {
        projectId: this.doc.id,
        schemaVersion: 1 as const,
        format: "mindgrab-loro-v1" as const,
        name: null,
        revision: String(this.revision),
      },
    ];
  }
  #refuse() {
    if (this.gone) throw new SyncError("Gone", "blocked", "project_deleted");
  }
  override async changes(_id: string, held: Held) {
    this.reads.push(held);
    this.#refuse();
    const { doc } = this;
    if (held.revision === String(this.revision))
      return this.#reply("loro-update");
    if (!doc.ready) return this.#reply("loro-snapshot");
    const head = doc.head();
    const snapshot = doc.snapshot();
    const version = head === undefined ? undefined : doc.versionAt(held.since);
    if (version) {
      const updates =
        version.join(",") === doc.version()
          ? new Uint8Array()
          : doc.updatesSince(version);
      if (updates.length < snapshot.length)
        return this.#reply("loro-update", updates, head);
    }
    return this.#reply("loro-snapshot", snapshot, head);
  }
  override async merge(_id: string, bytes: Uint8Array) {
    this.#refuse();
    // The backend's 409 for a different map saved under this one's id.
    if (this.doc.ready && this.doc.native().unrelated(bytes))
      throw new SyncError("Conflict", "blocked", "unrelated_history");
    this.merges.push(bytes.slice());
    try {
      this.receive(bytes);
    } catch {
      // The backend's 422 for changes that build on history it does not hold.
      throw new SyncError("Rejected", "blocked", "missing_dependencies");
    }
    await this.mergeGate;
    if (this.lost) {
      this.lost = false;
      throw new Error("Lost response");
    }
    return this.#reply("loro-update", undefined, this.doc.head());
  }
  override async remove() {
    this.deletions++;
    this.revision++;
    this.doc = keep(openProjectDocument(this.doc.id));
  }
}
// The catalog's part in syncing. Two tabs on one map share one of these.
function repository(id: string) {
  let attempted = false;
  let registered = false;
  let cloud: CloudMarker | undefined;
  // The marks deleted maps leave, and whether each cloud copy is still to go.
  const deleted = new Map<string, { cloud: boolean }>();
  // The maps deleted here because they were deleted on another device.
  const removed: string[] = [];
  // The maps kept of maps deleted elsewhere: what each held when kept.
  const kept: { from: string; texts: string[] }[] = [];
  // The map kept of each map removed, if any.
  const marks = new Map<string, string | undefined>();
  return {
    removed,
    marks,
    // The account's preferences, taken up from the cloud.
    preferences: {
      sync: async () => {},
      // No map has its own saving.
      levels: async () => ({ global: {}, map: {} }),
    },
    kept,
    keep: async (map: string, doc: ProjectDocument) => {
      kept.push({
        from: map,
        texts: doc.view().nodes.map((node) => node.text),
      });
      return { id: "kept-id", name: "Planning (kept from this device)" };
    },
    remove: async (
      map: string,
      { elsewhere = false, kept }: { elsewhere?: boolean; kept?: string } = {},
    ) => {
      if (elsewhere) removed.push(map);
      marks.set(map, kept);
      deleted.set(map, { cloud: !elsewhere });
    },
    scope: { namespace: "account-1" },
    names: { catalog: `test/${id}` },
    // What `remove` leaves behind for an account's map.
    markDeleted: (map: string) => deleted.set(map, { cloud: true }),
    isDeleted: async (map: string) => deleted.has(map),
    deleted: async () => new Map(deleted),
    markCloudDeleted: async (map: string) => {
      deleted.set(map, { cloud: false });
    },
    unmarkDeleted: async (map: string) => {
      deleted.delete(map);
    },
    isRegistered: async () => registered,
    createdAt: async () => "2026-01-01T00:00:00.000Z",
    cloudAttempted: async () => attempted,
    markCloudAttempted: async () => {
      attempted = true;
    },
    markRegistered: async () => {
      registered = true;
    },
    markUnregistered: async () => {
      attempted = false;
      registered = false;
      cloud = undefined;
    },
    cloudVersion: async () => cloud,
    markCloudVersion: async (_id: string, marker?: CloudMarker) => {
      cloud = marker;
    },
  };
}
interface Attachment {
  repo?: ReturnType<typeof repository>;
  // The revision a listing reported, as a workspace pass hands it over.
  revision?: string;
  // Syncs by itself, as the open map does, and keeps its socket's listener.
  live?: boolean;
}
function attach(
  doc: ProjectDocument,
  server: Server,
  { repo = repository(doc.id), revision, live = false }: Attachment = {},
) {
  // Where the map is kept comes from its preferences, outside the document.
  const listeners = new Set<(saving: SavingPreferences) => void>();
  const handle = {
    id: doc.id,
    doc,
    saving: { local: true, cloud: true },
    onSaving(listener: (saving: SavingPreferences) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush: async () => {},
    refreshMetadata: async () => {},
  };
  const setSaving = (saving: SavingPreferences) => {
    handle.saving = saving;
    for (const listener of listeners) listener(saving);
  };
  const socket: { notify?: (synced: boolean, revision?: string) => void } = {};
  const sync = new ProjectSync(
    handle as unknown as ProjectHandle,
    repo as unknown as ProjectRepository,
    {
      api: server,
      manual: !live,
      revision,
      provider: () => ({
        connect() {},
        disconnect() {},
        destroy() {},
        on(name: string, listener: (...event: never[]) => void) {
          if (name === "sync") socket.notify = listener as typeof socket.notify;
        },
      }),
    },
  );
  controllers.push(sync);
  return { sync, setSaving, repo, socket };
}
function fixture(options?: Attachment) {
  const doc = keep(
    createProjectDocument(crypto.randomUUID(), "Planning", {
      text: "Shared 🌲",
    }),
  );
  const root = doc.view().roots[0];
  const server = new Server(doc.id);
  return { doc, root, server, ...attach(doc, server, options) };
}

test("edits received during an in-flight merge are uploaded by the same sync", async () => {
  const { doc, root, server, sync } = fixture();
  const pending = gate();
  server.mergeGate = pending.promise;
  const running = sync.syncNow();
  while (!server.merges.length) await Bun.sleep(1);
  editNodeText(doc, root, 0, 0, "During upload ");
  expect(sync.status.status).toBe("saving");
  pending.resolve();
  await running;
  expect(server.merges).toHaveLength(2);
  expect(sync.status.status).toBe("saved");
  expect(server.doc.view()).toEqual(doc.view());
});
test("private projects never register or upload, including manual retry", async () => {
  const { doc, root, server, sync, setSaving } = fixture();
  setSaving({ local: false, cloud: false });
  await sync.syncNow();
  editNodeText(doc, root, 0, 0, "Private ");
  sync.retry();
  await sync.syncNow();
  expect(server.registrations).toBe(0);
  expect(server.merges).toHaveLength(0);
  expect(server.deletions).toBe(0);
  expect(sync.status.status).toBe("disabled");
});

test("changes the cloud never got are kept in a new map when the map is deleted on another device", async () => {
  const { doc, root, server, sync, repo } = fixture();
  editNodeText(doc, root, 0, 0, "Saved ");
  await sync.syncNow();
  server.gone = true;
  // Made here, offline or while the other device deleted the map.
  editNodeText(doc, root, 0, 0, "Late ");
  await sync.syncNow();
  expect(repo.kept).toEqual([
    { from: doc.id, texts: [doc.view().nodes[0].text] },
  ]);
  expect(repo.kept[0].texts[0]).toStartWith("Late Saved ");
  expect(repo.removed).toEqual([doc.id]);
  expect(repo.marks.get(doc.id)).toBe("kept-id");
  expect(sync.status.status).toBe("disabled");
});

test("a cloud copy that is a different map under this map's id is not merged: this device's map is kept whole beside it", async () => {
  const { doc, server, sync, repo } = fixture();
  // Another device saved a map of its own under this id, such as a backup
  // of this one imported there.
  server.receive(
    createProjectDocument(doc.id, "Planning", { text: "Theirs" }).snapshot(),
  );
  await sync.syncNow();
  expect(repo.kept).toEqual([{ from: doc.id, texts: ["Shared 🌲"] }]);
  expect(repo.removed).toEqual([doc.id]);
  expect(repo.marks.get(doc.id)).toBe("kept-id");
  expect(doc.view().nodes.map((node) => node.text)).toEqual(["Shared 🌲"]);
  expect(server.doc.view().nodes.map((node) => node.text)).toEqual(["Theirs"]);
  expect(server.merges).toHaveLength(0);
  expect(sync.status.status).toBe("disabled");
});
