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
import { PROJECT_FILE_VERSION } from "../webapp/src/project-import-export";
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
const childTexts = async (id: string) => {
  const content = await call("content");
  const children = content.nodes.find((node) => node.id === id)?.children;
  return (children ?? []).map(
    (child) => content.nodes.find((node) => node.id === child)?.text,
  );
};
const picker = () => page.getByRole("dialog", { name: "Choose a map" });
const filter = () =>
  page.getByRole("combobox", { name: "Filter maps by name" });
const option = (name: string | RegExp) =>
  picker().getByRole("option", { name });
const peekPanel = () => page.locator(".map-peek");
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
    name: "Home.mindgrab.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
  );
  await ready();
}
async function downloadProject() {
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const download = page.waitForEvent("download");
  await projectMenu("Export backup");
  const path = await (await download).path();
  if (!path) throw new Error("No downloaded file.");
  return Bun.file(path).text();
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

test("relinking among many maps starts with the linked map in view", async () => {
  await rename("Recipes");
  for (const name of [
    "Alpha",
    "Bravo",
    "Charlie",
    "Delta",
    "Echo",
    "Foxtrot",
    "Golf",
    "Hotel",
    "India",
  ])
    await newMap(name);
  const home = await newMap("Home");
  const idea = await addChild(home.root, "Cooking");
  await link(idea, "Recipes");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await page.waitForFunction(() =>
    document
      .querySelector('[role="option"][aria-selected="true"]')
      ?.textContent?.startsWith("Recipes"),
  );
  // The highlighted row is scrolled into the list's view.
  await page.waitForFunction(() => {
    const row = document.querySelector('[role="option"][aria-selected="true"]');
    const list = row?.closest('[role="listbox"]');
    if (!row || !list) return false;
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    return r.top >= l.top - 1 && r.bottom <= l.bottom + 1;
  });
  await page.keyboard.press("Escape");
  await picker().waitFor({ state: "hidden" });
});

test("after typing, a map renamed in another tab doesn't take the highlight", async () => {
  await rename("Recipes");
  const reading = (await newMap("Reading list")).id;
  const other = (await newMap("Zed")).id;
  const home = await newMap("Home");
  const idea = await addChild(home.root, "Dinner");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("re");
  await page.waitForFunction(() =>
    document
      .querySelector('[role="option"][aria-selected="true"]')
      ?.textContent?.startsWith("Reading list"),
  );
  // Another tab renames "Zed" so that it sorts first among the matches.
  const first = page;
  const second = await context.newPage();
  page = second;
  try {
    await page.goto(first.url());
    await ready();
    await openMap(other);
    await rename("Re aardvark");
  } finally {
    page = first;
  }
  await option(/^Re aardvark/).waitFor();
  await second.close();
  await page.keyboard.press("Enter");
  await picker().waitFor({ state: "hidden" });
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(reading);
});

test("the highlighted map deleted in another tab leaves no row for a waiting Enter", async () => {
  await rename("Recipes");
  const reading = (await newMap("Reading list")).id;
  const home = await newMap("Home");
  const idea = await addChild(home.root, "Dinner");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  // Typed a letter at a time over the idea's text, as a person does.
  await page.keyboard.type("rea", { delay: 30 });
  await page.waitForFunction(() =>
    document
      .querySelector('[role="option"][aria-selected="true"]')
      ?.textContent?.startsWith("Reading list"),
  );
  const first = page;
  const second = await context.newPage();
  page = second;
  try {
    await page.goto(first.url());
    await ready();
    await openMap(reading);
    await projectMenu("Delete map…");
    await page
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await page.waitForFunction(
      (id) => window.harness.projectId() !== id,
      reading,
    );
  } finally {
    page = first;
  }
  await second.close();
  await option(/^Reading list/).waitFor({ state: "detached" });
  // Nothing took its place: not "New map “rea”", nor another map.
  expect(
    await picker().locator('[role="option"][aria-selected="true"]').count(),
  ).toBe(0);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  await picker().waitFor();
  expect(await linkOf(idea)).toBeUndefined();
  // An arrow starts the highlight again from the top.
  await page.keyboard.press("ArrowDown");
  await picker()
    .locator('[role="option"][aria-selected="true"]')
    .first()
    .waitFor();
});

test("an Enter meant for the picker makes no idea after another tab deletes its map", async () => {
  await rename("Other");
  const zeta = await newMap("Zeta");
  const idea = await addChild(zeta.root, "Link me");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Oth");
  // Every notice shown, however briefly.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seenNotices: string[] }).seenNotices = seen;
    new MutationObserver(() => {
      for (const notice of document.querySelectorAll(".notice"))
        if (notice.textContent && !seen.includes(notice.textContent))
          seen.push(notice.textContent);
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  const first = page;
  const second = await context.newPage();
  page = second;
  try {
    await page.goto(first.url());
    await ready();
    await openMap(zeta.id);
    await projectMenu("Delete map…");
    await page
      .getByRole("dialog", { name: /Delete/ })
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await page.waitForFunction(
      (id) => window.harness.projectId() !== id,
      zeta.id,
    );
  } finally {
    page = first;
  }
  await second.close();
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    zeta.id,
  );
  const before = (await call("content")).nodes.length;
  // A beat later, as a person still finishing what they were typing.
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.waitForTimeout(200);
  const after = (await call("content")).nodes;
  expect(after.length).toBe(before);
  expect(after.some((entry) => entry.text === "x")).toBe(false);
  // The map went, not just the idea: no notice says otherwise.
  const seen = await page.evaluate(
    () => (window as unknown as { seenNotices: string[] }).seenNotices,
  );
  expect(seen.some((text) => text.includes("idea you were linking"))).toBe(
    false,
  );
});

test("Enter in the picker before the maps are read takes the map of that name once they are", async () => {
  const { recipes, homeRoot } = await twoMaps();
  const idea = await addChild(homeRoot, "Recipes");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await page.keyboard.press("Enter");
  // The Enter waits for the maps and then takes the one named "Recipes".
  await picker().waitFor({ state: "hidden" });
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(recipes);
  await page.getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("menuitem", { name: "Open map" }).first().click();
  await page.locator("#saved-projects").waitFor();
  expect(
    await page.getByRole("menuitem", { name: /^Recipes · / }).count(),
  ).toBe(1);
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

test("a peek shows the map view only, follows its idea, and Esc or a press outside close it", async () => {
  const { recipes, idea } = await twoMaps();
  await link(idea, "Recipes");
  await watchCanvas();
  await node(idea).click();
  await page.keyboard.press("Alt+p");
  await peekPanel().waitFor();
  const panel = peekPanel();
  await panel.locator("[data-node-id]").first().waitFor();
  // It takes the focus, and the map behind stays in the page meanwhile.
  expect(await focused()).toBe("Recipes, view only");
  expect(await canvasDetached()).toBe(0);
  expect(await panel.getByRole("heading").textContent()).toBe("Recipes");
  expect(await panel.textContent()).toContain("View only");
  await panel.locator("[data-node-id]").first().waitFor();
  expect(
    await panel
      .locator("[data-node-id] [data-idea-text], [data-node-id] button")
      .allTextContents(),
  ).toEqual(expect.arrayContaining(["Soups", "Breads", "Desserts"]));
  // Open and close are the same size.
  const open = await panel.getByRole("button", { name: /^Open/ }).boundingBox();
  const close = await panel
    .getByRole("button", { name: "Close peek" })
    .boundingBox();
  expect(open?.height).toBe(close?.height);
  // It stands beside its idea.
  const anchor = await node(idea).boundingBox();
  const box = await panel.boundingBox();
  if (!anchor || !box) throw new Error("No peek or idea on screen.");
  expect(
    box.x >= anchor.x + anchor.width || box.x + box.width <= anchor.x,
  ).toBe(true);

  // Nothing inside can be written in or selected.
  const soups = panel.locator("[data-node-id]", { hasText: "Soups" });
  await soups.dblclick({ force: true });
  expect(await page.getByLabel("Node text").count()).toBe(0);
  const ids = await call("ids");
  await page.keyboard.type("x");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Tab");
  expect(await panel.locator("[data-selected=true]").count()).toBe(0);
  await peekPanel().waitFor();
  // Keys in the peek reach nothing behind it either.
  expect(await call("ids")).toEqual(ids);
  expect(await call("text", idea)).toBe("Cooking");
  // A drag pans the peek and leaves the map behind where it was.
  const behind = await node(idea).boundingBox();
  const inner = panel.locator(".map-peek-body > div");
  const before = await inner.evaluate((el) => el.style.transform);
  const body = await panel.locator(".map-peek-body").boundingBox();
  if (!body) throw new Error("No peek body.");
  await page.mouse.move(body.x + 40, body.y + 40);
  await page.mouse.down();
  await page.mouse.move(body.x + 120, body.y + 90, { steps: 5 });
  await page.mouse.up();
  expect(await inner.evaluate((el) => el.style.transform)).not.toBe(before);
  expect(await node(idea).boundingBox()).toEqual(behind);
  // So do the keys: the arrows pan, + zooms, and the map behind stays.
  for (const key of ["ArrowDown", "ArrowRight", "+"]) {
    const was = await inner.evaluate((el) => el.style.transform);
    await page.keyboard.press(key);
    expect(await inner.evaluate((el) => el.style.transform)).not.toBe(was);
  }
  expect(await node(idea).boundingBox()).toEqual(behind);
  expect(await selected()).toBe(idea);
  // Tab goes round the peek's own buttons and never reaches the map.
  const focusedText = () =>
    page.evaluate(() =>
      document.activeElement?.closest(".map-peek")
        ? (document.activeElement.getAttribute("aria-label") ??
          document.activeElement.textContent?.trim())
        : "elsewhere",
    );
  await page.keyboard.press("Tab");
  expect(await focusedText()).toBe("Open");
  await page.keyboard.press("Tab");
  expect(await focusedText()).toBe("Close peek");
  await page.keyboard.press("Tab");
  expect(await focusedText()).toBe("Open");
  await page.keyboard.press("Shift+Tab");
  expect(await focusedText()).toBe("Close peek");
  expect(await call("ids")).toEqual(ids);
  await page.keyboard.press("Escape");
  await peekPanel().waitFor({ state: "detached" });
  // The idea stays selected, and the keys are the map's again.
  expect(await selected()).toBe(idea);
  expect(await focused()).toBe("Mind map canvas");

  // The toolbar's Peek toggles it; a press on the map closes it.
  await toolbarButton("Peek").click();
  await peekPanel().waitFor();
  expect(await toolbarButton("Peek").getAttribute("aria-pressed")).toBe("true");
  await toolbarButton("Peek").click();
  await peekPanel().waitFor({ state: "detached" });
  await toolbarButton("Peek").click();
  await peekPanel().waitFor();
  await page.mouse.click(20, 400);
  await peekPanel().waitFor({ state: "detached" });
  // Scrolling the map along keeps the peek beside its idea.
  await node(idea).click();
  await page.keyboard.press("Alt+p");
  await peekPanel().waitFor();
  await page.mouse.move(20, 400);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(100);
  const moved = await node(idea).boundingBox();
  const followed = await peekPanel().boundingBox();
  if (!moved || !followed) throw new Error("No peek or idea on screen.");
  expect(
    followed.x >= moved.x + moved.width - 1 ||
      followed.x + followed.width <= moved.x + 1,
  ).toBe(true);
  expect(followed.y).toBeLessThan(moved.y + moved.height);
  expect(followed.y + followed.height).toBeGreaterThan(moved.y);
  await page.keyboard.press("Escape");
  await peekPanel().waitFor({ state: "detached" });

  // Its own shortcut works from inside it: Alt+P closes it again.
  await node(idea).click();
  await page.keyboard.press("Alt+p");
  await peekPanel().waitFor();
  expect(await focused()).toBe("Recipes, view only");
  await page.keyboard.press("Alt+p");
  await peekPanel().waitFor({ state: "detached" });

  // Open in the peek opens the map.
  await node(idea).click();
  await page.keyboard.press("Alt+p");
  await peekPanel().getByRole("button", { name: /^Open/ }).click();
  await opened(recipes);
  await peekPanel().waitFor({ state: "detached" });
  expect(errors).toEqual([]);
});

test("unlink keeps the idea's text, note and color, and undoes", async () => {
  const { recipes, idea } = await twoMaps();
  await call("editNote", idea, 0, 0, "Weekly plan");
  await link(idea, "Recipes");
  const before = await nodeData(idea);
  await node(idea).click({ button: "right" });
  // The map idea's menu.
  const menu = page.getByRole("menu");
  for (const name of [
    /^Open “Recipes”/,
    /^Peek inside/,
    /^Link another map…/,
    /^Turn into a copy/,
    /^Unlink/,
  ])
    expect(await menu.getByRole("menuitem", { name }).count()).toBe(1);
  expect(
    await menu.getByRole("menuitem", { name: /^Link to a map…/ }).count(),
  ).toBe(0);
  await menu.getByRole("menuitem", { name: /^Unlink/ }).click();
  await notice("“Cooking” is a plain idea again").waitFor();
  const after = await nodeData(idea);
  expect(after?.map).toBeUndefined();
  expect(after?.text).toBe("Cooking");
  expect(after?.note).toBe(before?.note);
  expect(after?.color).toBe(before?.color);
  expect(await node(idea).getAttribute("data-map-link")).toBeNull();
  expect(await toolbarButton("Open map").count()).toBe(0);
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(recipes);
});

test("Copy in the picker pastes a map's ideas under the idea without linking", async () => {
  const { idea } = await twoMaps();
  await node(idea).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Link to a map…/ }).click();
  await picker().waitFor();
  await picker()
    .getByRole("button", { name: /^Copy its ideas/ })
    .click();
  // Copying starts from every map, and needs one that is there: no new map
  // is offered.
  expect(await filter().inputValue()).toBe("");
  await option(/^Recipes/).waitFor();
  expect(await option(/^New map/).count()).toBe(0);
  await filter().fill("Recipes");
  await option(/^Recipes/).click();
  await notice("Copied 3 ideas from “Recipes”").waitFor();
  expect(await linkOf(idea)).toBeUndefined();
  expect(await childTexts(idea)).toEqual(["Soups", "Breads", "Desserts"]);
  // One undo takes the whole copy back.
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForFunction(
    async (id) =>
      (window.harness.content().nodes.find((node) => node.id === id)?.children
        .length ?? -1) === 0,
    idea,
  );
});

test("copying another map onto a map idea takes the link's place, and says so", async () => {
  const { recipes, home, idea } = await twoMaps();
  await newMap("Pantry", ["Rice", "Beans"]);
  await openMap(home);
  await link(idea, "Recipes");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("button", { name: /^Copy its ideas/ })
    .click();
  await filter().fill("Pantry");
  await option(/^Pantry/).click();
  await notice(
    "Copied 2 ideas from “Pantry” in place of the link to “Recipes”",
  ).waitFor();
  // Open and Peek no longer lead to Recipes.
  expect(await linkOf(idea)).toBeUndefined();
  expect(await childTexts(idea)).toEqual(["Rice", "Beans"]);
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(recipes);
  expect(await childTexts(idea)).toEqual([]);
});

test("copying a map with nothing to copy keeps the link to it", async () => {
  const { home, idea } = await twoMaps();
  const { id: blank } = await newMap("Blank");
  await openMap(home);
  await link(idea, "Blank");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await picker()
    .getByRole("button", { name: /^Copy its ideas/ })
    .click();
  await filter().fill("Blank");
  await option(/^Blank/).click();
  await notice(
    "“Blank” has only its central idea, so there is nothing to copy yet",
  ).waitFor();
  expect(await linkOf(idea)).toBe(blank);
  expect(await childTexts(idea)).toEqual([]);
});

test("Ctrl+Enter at once after making a new map for a linked idea opens the new map, linked", async () => {
  const { recipes, home, idea } = await twoMaps();
  await link(idea, "Recipes");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Brand new syllabus");
  await option(/^New map “Brand new syllabus”/).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (ids) => !ids.includes(window.harness.projectId()),
    [home, recipes],
  );
  const made = await call("projectId");
  await openMap(home);
  expect(await linkOf(idea)).toBe(made);
});

test("Ctrl+Enter at once after making the first map for an idea opens it, linked", async () => {
  const { recipes, home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Brand new syllabus");
  await option(/^New map “Brand new syllabus”/).waitFor();
  // The idea links nothing yet: Ctrl+Enter waits for the map being made.
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction(
    (ids) => !ids.includes(window.harness.projectId()),
    [home, recipes],
  );
  const made = await call("projectId");
  await openMap(home);
  expect(await linkOf(idea)).toBe(made);
});

test("a map idea named as its map still says it is a map", async () => {
  const { home, idea } = await twoMaps();
  await newMap("Cooking");
  await openMap(home);
  await link(idea, "Cooking");
  const button = node(idea).locator("button[aria-pressed]");
  // No subtitle shows, so only a screen reader hears the cue.
  expect(await node(idea).locator(".map-idea-subtitle").count()).toBe(0);
  expect(await button.textContent()).toBe("Cooking (map)");
});

test("a map idea named apart from its map says it is a map before the map's name", async () => {
  const { idea } = await twoMaps();
  await link(idea, "Recipes");
  const button = node(idea).locator("button[aria-pressed]");
  expect(await button.textContent()).toBe("Cooking map:Recipes");
  expect(await node(idea).locator(".map-idea-subtitle").textContent()).toBe(
    "Recipes",
  );
});

test("the idea the arrow keys select is said to a screen reader, map and all", async () => {
  const { homeRoot, idea } = await twoMaps();
  await link(idea, "Recipes");
  await node(homeRoot).click();
  await page.keyboard.press("Escape");
  const status = page.locator("[data-selection-status]");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(
    `[data-node-id="${homeRoot}"][data-selected="true"]`,
  );
  expect(await status.textContent()).toBe("New idea, selected");
  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(`[data-node-id="${idea}"][data-selected="true"]`);
  expect(await status.textContent()).toBe("Cooking, map: Recipes, selected");
  expect(await status.getAttribute("role")).toBe("status");
});

test("keys typed at machine speed after the picker's Enter never name a map", async () => {
  const { idea } = await twoMaps();
  await node(idea).click();
  // As fast as keys come, before the picker may have read the maps.
  await page.keyboard.press("Alt+l");
  await page.keyboard.type("Recipes");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kitchen stuff");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  expect(await page.getByText(/RecipesKitchen/).count()).toBe(0);
  await page.keyboard.press("Escape");
  await projectMenu("Open map");
  const list = page.locator("#saved-projects");
  await list.waitFor();
  expect(await list.getByText(/Kitchen/).count()).toBe(0);
});

test("the picker closed by its idea's delete in another tab says why", async () => {
  const { home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  const first = page;
  const second = await context.newPage();
  page = second;
  try {
    await page.goto(first.url());
    await ready();
    await openMap(home);
    await node(idea).click();
    await page.keyboard.press("Delete");
    await node(idea).waitFor({ state: "detached" });
  } finally {
    page = first;
  }
  await second.close();
  await picker().waitFor({ state: "hidden" });
  await notice("The idea you were linking was deleted").waitFor();
});

test("Ctrl+Enter at once after choosing a map with Enter opens it", async () => {
  const { recipes, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Recipes");
  await page.keyboard.press("Enter");
  // As soon as a person could, while the linked map is still being read.
  await page.waitForTimeout(60);
  await page.keyboard.press("ControlOrMeta+Enter");

  await opened(recipes);
});

test("Copy ideas from a map… opens the picker ready to copy, from every map", async () => {
  const { idea } = await twoMaps();
  await node(idea).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy ideas from a map…" }).click();
  await picker().waitFor();
  expect(await filter().inputValue()).toBe("");
  await option(/^Recipes/).click();
  await notice("Copied 3 ideas from “Recipes”").waitFor();
  expect(await linkOf(idea)).toBeUndefined();
  expect(await childTexts(idea)).toEqual(["Soups", "Breads", "Desserts"]);
});

test("a backup of a map with map ideas says the maps it links need their own", async () => {
  const { idea } = await twoMaps();
  await link(idea, "Recipes");
  await downloadProject();
  await notice(
    "Exported “Home”. Back up its linked map too, to keep the links.",
  ).waitFor();
});

test("Turn into a copy pastes the linked map's ideas and unlinks in one step", async () => {
  const { recipes, idea } = await twoMaps();
  await link(idea, "Recipes");
  await node(idea).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Turn into a copy/ }).click();
  await notice("Copied 3 ideas from “Recipes”").waitFor();
  expect(await linkOf(idea)).toBeUndefined();
  expect(await childTexts(idea)).toEqual(["Soups", "Breads", "Desserts"]);
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  expect(await linkOf(idea)).toBe(recipes);
  expect(await childTexts(idea)).toEqual([]);
});

test("the picker makes a new map and links it, keeping the open map open", async () => {
  const { home, idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Meal plans");
  await option(/^New map “Meal plans”/).click();
  await page.waitForSelector(`[data-node-id="${idea}"][data-map-link="ready"]`);
  await notice("Made the map “Meal plans” for “Cooking”").waitFor();
  expect(await call("projectId")).toBe(home);
  const map = await linkOf(idea);
  expect(map).toBeDefined();
  expect(await node(idea).locator(".map-idea-subtitle").textContent()).toBe(
    "Meal plans",
  );
  await node(idea).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await opened(map as string);
  await ready();
  expect(
    await page.getByRole("textbox", { name: "Project name" }).inputValue(),
  ).toBe("Meal plans");
  const root = await rootId();
  expect(await call("text", root)).toBe("Meal plans");
});

test("copied branches keep their map ideas, and a link to a deleted map says so", async () => {
  const { recipes, homeRoot, idea } = await twoMaps();
  await link(idea, "Recipes");
  await node(idea).click();
  const copied = await page.evaluate(() => {
    const data = new DataTransfer();
    document.querySelector("[aria-label='Mind map canvas']")?.dispatchEvent(
      new ClipboardEvent("copy", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
    return data.getData("application/x-mindgrab-branch");
  });
  expect(JSON.parse(copied).map ?? JSON.parse(copied)[0]?.map).toBe(recipes);

  const paste = (branch: unknown) =>
    page.evaluate((branch) => {
      const data = new DataTransfer();
      data.setData("text/plain", "- pasted");
      data.setData("application/x-mindgrab-branch", JSON.stringify(branch));
      document.querySelector("[aria-label='Mind map canvas']")?.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, branch);
  await node(homeRoot).click();
  await page.evaluate(() => {});
  await paste(JSON.parse(copied));
  await notice(/Pasted 1 idea/).waitFor();
  const pasted = (await call("content")).nodes.filter(
    (node) => node.text === "Cooking",
  );
  expect(pasted.map((node) => node.map)).toEqual([recipes, recipes]);

  // A map id no map has: the idea says the map was deleted.
  const gone = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  await node(homeRoot).click();
  await paste({ text: "Old plans", children: [], map: gone });
  const lost = (await call("content")).nodes.find(
    (node) => node.text === "Old plans",
  );
  if (!lost) throw new Error("The branch was not pasted.");
  expect(lost.map).toBe(gone);
  await page.waitForSelector(
    `[data-node-id="${lost.id}"][data-map-link="missing"]`,
  );
  expect(await node(lost.id).locator(".map-idea-subtitle").textContent()).toBe(
    "Map not found",
  );
  expect(
    await node(lost.id)
      .locator(".map-node-card")
      .evaluate((card) => getComputedStyle(card).borderStyle),
  ).toBe("dashed");
  await node(lost.id).click();
  expect(await toolbarButton("Open map").isDisabled()).toBe(true);
  expect(await toolbarButton("Peek").isDisabled()).toBe(true);
  // Shortcuts say why instead of opening nothing.
  await page.keyboard.press("ControlOrMeta+Enter");
  await notice(/deleted or is out of reach/).waitFor();
  expect(await peekPanel().count()).toBe(0);
});

test("a backup keeps its map ideas' links", async () => {
  const { recipes, idea } = await twoMaps();
  await link(idea, "Recipes");
  const json = await downloadProject();
  const file = JSON.parse(json);
  expect(file.version).toBe(PROJECT_FILE_VERSION);
  // The file nests ideas under their parents.
  expect(file.project.nodes[0].children[0]).toMatchObject({
    text: "Cooking",
    map: recipes,
  });

  await uploadProject(json);
  const imported = (await call("content")).nodes.find(
    (node) => node.text === "Cooking",
  );
  if (!imported) throw new Error("The map idea was not imported.");
  expect(imported.id).not.toBe(idea);
  expect(imported.map).toBe(recipes);
  await page.waitForSelector(
    `[data-node-id="${imported.id}"][data-map-link="ready"]`,
  );
  expect(
    await node(imported.id).locator(".map-idea-subtitle").textContent(),
  ).toBe("Recipes");
});

test("a map idea's long menu fits a short window and scrolls", async () => {
  const { idea } = await twoMaps();
  await link(idea, "Recipes");
  await page.setViewportSize({ width: 1200, height: 420 });
  const card = await node(idea).boundingBox();
  if (!card) throw new Error("The map idea is off screen.");
  await page.mouse.click(card.x + 20, card.y + 10, { button: "right" });
  const menu = page.getByRole("menu", { name: "Idea actions" });
  await menu.waitFor();
  const bounds = await menu.boundingBox();
  expect(bounds?.y).toBeGreaterThanOrEqual(8);
  expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(412);
  // Its last item is a scroll away.
  const remove = menu.getByRole("menuitem", { name: /^Delete/ });
  await remove.scrollIntoViewIfNeeded();
  await remove.click();
  await node(idea).waitFor({ state: "detached" });
});

test("copying starts from every map, and an empty filter offers them all", async () => {
  const { idea } = await twoMaps();
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  expect(await filter().inputValue()).toBe("Cooking");
  await picker()
    .getByRole("button", { name: /^Copy its ideas/ })
    .click();
  expect(await filter().inputValue()).toBe("");
  await option(/^Recipes/).waitFor();
  await filter().fill("zzz");
  await picker().getByText("No map is called “zzz”.").waitFor();
  await picker().getByRole("button", { name: "Show all maps" }).click();
  expect(await filter().inputValue()).toBe("");
  await option(/^Recipes/).waitFor();
  await page.keyboard.press("Escape");
  await picker().waitFor({ state: "hidden" });
});
