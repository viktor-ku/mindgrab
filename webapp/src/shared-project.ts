import { z } from "zod";
import { backendEndpoint } from "./backend";
import { DEFAULT_LINK_STYLE } from "./mind-map";
import { LinkStyleSchema } from "./preferences";

// Anyone holding a project's share link may view it. These requests carry no
// session or account, so viewing never touches the viewer's own projects.

const shared = z.object({
  projectId: z.string().uuid(),
  name: z.string().nullable(),
  revision: z.string().regex(/^(0|[1-9][0-9]*)$/),
  encoding: z.literal("loro-snapshot"),
  data: z.string(),
  // How the owner chose to draw this map's lines.
  linkStyle: LinkStyleSchema.catch(DEFAULT_LINK_STYLE),
});
export type SharedSnapshot = z.infer<typeof shared>;

export class SharedProjectError extends Error {
  readonly kind: "missing" | "retry";
  constructor(kind: "missing" | "retry") {
    super(
      kind === "missing"
        ? "This link is no longer shared."
        : "Could not load the shared project.",
    );
    this.name = "SharedProjectError";
    this.kind = kind;
  }
}

export function shareUrl(token: string) {
  return new URL(`/s/${token}`, window.location.origin).toString();
}

// Reads `method` for the share link `token`, as anyone holding it may.
async function readShared(method: string, token: string, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(backendEndpoint(`/api/${method}.php`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      credentials: "omit",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SharedProjectError("retry");
  }
  if (response.status === 404 || response.status === 400)
    throw new SharedProjectError("missing");
  if (!response.ok) throw new SharedProjectError("retry");
  return (await response.json()) as unknown;
}

export async function fetchSharedProject(token: string, signal?: AbortSignal) {
  return shared.parse(await readShared("getSharedProject", token, signal));
}

// The maps a shared map's ideas link to that its viewers may open: the
// owner's maps that are shared too, each with its own link. A linked map that
// is not listed shows as private.
const sharedMaps = z.object({
  maps: z.array(
    z.object({
      projectId: z.string().uuid(),
      name: z.string().nullable(),
      token: z.string(),
    }),
  ),
});
export type SharedMap = z.infer<typeof sharedMaps>["maps"][number];

export async function fetchSharedMaps(token: string, signal?: AbortSignal) {
  return sharedMaps.parse(await readShared("getSharedMaps", token, signal))
    .maps;
}

// Revision notifications; the socket closes once the link is revoked.
export function sharedProjectSocket(token: string) {
  const url = new URL(backendEndpoint(`/ws/share/${token}`));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url);
}
