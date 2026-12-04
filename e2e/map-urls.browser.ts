import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContext, Page } from "playwright";
import { chromium } from "playwright";
import type { ViteDevServer } from "vite";
import { createServer } from "vite";
import {
  createChild,
  createProjectDocument,
  type ProjectDocument,
} from "../webapp/src/project-document";
import type { SharedMap } from "../webapp/src/shared-project";
import type { Harness } from "./harness";

// Map addresses in headless Chromium: the open map's id lives in the address,
// `?map=<id>`, and Back and Forward walk the maps opened through map ideas as
// the trail's own back button does. The harness keeps its address in the hash
// here, so the browser's history is the app's.
setDefaultTimeout(30_000);
const webapp = fileURLToPath(new URL("../webapp", import.meta.url));
let server: ViteDevServer;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let errors: Error[];

beforeAll(async () => {
  server = await createServer({
    root: webapp,
    configFile: `${webapp}/vite.config.ts`,
    cacheDir: "node_modules/.vite-browser-tests",
    logLevel: "error",
    server: {
      port: 5199,
      strictPort: false,
      fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    },
    optimizeDeps: {
      entries: [
        `${import.meta.dir}/harness.html`,
        `${import.meta.dir}/shared-harness.html`,
      ],
    },
  });
  await server.listen();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const harnessUrl = (search = "") => {
  const base = server.resolvedUrls?.local[0] ?? "http://localhost:5199/";
  return new URL(`/@fs/${import.meta.dir}/harness.html#/${search}`, base).href;
};

beforeEach(async () => {
  context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    reducedMotion: "reduce",
  });
  page = await context.newPage();
  errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(harnessUrl());
  await ready();
});

afterEach(async () => {
  expect(errors).toEqual([]);
  await context.close();
});

// Loads the page afresh at an address. A bare goto that changes only the hash
// would stay in the page.
async function load(search: string) {
  await page.goto("about:blank");
  await page.goto(harnessUrl(search));
  await ready();
}

async function ready() {
  await page.waitForSelector('[data-storage-ready="true"]');
  await page.waitForSelector("[data-node-id]");
}

function call<K extends keyof Harness>(
  name: K,
  ...args: Parameters<Harness[K]>
): Promise<Awaited<ReturnType<Harness[K]>>> {
  return page.evaluate(
    ([name, args]) =>
      (window.harness[name] as (...args: unknown[]) => unknown)(...args),
    [name, args] as const,
  ) as never;
}

const node = (id: string) => page.locator(`[data-node-id="${id}"]`);
const rootId = async () => (await call("ids"))[0];
const notice = (text: string | RegExp) =>
  page.getByRole("status").filter({ hasText: text });
const toolbarButton = (name: string) =>
  page.getByRole("button", { name, exact: true });
const trail = () => page.getByRole("navigation", { name: "Map trail" });
const picker = () => page.getByRole("dialog", { name: "Choose a map" });

// The map the address names, and where this entry is in the tab's history.
const addressed = () =>
  page.evaluate(() =>
    new URLSearchParams(location.hash.split("?")[1] ?? "").get("map"),
  );
const historyIndex = () =>
  page.evaluate(
    () => (history.state as { __TSR_index?: number } | null)?.__TSR_index,
  );
const addressShows = (id: string) =>
  page.waitForFunction(
    (id) =>
      new URLSearchParams(location.hash.split("?")[1] ?? "").get("map") === id,
    id,
  );
const opened = (id: string) =>
  page.waitForFunction((id) => window.harness.projectId() === id, id);
const selectedIs = (id: string) =>
  page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-node-id="${id}"]`)
        ?.getAttribute("data-selected") === "true",
    id,
  );

// Counts how often the map canvas leaves the page from now on, as it would
// if a route suspended.
const watchCanvas = () =>
  page.evaluate(() => {
    const counter = window as unknown as { canvasDetached: number };
    counter.canvasDetached = 0;
    new MutationObserver((records) => {
      for (const record of records)
        for (const removed of record.removedNodes)
          if (
            removed instanceof Element &&
            (removed.matches("[aria-label='Mind map canvas']") ||
              removed.querySelector("[aria-label='Mind map canvas']"))
          )
            counter.canvasDetached++;
    }).observe(document.body, { childList: true, subtree: true });
  });
const canvasDetached = () =>
  page.evaluate(
    () => (window as unknown as { canvasDetached: number }).canvasDetached,
  );

async function addChild(parent: string, text: string) {
  const id = await call("addChild", parent, text);
  if (!id) throw new Error("Child was not created.");
  await node(id).waitFor();
  return id;
}
async function projectMenu(item: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("menuitem", { name: item }).first().click();
}
async function rename(name: string) {
  const input = page.getByRole("textbox", { name: "Project name" });
  await input.fill(name);
  await input.press("Enter");
}
async function newMap(name: string) {
  const previous = await call("projectId");
  await projectMenu("New map");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
  );
  await ready();
  await rename(name);
  return { id: await call("projectId"), root: await rootId() };
}
async function openMap(id: string) {
  await projectMenu("Open map");
  await page.locator("#saved-projects").waitFor();
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${id.slice(0, 8)}$`) })
    .click();
  await opened(id);
  await ready();
}
// A map "Recipes" with three ideas, then a map "Home" whose idea "Cooking"
// stands for it.
async function twoMaps() {
  await rename("Recipes");
  const recipes = await call("projectId");
  const recipesRoot = await rootId();
  for (const text of ["Soups", "Breads", "Desserts"])
    await addChild(recipesRoot, text);
  const home = await newMap("Home");
  const idea = await addChild(home.root, "Cooking");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await page
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Recipes");
  await picker()
    .getByRole("option", { name: /^Recipes/ })
    .click();
  await picker().waitFor({ state: "hidden" });
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  await addressShows(home.id);
  return { recipes, home: home.id, idea };
}

test("the address names the open map, and opening one from it opens that map", async () => {
  const first = await call("projectId");
  await addressShows(first);
  await rename("Recipes");
  const home = await newMap("Home");
  // New map is a step of its own: Back returns to the map before it.
  await addressShows(home.id);
  await page.goBack();
  await opened(first);
  await ready();
  expect(await addressed()).toBe(first);
  await page.goForward();
  await opened(home.id);
  await ready();
  // The latest map is "Home"; the address opens "Recipes" all the same.
  await load(`?map=${first}`);
  await opened(first);
  expect(await addressed()).toBe(first);
  expect(await notice(/isn't here/).count()).toBe(0);
  // Other search parameters still work beside it.
  await load(`?map=${home.id}&preferences=true&tab=colors`);
  await opened(home.id);
  await page.getByRole("dialog", { name: "Preferences" }).waitFor();
  expect(await addressed()).toBe(home.id);
});

test("an address naming a map this browser doesn't have opens the usual map and says so", async () => {
  await rename("Recipes");
  const usual = await call("projectId");
  await addressShows(usual);
  const gone = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  await load(`?map=${gone}`);
  await opened(usual);
  await notice(
    "That map isn't here. It was deleted or is out of reach.",
  ).waitFor();
  // The address then names the map that is open.
  await addressShows(usual);
  // So does something that isn't a map id at all, such as a mistyped one.
  await load("?map=definitely-not-a-map-id");
  await opened(usual);
  await notice(
    "That map isn't here. It was deleted or is out of reach.",
  ).waitFor();
  await addressShows(usual);
  // An address edited in place says the same, and keeps the open map.
  await page.goto(harnessUrl(`?map=${gone}`));
  await notice(
    "That map isn't here. It was deleted or is out of reach.",
  ).waitFor();
  await addressShows(usual);
  expect(await call("projectId")).toBe(usual);
});

test("Back after opening a map idea returns as the trail does, and Forward opens it again", async () => {
  const { recipes, home, idea } = await twoMaps();
  const start = await historyIndex();
  await watchCanvas();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await addressShows(recipes);
  expect(await historyIndex()).toBe((start ?? 0) + 1);
  expect(await trail().textContent()).toContain("Home");

  await page.goBack();
  await opened(home);
  await ready();
  expect(await addressed()).toBe(home);
  await selectedIs(idea);
  expect(await trail().count()).toBe(0);
  // The map stayed in the page throughout: no route suspended it.
  expect(await canvasDetached()).toBe(0);

  // Forward takes the step again, trail and all.
  await page.goForward();
  await opened(recipes);
  await ready();
  expect(await trail().textContent()).toContain("Home");
  await page.goBack();
  await opened(home);
  await selectedIs(idea);

  // The toolbar's Open and the peek's Open add an entry too.
  await node(idea).click();
  await toolbarButton("Open map").click();
  await opened(recipes);
  await addressShows(recipes);
  await page.goBack();
  await opened(home);
  await selectedIs(idea);
  await node(idea).click();
  await page.keyboard.press("Alt+p");
  await page
    .locator(".map-peek")
    .getByRole("button", { name: /^Open/ })
    .click();
  await opened(recipes);
  await addressShows(recipes);
  await page.goBack();
  await opened(home);
  await selectedIs(idea);
});

test("the trail's back button moves history back with it", async () => {
  const { recipes, home, idea } = await twoMaps();
  const start = await historyIndex();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await trail().getByRole("button").click();
  await opened(home);
  await ready();
  await selectedIs(idea);
  // The same entry as before the map idea was opened, not a new one.
  await addressShows(home);
  expect(await historyIndex()).toBe(start);
  // So Forward goes to the map again, with its way back.
  await page.goForward();
  await opened(recipes);
  await ready();
  expect(await trail().textContent()).toContain("Home");
  await trail().getByRole("button").click();
  await opened(home);
  expect(await historyIndex()).toBe(start);

  // A map opened another way leaves the trail, and Back still finds it.
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await openMap(home);
  expect(await trail().count()).toBe(0);
  await addressShows(home);
  await page.goBack();
  await opened(recipes);
  await ready();
  expect(await trail().textContent()).toContain("Home");
  await trail().getByRole("button").click();
  await opened(home);
  await selectedIs(idea);
  await addressShows(home);
});

// Two shared maps: "Home", whose idea "Cooking" stands for "Recipes", which
// viewers may open too, and whose idea "Secret" stands for a private map.
test("Back while the delete confirmation is open closes it, and deletes nothing", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await projectMenu("Delete map…");
  const dialog = page.getByRole("dialog", { name: /Delete/ });
  await dialog.waitFor();
  await page.goBack();
  await opened(home);
  await dialog.waitFor({ state: "hidden" });
  // Both maps are still here.
  await openMap(recipes);
  await openMap(home);
});

test("Back with the image export or the project menu open closes it", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await projectMenu("Export image");
  const image = page.getByRole("dialog", { name: "Export image" });
  await image.waitFor();
  await page.goBack();
  await opened(home);
  await image.waitFor({ state: "hidden" });

  await page.goForward();
  await opened(recipes);
  await ready();
  await page.getByRole("button", { name: "Project menu" }).click();
  const menuItem = page.getByRole("menuitem", { name: "Delete map…" });
  await menuItem.waitFor();
  await page.goBack();
  await opened(home);
  await menuItem.waitFor({ state: "hidden" });
});

test("choosing the open map in Open map only closes the menu", async () => {
  const { home } = await twoMaps();
  const start = await historyIndex();
  await projectMenu("Open map");
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${home.slice(0, 8)}$`) })
    .click();
  await page.locator("#saved-projects").waitFor({ state: "hidden" });
  await page.waitForTimeout(200);
  expect(await call("projectId")).toBe(home);
  expect(await historyIndex()).toBe(start);
});

test("Left Arrow from a map in Open map goes back up to Open map", async () => {
  const { home } = await twoMaps();
  await projectMenu("Open map");
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${home.slice(0, 8)}$`) })
    .focus();
  await page.keyboard.press("ArrowLeft");
  await page.locator("#saved-projects").waitFor({ state: "hidden" });
  const toggle = page.getByRole("menuitem", { name: "Open map" }).first();
  expect(await toggle.getAttribute("aria-expanded")).toBe("false");
  expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  // Escape from a map goes back up the same way, leaving the menu open.
  await page.keyboard.press("ArrowRight");
  await page.locator("#saved-projects").waitFor();
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${home.slice(0, 8)}$`) })
    .focus();
  await page.keyboard.press("Escape");
  await page.locator("#saved-projects").waitFor({ state: "hidden" });
  expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  // Right from Open map goes into the list, as into a submenu.
  await page.keyboard.press("ArrowRight");
  await page.locator("#saved-projects").waitFor();
  await page.waitForFunction(() =>
    document.getElementById("saved-projects")?.contains(document.activeElement),
  );
});

test("Down from Open map's filter goes into the list, and Escape on it goes back up", async () => {
  await twoMaps();
  for (const name of ["C", "D", "E", "F", "G"]) await newMap(name);
  await projectMenu("Open map");
  const filter = page.getByRole("searchbox", { name: "Filter maps" });
  await filter.waitFor();
  await filter.focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() =>
    document.getElementById("saved-projects")?.contains(document.activeElement),
  );
  // Up from the first map goes back to the filter; Escape on it, empty,
  // closes only the list.
  await page.keyboard.press("ArrowUp");
  expect(await filter.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  // Home and End on a map stay within the maps.
  await page.keyboard.press("ArrowDown");
  const rows = page.locator("#saved-projects button[data-map-id]");
  await page.keyboard.press("End");
  expect(
    await rows.last().evaluate((el) => el === document.activeElement),
  ).toBe(true);
  await page.keyboard.press("Home");
  expect(
    await rows.first().evaluate((el) => el === document.activeElement),
  ).toBe(true);
  // Up from the filter goes on up to Open map, with the list still open.
  const toggle = page.getByRole("menuitem", { name: "Open map" }).first();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  await page.locator("#saved-projects").waitFor();
  await filter.focus();
  await page.keyboard.press("Escape");
  await page.locator("#saved-projects").waitFor({ state: "hidden" });
  expect(await toggle.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
});

test("a map row with the keys in Open map, its map deleted in another tab, hands them to the row in its place", async () => {
  const { recipes } = await twoMaps();
  const pantry = await newMap("Pantry");
  await openMap(recipes);
  await opened(recipes);
  await projectMenu("Open map");
  const row = page.getByRole("menuitem", {
    name: new RegExp(` · ${pantry.id.slice(0, 8)}$`),
  });
  await row.focus();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${pantry.id}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (id) => window.harness.projectId() === id,
    pantry.id,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (id) => window.harness.projectId() !== id,
    pantry.id,
  );
  await other.close();
  await row.waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document.getElementById("saved-projects")?.contains(document.activeElement),
  );
});

test("Open map's filter stays while it filters, as maps deleted in another tab bring the list down to six", async () => {
  await twoMaps();
  const gone: string[] = [];
  for (const name of ["C", "D", "E", "F", "G", "H"]) {
    const map = await newMap(name);
    if (name === "D" || name === "E") gone.push(map.id);
  }
  await projectMenu("Open map");
  const filter = page.getByRole("searchbox", { name: "Filter maps" });
  await filter.fill("G");
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  for (const id of gone) {
    await other.goto(harnessUrl(`?map=${id}`));
    await other.waitForSelector('[data-storage-ready="true"]');
    await other.waitForFunction(
      (map) => window.harness.projectId() === map,
      id,
    );
    await other.getByRole("button", { name: "Project menu" }).click();
    await other.getByRole("menuitem", { name: "Delete map…" }).click();
    await other
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await other.waitForFunction(
      (map) => window.harness.projectId() !== map,
      id,
    );
  }
  await other.close();
  // The list hears of both deletions.
  await page.waitForTimeout(2000);
  expect(await filter.isVisible()).toBe(true);
  expect(await filter.inputValue()).toBe("G");
  expect(await filter.evaluate((el) => el === document.activeElement)).toBe(
    true,
  );
  // Once cleared and left, it goes.
  await filter.fill("");
  await page.keyboard.press("ArrowDown");
  await filter.waitFor({ state: "detached" });
  expect(
    await page.locator("#saved-projects button[data-map-id]").count(),
  ).toBe(6);
});

test("the trail to a map deleted in another tab says so, and stays put", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  // Another tab deletes Home, the map this one came from.
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${home}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction((id) => window.harness.projectId() === id, home);
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction((id) => window.harness.projectId() !== id, home);
  await other.close();

  await trail().getByRole("button").click();
  await notice("“Home” was deleted, so there is no way back to it").waitFor();
  expect(await trail().count()).toBe(0);
  expect(await call("projectId")).toBe(recipes);
  await addressShows(recipes);
});

test("Forward then Back at once leaves the map the address names", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await trail().getByRole("button").click();
  await opened(home);
  await addressShows(home);
  // A slow device, so Back arrives while Forward's map is still opening.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
  for (const delay of [0, 20, 60]) {
    await page.evaluate((delay) => {
      history.forward();
      setTimeout(() => history.back(), delay);
    }, delay);
    await page.waitForTimeout(3000);
    await addressShows(home);
    expect(await call("projectId")).toBe(home);
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
});

test("deleting a map opened from a map idea goes back to that idea", async () => {
  const { recipes, home, idea } = await twoMaps();
  const start = await historyIndex();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await projectMenu("Delete map…");
  const dialog = page.getByRole("dialog", { name: /Delete/ });
  await dialog.getByRole("button", { name: "Delete map", exact: true }).click();
  await opened(home);
  await addressShows(home);
  await selectedIs(idea);
  // Back where it was opened from: the next Back leaves Home, rather than
  // landing on Home again.
  expect(await historyIndex()).toBe(start);
});

test("Forward onto a deleted map's entry stays put, with no second entry for the map shown", async () => {
  const { recipes, home, idea } = await twoMaps();
  const start = await historyIndex();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await projectMenu("Delete map…");
  await page
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await opened(home);
  await addressShows(home);
  expect(await historyIndex()).toBe(start);
  // Forward reaches the deleted map's entry, and comes back from it.
  await page.goForward();
  await page.waitForFunction(
    (start) =>
      (history.state as { __TSR_index?: number } | null)?.__TSR_index === start,
    start,
  );
  await addressShows(home);
  expect(await call("projectId")).toBe(home);
  // So Back leaves Home at once.
  await page.goBack();
  await page.waitForFunction(
    (home) =>
      new URLSearchParams(location.hash.split("?")[1] ?? "").get("map") !==
      home,
    home,
  );
});

test("a map opened from a map idea and deleted in another tab goes back to that idea", async () => {
  const { recipes, home, idea } = await twoMaps();
  // The newest map is another, so going back is not mere chance.
  await newMap("Pantry");
  await openMap(home);
  const start = await historyIndex();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (id) => window.harness.projectId() === id,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await other.close();
  // This tab returns along its trail, not to whichever map is newest.
  await opened(home);
  await notice("“Recipes” was deleted in another tab").waitFor();
  await addressShows(home);
  expect(await historyIndex()).toBe(start);
  // The idea is shown but not selected: keys meant for Recipes don't
  // rewrite it.
  expect(await node(idea).getAttribute("data-selected")).not.toBe("true");
  await page.keyboard.type("zz");
  await page.waitForTimeout(200);
  expect(await call("text", idea)).toBe("Cooking");
});

test("Back with an idea's menu open closes it", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const soups = page.locator("[data-node-id]").filter({ hasText: "Soups" });
  await soups.click({ button: "right" });
  const item = page.getByRole("menuitem", { name: /^Add child idea/ });
  await item.waitFor();
  await page.goBack();
  await opened(home);
  await item.waitFor({ state: "hidden" });
});

test("deleting maps one after another goes back along the trail, even after Forward found a deleted one", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  // Recipes links a new map, Stock, and opens it.
  const stock = await addChild(await rootId(), "Stock");
  await node(stock).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("option", { name: /^New map “Stock”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${stock}"][data-map-link="ready"]`,
  );
  await node(stock).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  const deleteOpenMap = async () => {
    await projectMenu("Delete map…");
    await page
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
  };
  await deleteOpenMap();
  await opened(recipes);
  await selectedIs(stock);
  // Forward finds Stock's entry gone, and stays.
  await page.goForward();
  await page.waitForTimeout(500);
  expect(await call("projectId")).toBe(recipes);
  // Deleting Recipes goes back to Home at once, the idea selected.
  const started = Date.now();
  await deleteOpenMap();
  await opened(home);
  expect(Date.now() - started).toBeLessThan(2500);
  await selectedIs(idea);
});

test("Back onto a map deleted in another tab says so, and leaves no trail to it", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${home}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction((id) => window.harness.projectId() === id, home);
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction((id) => window.harness.projectId() !== id, home);
  await other.close();

  // Back goes on past it, saying why, and leaves no trail to it.
  await page.goBack();
  await notice(/^“Home” was deleted$/).waitFor();
  expect(await trail().count()).toBe(0);
  expect(await call("projectId")).toBe(recipes);
  expect(await page.getByText("This map was deleted.").count()).toBe(0);
});

test("Back past a deleted map to an earlier one keeps saying it was deleted", async () => {
  const { recipes, home, idea } = await twoMaps();
  const fallback = await newMap("Fallback");
  await openMap(home);
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${home}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction((id) => window.harness.projectId() === id, home);
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction((id) => window.harness.projectId() !== id, home);
  await other.close();

  await page.goBack();
  await opened(fallback.id);
  await notice("“Home” was deleted. Opened “Fallback”").waitFor();
});

test("Back past a map deleted along the trail comes back to the earlier map as it was left", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const pantryIdea = await addChild(await rootId(), "Pantry");
  await node(pantryIdea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await page
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Pantry");
  await picker()
    .getByRole("option", { name: /^New map “Pantry”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${pantryIdea}"][data-map-link="ready"]`,
  );
  await node(pantryIdea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (id) => window.harness.projectId() === id,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await other.close();

  await page.goBack();
  await opened(home);
  await notice("“Recipes” was deleted. Opened “Home”").waitFor();
  await selectedIs(idea);
});

test("Forward shows a map as Back left it", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const soups = (await call("content")).nodes.find(
    (entry) => entry.text === "Soups",
  )?.id as string;
  await node(soups).click();
  await selectedIs(soups);
  await page.goBack();
  await opened(home);
  await selectedIs(idea);
  await page.goForward();
  await opened(recipes);
  await selectedIs(soups);
});

test("Forward brings back the branch focus Back left", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const nodes = (await call("content")).nodes;
  const soups = nodes.find((entry) => entry.text === "Soups")?.id as string;
  const breads = nodes.find((entry) => entry.text === "Breads")?.id as string;
  await node(soups).click();
  await page.keyboard.press("Alt+f");
  await node(breads).waitFor({ state: "detached" });
  await page.goBack();
  await opened(home);
  await page.goForward();
  await opened(recipes);
  await selectedIs(soups);
  // Still inside Soups' branch: the other branches stay out of view.
  await node(breads).waitFor({ state: "detached" });
});

test("one Back passes every deleted map in a row", async () => {
  const { home } = await twoMaps();
  const b = await newMap("Bravo");
  const c = await newMap("Charlie");
  await newMap("Delta");
  // Another tab deletes Bravo and Charlie.
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  for (const id of [b.id, c.id]) {
    await other.goto(harnessUrl(`?map=${id}`));
    await other.waitForSelector('[data-storage-ready="true"]');
    await other.waitForFunction((id) => window.harness.projectId() === id, id);
    await other.getByRole("button", { name: "Project menu" }).click();
    await other.getByRole("menuitem", { name: "Delete map…" }).click();
    await other
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await other.waitForFunction((id) => window.harness.projectId() !== id, id);
  }
  await other.close();
  await page.goBack();
  await opened(home);
  await addressShows(home);
});

test("Forward round a trail that comes back to its first map takes the step again", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  // Recipes has an idea that stands for Home.
  const back = await addChild(await rootId(), "Home again");
  await node(back).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await page
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Home");
  await picker().getByRole("option", { name: /^Home/ }).click();
  await page.waitForSelector(`[data-node-id="${back}"][data-map-link="ready"]`);
  await node(back).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();
  expect(await trail().textContent()).toContain("Recipes");
  await page.goBack();
  await opened(recipes);
  await page.goBack();
  await opened(home);
  await selectedIs(idea);
  await page.goForward();
  await opened(recipes);
  await page.goForward();
  await opened(home);
  await ready();
  // The second visit, with its way back to Recipes, not the first visit
  // brought back with its idea selected.
  await trail().waitFor();
  expect(await trail().textContent()).toContain("Recipes");
  await page.waitForTimeout(300);
  expect(await node(idea).getAttribute("data-selected")).not.toBe("true");
});

function sharedMaps() {
  const recipesId = "1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a";
  const homeId = "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b";
  const privateId = "3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c";
  const recipes = createProjectDocument(recipesId, "Recipes", {
    text: "Recipes",
  });
  const recipesRoot = recipes.view().nodes[0].id;
  createChild(recipes, recipesRoot, { text: "Soups" });
  const home = createProjectDocument(homeId, "Home", { text: "Home" });
  const homeRoot = home.view().nodes[0].id;
  createChild(home, homeRoot, { text: "Cooking", map: recipesId });
  createChild(home, homeRoot, { text: "Secret", map: privateId });
  const byToken = new Map<string, { doc: ProjectDocument; maps: SharedMap[] }>([
    [
      "home-link",
      {
        doc: home,
        maps: [
          { projectId: recipesId, name: "Recipes", token: "recipes-link" },
        ],
      },
    ],
    ["recipes-link", { doc: recipes, maps: [] }],
  ]);
  return page.route(/\/api\/getShared(Project|Maps)\.php$/, (route) => {
    const request = route.request();
    const { token } = request.postDataJSON() as { token: string };
    const shared = byToken.get(token);
    if (!shared) return route.fulfill({ status: 404, json: {} });
    if (request.url().endsWith("getSharedMaps.php"))
      return route.fulfill({ json: { maps: shared.maps } });
    return route.fulfill({
      json: {
        projectId: shared.doc.id,
        name: shared.doc.view().name,
        revision: "1",
        encoding: "loro-snapshot",
        data: Buffer.from(shared.doc.snapshot()).toString("base64"),
      },
    });
  });
}
const sharedUrl = (token: string) => {
  const base = server.resolvedUrls?.local[0] ?? "http://localhost:5199/";
  return new URL(
    `/@fs/${import.meta.dir}/shared-harness.html#/s/${token}`,
    base,
  ).href;
};
const idea = (text: string) =>
  page.locator("[data-node-id]").filter({ hasText: text });
const sharedAt = (token: string) =>
  page.waitForFunction((token) => location.hash === `#/s/${token}`, token);
const mapLayer = () =>
  page
    .locator(".map-layer")
    .evaluate((layer: HTMLElement) => layer.style.transform);

test("a shared map opens a linked one with Ctrl+Enter, and its trail and Back lead back as it was", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  const start = await historyIndex();
  // A private map's idea opens nothing.
  await idea("Secret").click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => location.hash)).toBe("#/s/home-link");
  await idea("Cooking").click();
  // Pan away from the fitted view, to find it so again.
  await page.mouse.move(600, 500);
  await page.mouse.wheel(40, 60);
  await page.waitForFunction(() => true);
  const look = await mapLayer();
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
  await idea("Soups").waitFor();
  expect(await historyIndex()).toBe((start ?? 0) + 1);
  expect(await trail().textContent()).toContain("Home");

  // Back finds "Home" as it was left, with the idea selected.
  await page.goBack();
  await sharedAt("home-link");
  await page.waitForSelector('[data-node-id][data-selected="true"]');
  expect(
    await page.locator('[data-node-id][data-selected="true"]').textContent(),
  ).toContain("Cooking");
  await page.waitForFunction(
    (look) =>
      (document.querySelector(".map-layer") as HTMLElement | null)?.style
        .transform === look,
    look,
  );
  expect(await trail().count()).toBe(0);

  // Forward, then the trail's button: the same entry as Back reaches.
  await page.goForward();
  await sharedAt("recipes-link");
  await idea("Soups").waitFor();
  await trail().getByRole("button").click();
  await sharedAt("home-link");
  expect(await historyIndex()).toBe(start);
  await page.waitForSelector('[data-node-id][data-selected="true"]');

  // The toolbar's Open map, then a reload: the trail stays with the entry.
  await toolbarButton("Open map").click();
  await sharedAt("recipes-link");
  await page.reload();
  await idea("Soups").waitFor();
  expect(await trail().textContent()).toContain("Home");
  await trail().getByRole("button").click();
  await sharedAt("home-link");
  await idea("Cooking").waitFor();
  expect(await historyIndex()).toBe(start);
});

test("a shared link that stopped working offers the way back to the map it was opened from", async () => {
  await sharedMaps();
  // Recipes' link was turned off after Home's list of shared maps was read.
  await page.route(/\/api\/getSharedProject\.php$/, (route) => {
    const { token } = route.request().postDataJSON() as { token: string };
    if (token === "recipes-link")
      return route.fulfill({ status: 404, json: {} });
    return route.fallback();
  });
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
  const back = page.getByRole("button", { name: "Back to “Home”" });
  await back.click();
  await sharedAt("home-link");
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-node-id][data-selected="true"]');
});

test("a shared map stays readable while its linked maps can't be looked up", async () => {
  await sharedMaps();
  // The lookup of linked maps fails as a busy server does, and is retried.
  await page.route(/\/api\/getSharedMaps\.php$/, (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  // The map shows at once, its map ideas loading, not a blank page until
  // the retries give up.
  await idea("Cooking").waitFor({ timeout: 3000 });
  await page.waitForSelector('[data-map-link="loading"]', { timeout: 3000 });
  await page
    .getByRole("button", { name: "Retry" })
    .waitFor({ timeout: 20_000 });
  expect(await idea("Cooking").isVisible()).toBe(true);
});

test("a Retry that works hands the keys back to the shared map", async () => {
  await sharedMaps();
  let failing = true;
  await page.route(/\/api\/getSharedMaps\.php$/, (route) =>
    failing ? route.fulfill({ status: 503, json: {} }) : route.fallback(),
  );
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  const retry = page.getByRole("button", { name: "Retry" });
  await retry.waitFor({ timeout: 20_000 });
  failing = false;
  await retry.focus();
  await page.keyboard.press("Enter");
  await retry.waitFor({ state: "hidden" });
  await page.waitForSelector('[data-map-link="ready"]');
  await page.waitForFunction(() =>
    document.activeElement?.classList.contains("map-canvas"),
  );
});

test("a Retry that fails again keeps the keys on Retry throughout", async () => {
  await sharedMaps();
  await page.route(/\/api\/getSharedMaps\.php$/, (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  const retry = page.getByRole("button", { name: "Retry" });
  await retry.waitFor({ timeout: 20_000 });
  await retry.focus();
  await page.keyboard.press("Enter");
  const onRetry = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("title") ===
        "Check linked maps again",
    );
  // While it checks, and once it failed again.
  await page.waitForSelector(
    'button[aria-disabled="true"][title="Check linked maps again"]',
  );
  expect(await onRetry()).toBe(true);
  // The check is said, so failing again is said again, after a few
  // seconds at most.
  const asked = Date.now();
  await page.getByText("Checking linked maps…").waitFor();
  await page.waitForSelector(
    'button[aria-disabled="false"][title="Check linked maps again"]',
    {
      timeout: 20_000,
    },
  );
  expect(Date.now() - asked).toBeLessThan(5000);
  expect(await onRetry()).toBe(true);
  // A click on Retry keeps it too.
  await retry.click();
  await page.waitForSelector(
    'button[aria-disabled="true"][title="Check linked maps again"]',
  );
  await page.waitForTimeout(100);
  expect(await onRetry()).toBe(true);
  await page.waitForSelector(
    'button[aria-disabled="false"][title="Check linked maps again"]',
    { timeout: 20_000 },
  );
  expect(await onRetry()).toBe(true);
});

test("a click on Retry from the map keeps the keys on Retry while it checks and fails again", async () => {
  await sharedMaps();
  await page.route(/\/api\/getSharedMaps\.php$/, (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  const retry = page.getByRole("button", { name: "Retry" });
  await retry.waitFor({ timeout: 20_000 });
  await page.evaluate(() =>
    (document.querySelector(".map-canvas") as HTMLElement).focus(),
  );
  const onRetry = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("title") ===
        "Check linked maps again",
    );
  await retry.click();
  await page.waitForSelector(
    'button[aria-disabled="true"][title="Check linked maps again"]',
  );
  await page.waitForTimeout(100);
  expect(await onRetry()).toBe(true);
  await page.waitForSelector(
    'button[aria-disabled="false"][title="Check linked maps again"]',
    { timeout: 20_000 },
  );
  await page.waitForTimeout(100);
  expect(await onRetry()).toBe(true);
});

test("Esc on a shared map's Open map button hands the keys to the map", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  await page.getByRole("button", { name: "Open map" }).focus();
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Open map" })
    .waitFor({ state: "hidden" });
  await page.waitForFunction(() =>
    document.activeElement?.classList.contains("map-canvas"),
  );
});

test("an idea Tab reaches off screen in a shared map comes into view", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  // The map scrolled well away, as a large one is.
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(300);
  const offScreen = () =>
    page.evaluate(() => {
      const room = document
        .querySelector(".map-canvas")
        ?.getBoundingClientRect();
      if (!room) return [];
      return [...document.querySelectorAll<HTMLElement>("[data-node-id]")]
        .filter((card) => {
          const box = card.getBoundingClientRect();
          return (
            box.left < room.left ||
            box.right > room.right ||
            box.top < room.top ||
            box.bottom > room.bottom
          );
        })
        .map((card) => card.dataset.nodeId ?? "");
    });
  const [away] = await offScreen();
  expect(away).toBeTruthy();
  await page.locator(`[data-node-id="${away}"] button`).first().focus();
  await page.waitForTimeout(400);
  expect(await offScreen()).not.toContain(away);
});

test("an idea Tab reaches under a shared map's toolbar comes into view", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  const root = page.locator("[data-node-id]").first();
  const toolbar = page.getByRole("region", { name: "Shared map" });
  const covered = async () => {
    const [card, bar] = await Promise.all([
      root.boundingBox(),
      toolbar.boundingBox(),
    ]);
    if (!card || !bar) return false;
    return (
      bar.x < card.x + card.width &&
      bar.x + bar.width > card.x &&
      bar.y < card.y + card.height &&
      bar.y + bar.height > card.y
    );
  };
  // The root dragged up under the toolbar, still on screen.
  const card = await root.boundingBox();
  const bar = await toolbar.boundingBox();
  if (!card || !bar) throw new Error("no layout");
  await page.mouse.move(card.x + card.width / 2, card.y + card.height + 40);
  await page.mouse.down();
  await page.mouse.move(
    bar.x + bar.width / 2,
    bar.y + bar.height / 2 + card.height + 40,
    { steps: 8 },
  );
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await covered()).toBe(true);
  await root.locator("button").first().focus();
  await page.waitForTimeout(400);
  expect(await covered()).toBe(false);
});

test("Ctrl+Enter on a shared map's idea opens that idea's map, not the selected one's", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  // A card with no map to open changes nothing: the selection stays.
  await idea("Cooking").click();
  await idea("Secret").locator("button").first().focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForTimeout(200);
  expect(await idea("Cooking").getAttribute("data-selected")).toBe("true");
  expect(await page.evaluate(() => location.hash)).toBe("#/s/home-link");
  // Another idea selected, and Cooking reached by keys, unselected.
  await idea("Secret").click();
  await idea("Cooking").locator("button").first().focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
});

test("an open the shared viewer moved on from no longer shows as opening", async () => {
  await sharedMaps();
  // Recipes is slow to read, so its open is still waiting.
  await page.route(/\/api\/getSharedProject\.php$/, async (route) => {
    const { token } = route.request().postDataJSON() as { token: string };
    if (token === "recipes-link")
      await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.fallback();
  });
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  await page.getByRole("button", { name: "Open map" }).click();
  await page.getByText("Opening…").waitFor();
  await idea("Home").first().click();
  await idea("Cooking").click();
  // Selecting it again doesn't bring the dropped open back.
  const open = page.getByRole("button", { name: /^(Open map|Opening…)$/ });
  await open.waitFor();
  expect(await open.textContent()).toBe("Open map");
  await page.waitForTimeout(1800);
  expect(await page.evaluate(() => location.hash)).toBe("#/s/home-link");
});

test("a second Open while the first is still read shows as opening", async () => {
  await sharedMaps();
  await page.route(/\/api\/getSharedProject\.php$/, async (route) => {
    const { token } = route.request().postDataJSON() as { token: string };
    if (token === "recipes-link")
      await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.fallback();
  });
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  await page.getByRole("button", { name: "Open map" }).click();
  await page.getByText("Opening…").waitFor();
  await idea("Home").first().click();
  await idea("Cooking").click();
  await page.getByRole("button", { name: "Open map" }).click();
  await page.getByText("Opening…").waitFor({ timeout: 500 });
  await sharedAt("recipes-link");
});

test("keys reach a shared map at once after Ctrl+Enter and after Back", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
  await idea("Soups").waitFor();
  const canvasFocused = () =>
    page.evaluate(() =>
      document.activeElement?.classList.contains("map-canvas"),
    );
  expect(await canvasFocused()).toBe(true);
  // The keys landing there say which map they reached.
  expect(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
  ).toBe("Shared mind map: Recipes");
  await page.goBack();
  await sharedAt("home-link");
  await page.waitForSelector('[data-node-id][data-selected="true"]');
  expect(await canvasFocused()).toBe(true);
  // So Ctrl+Enter opens the selected idea's map again, with no click first.
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
});

test("the open map and the one before it deleted in another tab go back to the map before both", async () => {
  const { recipes, home, idea } = await twoMaps();
  await openMap(recipes);
  const stock = await addChild(await rootId(), "Stock");
  await node(stock).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("option", { name: /^New map “Stock”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${stock}"][data-map-link="ready"]`,
  );
  // The newest map is another, so landing on Home is not mere chance.
  await newMap("Pantry");
  await openMap(home);
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await node(stock).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  const stockMap = await call("projectId");

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  const deleteThere = async (id: string) => {
    await other.goto(harnessUrl(`?map=${id}`));
    await other.waitForSelector('[data-storage-ready="true"]');
    await other.waitForFunction(
      (map) => window.harness.projectId() === map,
      id,
    );
    await other.getByRole("button", { name: "Project menu" }).click();
    await other.getByRole("menuitem", { name: "Delete map…" }).click();
    await other
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await other.waitForFunction(
      (map) => window.harness.projectId() !== map,
      id,
    );
  };
  await deleteThere(recipes);
  await deleteThere(stockMap);
  await other.close();

  await opened(home);
  await notice("“Stock” and “Recipes” were deleted. Opened “Home”").waitFor();
  await addressShows(home);
  expect(await trail().count()).toBe(0);
});

test("the open map and the one before it deleted in another tab go back past both, though the trail came round to the open map before", async () => {
  const { recipes, home, idea } = await twoMaps();
  const linkTo = async (id: string, name: string) => {
    await node(id).click();
    await page.keyboard.press("Alt+l");
    await picker().waitFor();
    await page
      .getByRole("combobox", { name: "Filter maps by name" })
      .fill(name);
    await picker()
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await page.waitForSelector(`[data-node-id="${id}"][data-map-link="ready"]`);
  };
  // Recipes has an idea that stands for Home.
  await openMap(recipes);
  const again = await addChild(await rootId(), "Home again");
  await linkTo(again, "Home");
  // Start leads to Home.
  const start = await newMap("Start");
  const toHome = await addChild(await rootId(), "To home");
  await linkTo(toHome, "Home");
  // The newest map is another, so landing on Start is not mere chance.
  await newMap("Newest");
  await openMap(start.id);
  // Start → Home → Recipes → Home.
  await node(toHome).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await node(again).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  const deleteThere = async (id: string) => {
    await other.goto(harnessUrl(`?map=${id}`));
    await other.waitForSelector('[data-storage-ready="true"]');
    await other.waitForFunction(
      (map) => window.harness.projectId() === map,
      id,
    );
    await other.getByRole("button", { name: "Project menu" }).click();
    await other.getByRole("menuitem", { name: "Delete map…" }).click();
    await other
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await other.waitForFunction(
      (map) => window.harness.projectId() !== map,
      id,
    );
  };
  await deleteThere(recipes);
  await deleteThere(home);
  await other.close();

  const started = Date.now();
  await opened(start.id);
  expect(Date.now() - started).toBeLessThan(2500);
  await notice("“Home” and “Recipes” were deleted. Opened “Start”").waitFor();
  await addressShows(start.id);
  expect(await trail().count()).toBe(0);
  // Nothing is selected, so keys meant for Home rewrite nothing here.
  expect(
    await page.locator('[data-node-id][data-selected="true"]').count(),
  ).toBe(0);
  await page.waitForTimeout(1600);
  await page.keyboard.type("qq");
  await page.waitForTimeout(200);
  expect(await call("text", toHome)).toBe("To home");
});

test("Back past a map deleted in another tab, to an earlier visit of the open map, takes up that visit's trail", async () => {
  const { recipes, home, idea } = await twoMaps();
  const linkTo = async (id: string, name: string) => {
    await node(id).click();
    await page.keyboard.press("Alt+l");
    await picker().waitFor();
    await page
      .getByRole("combobox", { name: "Filter maps by name" })
      .fill(name);
    await picker()
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await page.waitForSelector(`[data-node-id="${id}"][data-map-link="ready"]`);
  };
  await openMap(recipes);
  const again = await addChild(await rootId(), "Home again");
  await linkTo(again, "Home");
  const start = await newMap("Start");
  const toHome = await addChild(await rootId(), "To home");
  await linkTo(toHome, "Home");
  // Start → Home → Recipes → Home.
  await node(toHome).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await node(again).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (map) => window.harness.projectId() === map,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (map) => window.harness.projectId() !== map,
    recipes,
  );
  await other.close();
  await page.waitForTimeout(500);

  // Back skips Recipes to the first visit of Home, as it was left.
  await page.goBack();
  await notice("“Recipes” was deleted").waitFor();
  await page.waitForTimeout(500);
  expect(await call("projectId")).toBe(home);
  await trail().waitFor();
  expect(await trail().textContent()).toContain("Start");
  await selectedIs(idea);
  // Its trail leads where Back does, saying nothing more of Recipes.
  await page.waitForTimeout(1600);
  await trail().getByRole("button").click();
  await opened(start.id);
  await page.waitForTimeout(300);
  expect(await page.getByText(/Recipes.*Opened “Start”/).count()).toBe(0);
  await addressShows(start.id);
});

test("Back after the trail found its map deleted, to an earlier visit of the open map, takes up that visit's trail", async () => {
  const { recipes, home, idea } = await twoMaps();
  const linkTo = async (id: string, name: string) => {
    await node(id).click();
    await page.keyboard.press("Alt+l");
    await picker().waitFor();
    await page
      .getByRole("combobox", { name: "Filter maps by name" })
      .fill(name);
    await picker()
      .getByRole("option", { name: new RegExp(`^${name}`) })
      .click();
    await page.waitForSelector(`[data-node-id="${id}"][data-map-link="ready"]`);
  };
  await openMap(recipes);
  const again = await addChild(await rootId(), "Home again");
  await linkTo(again, "Home");
  const start = await newMap("Start");
  const toHome = await addChild(await rootId(), "To home");
  await linkTo(toHome, "Home");
  // Start → Home → Recipes → Home.
  await node(toHome).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await node(again).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await ready();

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (map) => window.harness.projectId() === map,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (map) => window.harness.projectId() !== map,
    recipes,
  );
  await other.close();
  await page.waitForTimeout(500);

  // The trail finds Recipes deleted first; Back then goes past its entry.
  await trail().getByRole("button").click();
  await notice(
    "“Recipes” was deleted, so there is no way back to it",
  ).waitFor();
  await page.goBack();
  await notice(/^“Recipes” was deleted$/).waitFor();
  await page.waitForTimeout(500);
  expect(await call("projectId")).toBe(home);
  await trail().waitFor();
  expect(await trail().textContent()).toContain("Start");
  await selectedIs(idea);
  await page.waitForTimeout(1600);
  await trail().getByRole("button").click();
  await opened(start.id);
});

test("a phone's trail shows the whole name of the map it goes back to, beside a shorter current one", async () => {
  const { recipes, home } = await twoMaps();
  await openMap(recipes);
  const again = await addChild(await rootId(), "Home again");
  await node(again).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await page
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Home");
  await picker().getByRole("option", { name: /^Home/ }).click();
  await page.waitForSelector(
    `[data-node-id="${again}"][data-map-link="ready"]`,
  );
  await page.setViewportSize({ width: 412, height: 860 });
  await node(again).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(home);
  await trail().waitFor();
  const name = trail().getByRole("button").locator("span");
  expect(await name.textContent()).toBe("Recipes");
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 1200, height: 800 });
});

test("Back after the trail found its map deleted opens the map before it as it was left", async () => {
  const { recipes, home, idea } = await twoMaps();
  await openMap(recipes);
  const stock = await addChild(await rootId(), "Stock");
  await node(stock).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("option", { name: /^New map “Stock”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${stock}"][data-map-link="ready"]`,
  );
  await openMap(home);
  // Home → Recipes → Stock.
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await node(stock).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (map) => window.harness.projectId() === map,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (map) => window.harness.projectId() !== map,
    recipes,
  );
  await other.close();

  await trail().getByRole("button").click();
  await notice(
    "“Recipes” was deleted, so there is no way back to it",
  ).waitFor();
  await page.goBack();
  await opened(home);
  await notice("“Recipes” was deleted. Opened “Home”").waitFor();
  await selectedIs(idea);
  await addressShows(home);
});

test("a map on the trail chosen from Open map has no trail that disagrees with Back", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const stock = await addChild(await rootId(), "Stock");
  await node(stock).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("option", { name: /^New map “Stock”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${stock}"][data-map-link="ready"]`,
  );
  await node(stock).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  const stockMap = await call("projectId");
  // Home → Recipes → Stock, then Recipes from the list.
  await openMap(recipes);
  await opened(recipes);
  expect(await trail().count()).toBe(0);
  await page.waitForTimeout(300);
  // Back goes to the map it was chosen from, and that map's way back is
  // still there.
  await page.goBack();
  await opened(stockMap);
  await trail().waitFor();
  expect(await trail().textContent()).toContain("Recipes");
  // Forward to it again brings back no trail from the earlier visit.
  await page.goForward();
  await opened(recipes);
  await ready();
  await page.waitForTimeout(500);
  expect(await trail().count()).toBe(0);
  void home;
});

test("a map opened from a focused branch and deleted in another tab goes back to the branch with nothing selected", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+f");
  await page.waitForTimeout(200);
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl(`?map=${recipes}`));
  await other.waitForSelector('[data-storage-ready="true"]');
  await other.waitForFunction(
    (id) => window.harness.projectId() === id,
    recipes,
  );
  await other.getByRole("button", { name: "Project menu" }).click();
  await other.getByRole("menuitem", { name: "Delete map…" }).click();
  await other
    .getByRole("dialog", { name: /Delete/ })
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await other.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await other.close();
  await opened(home);
  await notice("“Recipes” was deleted in another tab").waitFor();
  await page.waitForTimeout(300);
  expect(
    await page.locator('[data-node-id][data-selected="true"]').count(),
  ).toBe(0);
  // Long after the map was taken, keys still find nothing selected.
  await page.waitForTimeout(1600);
  await page.keyboard.type("zz");
  await page.waitForTimeout(200);
  expect(await call("text", idea)).toBe("Cooking");
});

test("the shared outline says which ideas are map ideas, and Ctrl+Enter on one opens its map", async () => {
  await sharedMaps();
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await page.getByRole("button", { name: "Outline" }).click();
  const row = page.getByRole("treeitem", { name: "Cooking, map: Recipes" });
  await row.waitFor();
  expect(
    await page.getByRole("treeitem", { name: "Secret, private map" }).count(),
  ).toBe(1);
  await row.click();
  await row.focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await sharedAt("recipes-link");
});

test("a map deleted in a tab closed at once, then the open map deleted, goes back past both", async () => {
  const { recipes, home, idea } = await twoMaps();
  await newMap("Pantry");
  await openMap(home);
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  const stock = await addChild(await rootId(), "Stock");
  await node(stock).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("option", { name: /^New map “Stock”/ })
    .click();
  await page.waitForSelector(
    `[data-node-id="${stock}"][data-map-link="ready"]`,
  );
  await node(stock).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  const stockMap = await call("projectId");
  // Home → Recipes → Stock. Recipes is deleted in a tab closed as soon as
  // its dialog goes, before it finished.
  const deleteThere = async (id: string, closeAtOnce: boolean) => {
    const other = await context.newPage();
    other.on("pageerror", (error) => errors.push(error));
    await other.goto(harnessUrl(`?map=${id}`));
    await other.waitForSelector('[data-storage-ready="true"]');
    await other.waitForFunction(
      (map) => window.harness.projectId() === map,
      id,
    );
    await other.getByRole("button", { name: "Project menu" }).click();
    await other.getByRole("menuitem", { name: "Delete map…" }).click();
    const dialog = other.getByRole("dialog", { name: /Delete/ });
    await dialog
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    if (closeAtOnce) await dialog.waitFor({ state: "hidden" });
    else
      await other.waitForFunction(
        (map) => window.harness.projectId() !== map,
        id,
      );
    await other.close();
  };
  await deleteThere(recipes, true);
  await page.waitForTimeout(1000);
  await deleteThere(stockMap, false);
  const started = Date.now();
  await opened(home);
  expect(Date.now() - started).toBeLessThan(2500);
  await notice("“Stock” and “Recipes” were deleted. Opened “Home”").waitFor();
  await addressShows(home);
});

test("an idea with the keys in a shared map, deleted by its owner, leaves them with the map", async () => {
  await sharedMaps();
  let deleted = false;
  await page.route(/\/api\/getSharedProject\.php$/, (route) => {
    const { token } = route.request().postDataJSON() as { token: string };
    if (token !== "home-link" || !deleted) return route.fallback();
    // The owner deleted Cooking.
    const home = createProjectDocument(
      "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b",
      "Home",
      { text: "Home" },
    );
    createChild(home, home.view().nodes[0].id, {
      text: "Secret",
      map: "3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c",
    });
    return route.fulfill({
      json: {
        projectId: home.id,
        name: "Home",
        revision: "2",
        encoding: "loro-snapshot",
        data: Buffer.from(home.snapshot()).toString("base64"),
      },
    });
  });
  await page.goto("about:blank");
  await page.goto(sharedUrl("home-link"));
  await idea("Cooking").waitFor();
  await page.waitForSelector('[data-map-link="ready"]');
  await idea("Cooking").click();
  const open = page.getByRole("button", { name: "Open map" });
  await open.focus();
  deleted = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await idea("Cooking").waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document.activeElement?.classList.contains("map-canvas"),
  );
});
