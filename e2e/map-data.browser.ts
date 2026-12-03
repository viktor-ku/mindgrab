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
  const homeBackup = await download("Export JSON");
  expect(JSON.parse(homeBackup).project.id).toBe(home);
  await openMap(recipes);
  const recipesBackup = await download("Export JSON");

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
