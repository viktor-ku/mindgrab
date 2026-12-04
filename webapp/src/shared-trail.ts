import { z } from "zod";

// What a share link's history entry keeps, beside the address: the shared
// maps opened on the way to it, so a trail can lead back, and how the map
// looked when it was left for a linked one, so Back finds it that way again.
// History keeps it across a reload, but it can hold anything by then, so
// what does not read is dropped.
const step = z.object({
  token: z.string().min(1),
  name: z.string(),
  // The parent's place in the tab's history: Back reaches it when this
  // entry comes right after it.
  index: z.number().int(),
});
export type SharedTrailStep = z.infer<typeof step>;

const look = z.object({
  left: z.number(),
  top: z.number(),
  zoom: z.number().positive(),
  selected: z.string().optional(),
  collapsed: z.array(z.string()),
});
export type SharedLook = z.infer<typeof look>;

const entry = z.object({
  sharedTrail: z.array(step).catch([]),
  sharedLook: look.optional().catch(undefined),
});
export type SharedEntry = z.infer<typeof entry>;

export function readSharedEntry(state: unknown): SharedEntry {
  const parsed = entry.safeParse(
    state && typeof state === "object" ? state : {},
  );
  return parsed.success ? parsed.data : { sharedTrail: [] };
}
