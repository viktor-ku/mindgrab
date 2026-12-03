import { z } from "zod";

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
  // Any text is kept, so an address naming no map here (a mistyped or
  // malformed id) says so instead of opening the usual map silently. Only
  // ids this browser lists are ever opened.
  map: z
    .string()
    .min(1)
    .max(200)
    // Ids are lowercase; one typed or pasted in capitals still names it.
    .transform((text) =>
      /^[0-9a-f-]{36}$/i.test(text) ? text.toLowerCase() : text,
    )
    .optional()
    .catch(undefined),
  preferences: z.literal(true).optional().catch(undefined),
  tab: z.enum(PREFERENCE_TABS).optional().catch(undefined),
});
export type AppSearch = z.infer<typeof appSearchSchema>;
