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

// Map ideas in headless Chromium: ideas that link to another map, to open,
// peek into, unlink or copy in. Maps are made through the project menu, as
// people make them, so the picker lists them from the real catalog.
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
    optimizeDeps: { entries: [`${import.meta.dir}/harness.html`] },
  });
  await server.listen();
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

beforeEach(async () => {
  // Reduced motion turns off view easing, so geometry is final after a frame.
  context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    permissions: ["clipboard-read", "clipboard-write"],
    reducedMotion: "reduce",
  });
  page = await context.newPage();
  errors = [];
  page.on("pageerror", (error) => errors.push(error));
  const url = server.resolvedUrls?.local[0] ?? "http://localhost:5199/";
  await page.goto(new URL(`/@fs/${import.meta.dir}/harness.html`, url).href);
  await ready();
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
const selected = () =>
  page.locator("[data-selected=true]").getAttribute("data-node-id");
const notice = (text: string | RegExp) =>
  page.getByRole("status").filter({ hasText: text });
const nodeData = async (id: string) =>
  (await call("content")).nodes.find((node) => node.id === id);
const linkOf = async (id: string) => (await nodeData(id))?.map;
const picker = () => page.getByRole("dialog", { name: "Choose a map" });
const filter = () =>
  page.getByRole("combobox", { name: "Filter maps by name" });
const option = (name: string | RegExp) =>
  picker().getByRole("option", { name });
const toolbarButton = (name: string) =>
  page.getByRole("button", { name, exact: true });
const trail = () => page.getByRole("navigation", { name: "Map trail" });

// A query read before it has data suspends the route, which takes the whole
// canvas out of the page for a moment: the screen blanks, and focus and keys
// are lost. Counts how often the canvas leaves the page from now on.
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
const focused = () =>
  page.evaluate(
    () =>
      document.activeElement?.getAttribute("aria-label") ??
      document.activeElement?.tagName,
  );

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
// Makes a new map with a name and ideas, and opens it.
async function newMap(name: string, children: string[] = []) {
  const previous = await call("projectId");
  await projectMenu("New map");
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
  );
  await ready();
  await rename(name);
  const root = await rootId();
  for (const text of children) await addChild(root, text);
  return { id: await call("projectId"), root };
}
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
// A map "Recipes" with three ideas, then a map "Home" with an idea to link.
async function twoMaps() {
  await rename("Recipes");
  const recipes = await call("projectId");
  const recipesRoot = await rootId();
  for (const text of ["Soups", "Breads", "Desserts"])
    await addChild(recipesRoot, text);
  const home = await newMap("Home");
  const idea = await addChild(home.root, "Cooking");
  return { recipes, home: home.id, homeRoot: home.root, idea };
}
async function link(idea: string, name: string) {
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill(name);
  await option(new RegExp(`^${name}`)).click();
  await picker().waitFor({ state: "hidden" });
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
}

test("an idea links to a map through the picker and shows its name and shape", async () => {
  const { recipes, homeRoot, idea } = await twoMaps();
  await watchCanvas();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  // It opens filtered by the idea's text, all selected, ready to type over.
  expect(await filter().inputValue()).toBe("Cooking");
  expect(
    await filter().evaluate(
      (input: HTMLInputElement) =>
        (input.selectionEnd ?? 0) - (input.selectionStart ?? 0),
    ),
  ).toBe(7);
  // Once the maps are read, no map is called that: it offers a new one.
  await option(/^New map “Cooking”/).waitFor();
  expect(await option(/^Recipes/).count()).toBe(0);
  await page.keyboard.type("rec");
  // Other maps only: the open one is never a choice.
  await option(/^Recipes/).waitFor();
  expect(await option(/^Home/).count()).toBe(0);
  expect(
    await picker().getByRole("button", { name: "Link", exact: true }).count(),
  ).toBe(1);
  await page.keyboard.press("Enter");
  await picker().waitFor({ state: "hidden" });

  expect(await linkOf(idea)).toBe(recipes);
  await notice("“Cooking” now stands for “Recipes”").waitFor();
  // The map kept its place in the page, and the keys go back to it.
  expect(await canvasDetached()).toBe(0);
  expect(await focused()).toBe("Mind map canvas");
  // It shows as loading until the linked map is read.
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  const card = node(idea);
  expect(await card.locator("[data-idea-text]").textContent()).toBe("Cooking");
  expect(await card.locator(".map-idea-subtitle").textContent()).toBe(
    "Recipes",
  );
  // Three ideas under the central one draw three bars.
  expect(await card.locator(".map-idea-thumb .map-thumb rect").count()).toBe(4);
  // The selection stays, with the map idea's own actions.
  expect(await selected()).toBe(idea);
  await toolbarButton("Open map").waitFor();
  await toolbarButton("Peek").waitFor();

  // Undo and redo the link.
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForFunction(
    (id) => !document.querySelector(`[data-node-id="${id}"][data-map-link]`),
    idea,
  );
  expect(await linkOf(idea)).toBeUndefined();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(recipes);

  // A map named like the idea shows no second line.
  const same = await addChild(homeRoot, "Recipes");
  await link(same, "Recipes");
  expect(await node(same).locator(".map-idea-subtitle").count()).toBe(0);
  // The picker counts the maps that already use one.
  await node(same).click();
  await page.keyboard.press("Alt+l");
  // Relinking starts on the map linked now, whatever sorts first.
  await page.waitForFunction(() =>
    document
      .querySelector('[role="option"][aria-selected="true"]')
      ?.textContent?.startsWith("Recipes"),
  );
  expect(await filter().inputValue()).toBe("");
  await filter().fill("Rec");
  expect(await option(/^Recipes/).textContent()).toContain("Linked");
  expect(await option(/^Recipes/).textContent()).toContain("Used in 1 map");
  await page.keyboard.press("Escape");
  await picker().waitFor({ state: "hidden" });
  expect(await selected()).toBe(same);
});

test("a map idea opens its map, and the trail leads back with it selected", async () => {
  const { recipes, home, idea } = await twoMaps();
  await link(idea, "Recipes");
  await node(idea).click();
  await toolbarButton("Open map").click();
  await opened(recipes);
  await ready();
  expect(await trail().textContent()).toContain("Home");
  await trail().getByRole("button").click();
  await opened(home);
  await ready();
  expect(await trail().count()).toBe(0);
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-node-id="${id}"]`)
        ?.getAttribute("data-selected") === "true",
    idea,
  );

  // The keyboard and the menu open it too.
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(recipes);
  await ready();
  await trail().getByRole("button").click();
  await opened(home);
  await ready();
  await node(idea).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Open “Recipes”/ }).click();
  await opened(recipes);
  await ready();
  // Opening a map another way leaves the trail.
  await openMap(home);
  expect(await trail().count()).toBe(0);
});
