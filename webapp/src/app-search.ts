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
    .preprocess(
      // An address may repeat it (the first counts), and the router reads
      // JSON-like values (7, true, {}) as such: still a map asked for.
      (value) => {
        const first = Array.isArray(value) ? value[0] : value;
        return first === undefined || first === "" || typeof first === "string"
          ? first
          : JSON.stringify(first);
      },
      z
        .string()
        // Spaces around a pasted id, and any length: still a map asked for.
        .transform((text) => text.trim().slice(0, 200))
        // Ids are lowercase; one typed or pasted in capitals still names it.
        .transform((text) =>
          /^[0-9a-f-]{36}$/i.test(text) ? text.toLowerCase() : text,
        )
        .pipe(z.string().min(1))
        .optional(),
    )
    .catch(undefined),
  preferences: z.literal(true).optional().catch(undefined),
  tab: z.enum(PREFERENCE_TABS).optional().catch(undefined),
});
export type AppSearch = z.infer<typeof appSearchSchema>;
