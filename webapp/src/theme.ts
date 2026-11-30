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
// Set while the theme worn here is an account's: taken from one, or chosen
// while signed in. Such a theme is never given to another account.
export const THEME_FROM_ACCOUNT_KEY = "mindgrab/theme-from-account";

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

function rememberedFromAccount() {
  try {
    return localStorage.getItem(THEME_FROM_ACCOUNT_KEY) !== null;
  } catch {
    return false;
  }
}

const [theme, setTheme] = createSignal<Theme>(remembered());
let fromAccount = rememberedFromAccount();
// A page that loaded without public/theme.js still starts in its theme.
wear(theme());
// The theme this browser wears.
export { theme };

// Wears a theme: one chosen here while signed out, or an account's.
export function applyTheme(next: Theme, from: "here" | "account" = "here") {
  setTheme(next);
  wear(next);
  fromAccount = from === "account";
  // The mark is set before an account's theme is stored, and dropped only
  // after this browser's own is, so a write that fails halfway never leaves
  // an account's theme looking like one chosen here.
  try {
    if (fromAccount) localStorage.setItem(THEME_FROM_ACCOUNT_KEY, "1");
    if (next === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, next);
    if (!fromAccount) localStorage.removeItem(THEME_FROM_ACCOUNT_KEY);
  } catch {
    // Storage is unavailable: the theme holds until the page reloads.
  }
}

// What an account with no theme takes from this browser: the theme chosen
// here while signed out. One that came from an account stays with it, so
// whoever signs in next on a shared browser does not get it.
export function seedTheme(): Theme {
  return fromAccount ? "system" : theme();
}
