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
import type { Harness } from "./harness";

// What a map idea's link becomes outside the map: in search, in a Markdown
// outline and in backups imported elsewhere.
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
    cacheDir: "node_modules/.vite-map-data-tests",
    logLevel: "error",
    server: {
      port: 5201,
      strictPort: false,
      fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    },
    optimizeDeps: { entries: [`${import.meta.dir}/harness.html`] },
  });
  await server.listen();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

// A fresh browser context has no maps: another device, as far as the app
// can tell.
async function openBrowser() {
  context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    reducedMotion: "reduce",
  });
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error));
  const url = server.resolvedUrls?.local[0] ?? "http://localhost:5201/";
  await page.goto(new URL(`/@fs/${import.meta.dir}/harness.html`, url).href);
  await ready();
}

beforeEach(async () => {
  errors = [];
  await openBrowser();
});

afterEach(async () => {
  expect(errors).toEqual([]);
  await context.close();
});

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
const picker = () => page.getByRole("dialog", { name: "Choose a map" });

async function addChild(parent: string, text: string) {
  const id = await call("addChild", parent, text);
  if (!id) throw new Error("Child was not created.");
  await node(id).waitFor();
  return id;
}
async function projectMenu(item: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  // Menu item names include their shortcut hints, such as "Save now ⌘S".
  await page.getByRole("menuitem", { name: item }).first().click();
}
async function rename(name: string) {
  const input = page.getByRole("textbox", { name: "Project name" });
  await input.fill(name);
  await input.press("Enter");
}
const opened = (id: string) =>
  page.waitForFunction((id) => window.harness.projectId() === id, id);
async function openMap(id: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("menuitem", { name: "Open map" }).first().click();
  await page.locator("#saved-projects").waitFor();
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${id.slice(0, 8)}$`) })
    .click();
  await opened(id);
  await ready();
}
// A map "Recipes" with an idea, then a map "Home" whose idea "Cooking" links
// to it.
async function linkedMaps() {
  await rename("Recipes");
  const recipes = await call("projectId");
  await addChild(await rootId(), "Soups");
  await projectMenu("New map");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    recipes,
  );
  await ready();
  await rename("Home");
  const home = await call("projectId");
  const idea = await addChild(await rootId(), "Cooking");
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
  return { recipes, home, idea };
}
// Saves go to downloads instead of the save dialog.
async function download(item: string) {
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const saved = page.waitForEvent("download");
  await projectMenu(item);
  const path = await (await saved).path();
  if (!path) throw new Error("No downloaded file.");
  return Bun.file(path).text();
}
async function uploadProject(json: string) {
  await page.evaluate(() =>
    Object.defineProperty(window, "showOpenFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const previous = await call("projectId");
  const chooser = page.waitForEvent("filechooser");
  await projectMenu("Import backup");
  await (await chooser).setFiles({
    name: "map.mindgrab.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
  );
  await ready();
  return call("projectId");
}
const cookingIdea = async () => {
  const idea = (await call("content")).nodes.find(
    (node) => node.text === "Cooking",
  );
  if (!idea) throw new Error("No Cooking idea.");
  return idea;
};

test("search finds a map idea by its linked map's name", async () => {
  const { idea } = await linkedMaps();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("recipes");
  const result = page
    .getByRole("listbox", { name: "Search results" })
    .getByRole("option");
  expect(await result.count()).toBe(1);
  // The result shows the idea's text, and the map's name with the match.
  expect(await result.locator("mark").textContent()).toBe("Recipes");
  expect(await result.textContent()).toContain("Cooking");
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  expect(
    await page.locator("[data-selected=true]").getAttribute("data-node-id"),
  ).toBe(idea);
});

test("a Markdown outline names a map idea's map", async () => {
  await linkedMaps();
  const markdown = await download("Export Markdown outline");
  expect(markdown).toBe("# Home\n\n- New idea\n  - Cooking → Recipes\n");
});

test("backups of linked maps keep their links when imported elsewhere", async () => {
  const { recipes, home } = await linkedMaps();
  const homeBackup = await download("Export backup");
  expect(JSON.parse(homeBackup).project.id).toBe(home);
  await openMap(recipes);
  const recipesBackup = await download("Export backup");

  // Another browser, without either map: both keep their ids, so the link
  // leads to the imported Recipes.
  await context.close();
  await openBrowser();
  expect(await uploadProject(recipesBackup)).toBe(recipes);
  expect(await uploadProject(homeBackup)).toBe(home);
  const idea = await cookingIdea();
  expect(idea.map).toBe(recipes);
  await page.waitForSelector(
    `[data-node-id="${idea.id}"][data-map-link="ready"]`,
  );
  expect(await node(idea.id).locator(".map-idea-subtitle").textContent()).toBe(
    "Recipes",
  );

  // Importing a map that is still here makes a copy under a new id; its
  // link still leads to the same Recipes.
  const copy = await uploadProject(homeBackup);
  expect(copy).not.toBe(home);
  expect((await cookingIdea()).map).toBe(recipes);
});

test("importing the backup of a deleted map brings it back, and its links lead to it again", async () => {
  const { recipes, home } = await linkedMaps();
  await openMap(recipes);
  const backup = await download("Export backup");
  await projectMenu("Delete map…");
  const dialog = page.getByRole("dialog", { name: /Delete/ });
  await dialog.getByRole("button", { name: "Delete map", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction((id) => window.harness.projectId() === id, home);
  const idea = await cookingIdea();
  await page.waitForSelector(
    `[data-node-id="${idea.id}"][data-map-link="missing"]`,
  );

  expect(await uploadProject(backup)).toBe(recipes);
  // It stays: a reload still has it, and the link resolves.
  await openMap(home);
  await page.reload();
  await ready();
  await page.waitForSelector(
    `[data-node-id="${idea.id}"][data-map-link="ready"]`,
  );
  await openMap(recipes);
});

test("Enter in search keeps the result shown highlighted, after another device's edit changed the list", async () => {
  const root = await rootId();
  const first = await addChild(root, "Recipes one");
  const second = await addChild(root, "Recipes two");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("recipes");
  const results = page
    .getByRole("listbox", { name: "Search results" })
    .getByRole("option");
  await page.waitForFunction(
    (id) =>
      document
        .querySelector("[data-selected=true]")
        ?.getAttribute("data-node-id") === id,
    first,
  );
  // Another device renames the first result: only the second is left.
  await call("edit", first, 0, "Recipes one".length, "Pantry");
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[aria-label="Search results"] [role="option"]')
        .length === 1,
  );
  expect(await results.first().textContent()).toContain("Recipes two");
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  expect(
    await page.locator("[data-selected=true]").getAttribute("data-node-id"),
  ).toBe(second);
});

test("the highlighted search result scrolls into view", async () => {
  const root = await rootId();
  for (let index = 1; index <= 30; index++)
    await call("addChild", root, `Card ${index}`);
  await page.waitForFunction(
    () => document.querySelectorAll("[data-node-id]").length > 30,
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("card");
  for (let step = 0; step < 20; step++) await field.press("ArrowDown");
  const inView = await page.evaluate(() => {
    const list = document.querySelector('[aria-label="Search results"]');
    const row = list?.querySelector('[aria-selected="true"]');
    if (!list || !row) return false;
    const l = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return r.top >= l.top - 1 && r.bottom <= l.bottom + 1;
  });
  expect(inView).toBe(true);
});

test("when the highlighted search result leaves the list, the last one left is highlighted, and Enter keeps it", async () => {
  const root = await rootId();
  await addChild(root, "Recipe Alpha");
  const bravo = await addChild(root, "Recipe Bravo");
  const charlie = await addChild(root, "Recipe Charlie");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("recipe");
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  const highlighted = page
    .getByRole("listbox", { name: "Search results" })
    .locator('[role="option"][aria-selected="true"]');
  expect(await highlighted.textContent()).toContain("Recipe Charlie");
  // Another device renames the highlighted one out of the results.
  await call("edit", charlie, 0, "Recipe".length, "Pantry");
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[aria-label="Search results"] [role="option"]')
        .length === 2,
  );
  expect(await highlighted.textContent()).toContain("Recipe Bravo");
  // The map shows the one highlighted now, before Enter too.
  await page.waitForFunction(
    (id) =>
      document
        .querySelector("[data-selected=true]")
        ?.getAttribute("data-node-id") === id,
    bravo,
  );
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  expect(
    await page.locator("[data-selected=true]").getAttribute("data-node-id"),
  ).toBe(bravo);
});

test("an edit elsewhere that drops an earlier match keeps the highlight on its idea", async () => {
  const root = await rootId();
  const alpha = await addChild(root, "Recipe Alpha");
  await addChild(root, "Recipe Bravo");
  const charlie = await addChild(root, "Recipe Charlie");
  await addChild(root, "Recipe Delta");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.fill("recipe");
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  const highlighted = page
    .getByRole("listbox", { name: "Search results" })
    .locator('[role="option"][aria-selected="true"]');
  expect(await highlighted.textContent()).toContain("Recipe Charlie");
  await call("edit", alpha, 0, "Recipe".length, "Pantry");
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[aria-label="Search results"] [role="option"]')
        .length === 3,
  );
  expect(await highlighted.textContent()).toContain("Recipe Charlie");
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  expect(
    await page.locator("[data-selected=true]").getAttribute("data-node-id"),
  ).toBe(charlie);
});
