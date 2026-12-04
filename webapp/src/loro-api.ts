import type { QueryClient } from "@tanstack/solid-query";
import {
  createQueryClient,
  executeMutation,
  fetchScopedQuery,
} from "./query-client";
import { z } from "zod";
import { backendEndpoint } from "./backend";
import { parsePreferenceRow } from "./preferences";
import type { PreferenceChanges } from "./preferences";

const sequence = z.string().regex(/^(0|[1-9][0-9]*)$/);
const projectId = z.string().uuid();
const record = z.object({
  projectId,
  schemaVersion: z.literal(1),
  format: z.literal("mindgrab-loro-v1"),
  name: z.string().nullable(),
  // Listed projects report their last committed change; registration does not.
  updatedAt: z.string().optional(),
  // Listed projects also say when they were made, if the cloud knows.
  createdAt: z.string().datetime().optional(),
});
// Listed projects also name the cloud copy's revision.
const listed = record.extend({ revision: sequence });
// What a read or a save answers. A "loro-snapshot" carries the complete
// document, or nothing while the cloud has none. A "loro-update" carries only
// changes: with a `head`, those the cloud copy has beyond what the request
// named; without one, the copy has not moved since the revision named.
const snapshot = z.object({
  projectId,
  revision: sequence,
  encoding: z.enum(["loro-snapshot", "loro-update"]),
  data: z.string(),
  // Names the cloud copy's version, as `ProjectDocument.head` does.
  head: z.string().max(4096).optional(),
  durable: z.literal(true),
});
const shareLink = z.object({ projectId, token: z.string().nullable() });
const shareLinks = z.object({ links: z.array(shareLink) });
// The most maps `shareLinks` asks about at once.
export const MAX_LISTED_SHARE_LINKS = 100;
export type CloudProject = z.infer<typeof listed>;
export type CloudSnapshot = z.infer<typeof snapshot>;

export class SyncError extends Error {
  readonly kind: "retry" | "auth" | "blocked";
  readonly code?: string;
  constructor(
    message: string,
    kind: "retry" | "auth" | "blocked" = "retry",
    code?: string,
  ) {
    super(message);
    this.name = "SyncError";
    this.kind = kind;
    this.code = code;
  }
}

export function decodeBase64(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}

// Cookie credentials and ownership are outside the Loro document. One client per scope.
export class LoroApi {
  readonly endpoint: typeof backendEndpoint;
  readonly fetcher: typeof fetch;
  readonly ownerId?: number;
  readonly queryClient: QueryClient;
  readonly #lifetimes = new WeakMap<AbortSignal, string>();
  constructor(
    endpoint = backendEndpoint,
    fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    ownerId?: number,
    queryClient = createQueryClient(),
  ) {
    this.endpoint = endpoint;
    this.fetcher = fetcher;
    this.ownerId = ownerId;
    this.queryClient = queryClient;
  }

  #key(signal: AbortSignal, operation: string, id?: string) {
    let lifetime = this.#lifetimes.get(signal);
    if (!lifetime) {
      lifetime = crypto.randomUUID();
      this.#lifetimes.set(signal, lifetime);
    }
    return [
      "cloud",
      this.endpoint("/"),
      this.ownerId ?? null,
      lifetime,
      operation,
      id ?? null,
    ] as const;
  }

  #read<T>(
    operation: string,
    signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<T>,
    id?: string,
  ) {
    return fetchScopedQuery(
      this.queryClient,
      this.#key(signal, operation, id),
      signal,
      read,
    );
  }

  // `fresh`: for a new map, such as an import or a claimed copy, which may
  // not take the id of a map the account deleted (a "project_id_conflict"):
  // the deleted map's other devices would merge its history into it.
  // `createdAt`: when the map was made, which the account's other devices
  // show rather than when it reached them.
  register(
    id: string,
    signal: AbortSignal,
    { fresh = false, createdAt }: { fresh?: boolean; createdAt?: string } = {},
  ) {
    return executeMutation(
      this.queryClient,
      {
        mutationKey: this.#key(signal, "register", id),
        mutationFn: () => this.#register(id, signal, fresh, createdAt),
      },
      undefined,
    );
  }

  // `keptOut`: the map only leaves the cloud, its cloud saving turned off,
  // and turning it on again brings it back. Otherwise the map was deleted,
  // and no device brings it back under its id.
  async remove(
    id: string,
    signal: AbortSignal,
    { keptOut = false }: { keptOut?: boolean } = {},
  ) {
    await this.#json("deleteProject.php", { projectId: id, keptOut }, signal);
  }

  list(signal: AbortSignal) {
    return this.#read("catalog", signal, (signal) => this.#list(signal));
  }

  // One page of this account's projects, most recently changed first.
  recent(signal: AbortSignal) {
    return this.#read(
      "recent",
      signal,
      async (signal) =>
        z
          .object({ projects: z.array(listed) })
          .parse(
            await this.#json(
              "listProjects.php",
              { limit: 20, recent: true },
              signal,
            ),
          ).projects,
    );
  }

  // What the cloud copy holds beyond `since`, a head this device holds ("" for
  // nothing), or word that it has not moved since `revision`.
  changes(
    id: string,
    held: { revision?: string; since: string },
    signal: AbortSignal,
  ): Promise<CloudSnapshot> {
    return this.#read(
      // Reads that hold different versions get different answers, so they
      // must not share one request.
      `changes ${held.revision ?? ""} ${held.since}`,
      signal,
      (signal) => this.#readSnapshot({ projectId: id, ...held }, signal),
      id,
    );
  }

  // The complete cloud copy.
  async snapshot(id: string, signal: AbortSignal) {
    const reply = await this.changes(id, { since: "" }, signal);
    if (reply.encoding !== "loro-snapshot")
      throw new SyncError("Cloud saving is unavailable. Retrying…");
    return reply;
  }

  // The project's view-only link token, or null while the project is private.
  async shareLink(id: string, signal: AbortSignal) {
    return shareLink.parse(
      await this.#json("getShareLink.php", { projectId: id }, signal),
    ).token;
  }

  // The view-only link tokens of several of the account's maps, by map id.
  // A map that is not in Mindgrab Cloud has no entry.
  async shareLinks(ids: readonly string[], signal: AbortSignal) {
    const links = new Map<string, string | null>();
    for (let start = 0; start < ids.length; start += MAX_LISTED_SHARE_LINKS) {
      const reply = shareLinks.parse(
        await this.#json(
          "listShareLinks.php",
          { projectIds: ids.slice(start, start + MAX_LISTED_SHARE_LINKS) },
          signal,
        ),
      );
      for (const link of reply.links) links.set(link.projectId, link.token);
    }
    return links;
  }

  async setShareLink(id: string, enabled: boolean, signal: AbortSignal) {
    return shareLink.parse(
      await this.#json("setShareLink.php", { projectId: id, enabled }, signal),
    ).token;
  }

  // Every preference the account has set, each checked against its name.
  async preferences(signal: AbortSignal) {
    const { preferences } = z
      .object({ preferences: z.array(z.unknown()) })
      .parse(await this.#json("listPreferences.php", {}, signal));
    return preferences.flatMap((value) => {
      const row = parsePreferenceRow(value);
      return row ? [row] : [];
    });
  }

  async setPreferences(changes: PreferenceChanges, signal: AbortSignal) {
    await this.#json("setPreferences.php", changes, signal);
  }

  merge(id: string, bytes: Uint8Array, signal: AbortSignal) {
    return executeMutation(
      this.queryClient,
      {
        mutationKey: this.#key(signal, "merge", id),
        mutationFn: async () =>
          this.#parseSnapshot(
            id,
            await this.#request(
              `mergeProject.php?${new URLSearchParams({ projectId: id })}`,
              signal,
              {
                headers: { "Content-Type": "application/octet-stream" },
                body: bytes.slice().buffer,
              },
            ),
          ),
      },
      undefined,
    );
  }

  #parseSnapshot(id: string, value: unknown) {
    const result = snapshot.parse(value);
    if (result.projectId !== id)
      throw new SyncError("Unexpected project snapshot.", "blocked");
    return result;
  }

  async #request(path: string, signal: AbortSignal, init?: RequestInit) {
    signal.throwIfAborted();
    const headers = new Headers(init?.headers);
    if (this.ownerId) headers.set("X-Mindgrab-Account", String(this.ownerId));
    const response = await this.fetcher(this.endpoint(`/api/${path}`), {
      ...init,
      method: "POST",
      headers,
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    signal.throwIfAborted();
    if (!response.ok) {
      const error = await response.json().catch(() => undefined);
      const code = error?.error?.code;
      if (response.status === 401 || code === "account_changed")
        throw new SyncError(
          "Sign in again to resume cloud saving.",
          "auth",
          code,
        );
      // The cloud reads where a map is kept from the account's preferences;
      // one just turned on here may not have reached it yet.
      if (code === "cloud_disabled")
        throw new SyncError("Cloud saving is unavailable. Retrying…");
      // Retrying cannot help until the account stores less, so cloud saving
      // waits for the person.
      if (code === "id_quota_exceeded")
        throw new SyncError(
          "Your account has created as many cloud maps as it can, including deleted ones, so new maps are saved only in this browser. Your other cloud maps keep saving.",
          "blocked",
          code,
        );
      if (code === "quota_exceeded")
        throw new SyncError(
          "Your account has used all of its cloud storage, so changes are no longer saved to the cloud. Delete maps you no longer need, or turn off cloud saving for them, to make room.",
          "blocked",
          code,
        );
      if (response.status === 413 || code === "resource_limit")
        throw new SyncError(
          "This map is too large to save to the cloud.",
          "blocked",
          code,
        );
      if ([400, 403, 404, 409, 422].includes(response.status))
        throw new SyncError(
          "Cloud saving needs attention. Your local work is retained.",
          "blocked",
          code,
        );
      throw new SyncError("Cloud saving is unavailable. Retrying…");
    }
    return response.json();
  }

  #json(path: string, args: unknown, signal: AbortSignal) {
    return this.#request(path, signal, {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
  }

  async #register(
    id: string,
    signal: AbortSignal,
    fresh: boolean,
    createdAt?: string,
  ) {
    const made = createdAt ? Date.parse(createdAt) : Number.NaN;
    const result = record.parse(
      await this.#json(
        "createProject.php",
        {
          projectId: id,
          schemaVersion: 1,
          ...(fresh && { fresh }),
          ...(made >= 0 && { createdAt: made }),
        },
        signal,
      ),
    );
    if (result.projectId !== id)
      throw new SyncError("Unexpected project registration.", "blocked");
    return result;
  }

  async #list(signal: AbortSignal) {
    const projects: CloudProject[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = z
        .object({
          projects: z.array(listed),
          nextCursor: z.string().nullable(),
        })
        .parse(
          await this.#json(
            "listProjects.php",
            { limit: 100, ...(cursor ? { cursor } : {}) },
            signal,
          ),
        );
      projects.push(...page.projects);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor))
        throw new SyncError("Invalid catalog cursor.", "blocked");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return projects;
  }

  async #readSnapshot(
    args: { projectId: string; revision?: string; since?: string },
    signal: AbortSignal,
  ) {
    return this.#parseSnapshot(
      args.projectId,
      await this.#json("getProjectSnapshot.php", args, signal),
    );
  }
}
