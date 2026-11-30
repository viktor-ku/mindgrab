import { createSignal } from "solid-js";
import type { Theme } from "./generated/mindgrab-state/model";

// The theme the app wears: light, dark, or whichever the device asks for.
// Which one is the person's preference, kept with their others (see
// preferences.ts). The stylesheet does the rest: `data-theme` on the root
// holds it to light or dark, and without it `prefers-color-scheme` decides
// (see index.css).
//
// The browser also remembers the theme it wore last, so the next load wears
// it from the first paint, before any preference has loaded: public/theme.js
// reads the same key.
export type { Theme };
export const THEME_KEY = "mindgrab/theme";

function remembered(): Theme {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

function wear(theme: Theme) {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

const [theme, setTheme] = createSignal<Theme>(remembered());
// A page that loaded without public/theme.js still starts in its theme.
wear(theme());
// The theme this browser wears.
export { theme };

export function applyTheme(next: Theme) {
  setTheme(next);
  wear(next);
  try {
    if (next === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, next);
  } catch {
    // Storage is unavailable: the theme holds until the page reloads.
  }
}
