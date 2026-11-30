import { afterAll, beforeEach, expect, test } from "bun:test";

// A page's root element and this browser's storage, as far as a theme needs.
const attributes = new Map<string, string>();
const storage = new Map<string, string>();
let blocked = false;
const originalGlobals = Object.getOwnPropertyDescriptors(globalThis);
Object.defineProperties(globalThis, {
  document: {
    configurable: true,
    value: {
      documentElement: {
        setAttribute: (name: string, value: string) =>
          attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
    },
  },
  localStorage: {
    configurable: true,
    value: {
      getItem: (key: string) => {
        if (blocked) throw new Error("blocked");
        return storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error("blocked");
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        if (blocked) throw new Error("blocked");
        storage.delete(key);
      },
    },
  },
});
afterAll(() => {
  for (const key of ["document", "localStorage"]) {
    const descriptor = originalGlobals[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

// The theme this browser wore last is remembered before the module loads.
storage.set("mindgrab/theme", "dark");
const { applyTheme, seedTheme, theme, THEME_FROM_ACCOUNT_KEY, THEME_KEY } =
  await import("../src/theme");

beforeEach(() => {
  blocked = false;
});

test("a page starts in the theme the browser wore last", () => {
  expect(THEME_KEY).toBe("mindgrab/theme");
  expect(theme()).toBe("dark");
  expect(attributes.get("data-theme")).toBe("dark");
});

test("a theme is worn on the root and remembered; the device's is neither", () => {
  applyTheme("light");
  expect(theme()).toBe("light");
  expect(attributes.get("data-theme")).toBe("light");
  expect(storage.get(THEME_KEY)).toBe("light");
  // Following the device leaves the stylesheet to choose, on the next load too.
  applyTheme("system");
  expect(theme()).toBe("system");
  expect(attributes.has("data-theme")).toBe(false);
  expect(storage.has(THEME_KEY)).toBe(false);
});

test("a theme is still worn where storage is blocked", () => {
  blocked = true;
  applyTheme("dark");
  expect(theme()).toBe("dark");
  expect(attributes.get("data-theme")).toBe("dark");
  expect(storage.has(THEME_KEY)).toBe(false);
});

test("only a theme chosen here while signed out is given to an account", () => {
  applyTheme("dark");
  expect(seedTheme()).toBe("dark");
  // An account's theme, taken from it or chosen while signed in, stays its.
  applyTheme("light", "account");
  expect(theme()).toBe("light");
  expect(seedTheme()).toBe("system");
  expect(storage.get(THEME_FROM_ACCOUNT_KEY)).toBe("1");
  // Chosen here again, signed out, it may go to the next account.
  applyTheme("dark");
  expect(seedTheme()).toBe("dark");
  expect(storage.has(THEME_FROM_ACCOUNT_KEY)).toBe(false);
});

test("an account's theme is never left looking like one chosen here", () => {
  applyTheme("dark");
  // Storage fills up once the mark is written: the theme stays the old one,
  // marked as an account's, so it is not given away after a reload.
  let writes = 0;
  const setItem = localStorage.setItem;
  localStorage.setItem = (key: string, value: string) => {
    if (++writes > 1) throw new Error("full");
    setItem(key, value);
  };
  try {
    applyTheme("light", "account");
  } finally {
    localStorage.setItem = setItem;
  }
  expect(storage.get(THEME_FROM_ACCOUNT_KEY)).toBe("1");
  expect(storage.get(THEME_KEY)).toBe("dark");
});
