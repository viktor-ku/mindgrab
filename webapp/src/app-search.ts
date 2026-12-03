import { z } from "zod";
import { isProjectId } from "./project-document";

// The editor's address carries the open map and what is open over it, so a
// reload or a link opens them again: `/?map=<id>&preferences=true&tab=colors`.
export const PREFERENCE_TABS = [
  "saving",
  "appearance",
  "colors",
  "connections",
  "shortcuts",
  "privacy",
] as const;
export type PreferenceTab = (typeof PREFERENCE_TABS)[number];

// The editor route's typed search. A value it does not know is dropped rather
// than failing the page (an unknown tab shows saving), and other parameters,
// such as a sign-in error, pass through untouched.
export const appSearchSchema = z.looseObject({
  map: z.string().refine(isProjectId).optional().catch(undefined),
  preferences: z.literal(true).optional().catch(undefined),
  tab: z.enum(PREFERENCE_TABS).optional().catch(undefined),
});
export type AppSearch = z.infer<typeof appSearchSchema>;
