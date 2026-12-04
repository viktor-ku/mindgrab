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
import type { Browser, BrowserContext, Page, Route } from "playwright";
import { chromium } from "playwright";
import type { ViteDevServer } from "vite";
import { createServer } from "vite";
import type { ProjectDocument } from "../webapp/src/project-document";
import { openProjectDocument } from "../webapp/src/project-document";
import type { Harness } from "./harness";

// Deleting a map from the project menu, in headless Chromium, signed out:
// the dialog that asks first, the map that opens after, and the map ideas
// that linked to it. Also the link picker's row for the open map.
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
    cacheDir: "node_modules/.vite-delete-tests",
    // The account harness's API is this page's own, answered by `Cloud`.
    define: { "import.meta.env.VITE_BACKEND_URL": JSON.stringify("") },
    logLevel: "error",
    server: {
      port: 5199,
      strictPort: false,
      fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    },
    optimizeDeps: {
      entries: [
        `${import.meta.dir}/harness.html`,
        `${import.meta.dir}/accounts-harness.html`,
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

const harnessUrl = (file = "harness.html") =>
  new URL(
    `/@fs/${import.meta.dir}/${file}`,
    server.resolvedUrls?.local[0] ?? "http://localhost:5199/",
  ).href;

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

async function ready(on = page) {
  await on.waitForSelector('[data-storage-ready="true"]');
  await on.waitForSelector("[data-node-id]");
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
const notice = (text: string | RegExp, on = page) =>
  on.getByRole("status").filter({ hasText: text });
const linkOf = async (id: string) =>
  (await call("content")).nodes.find((node) => node.id === id)?.map;
const picker = () => page.getByRole("dialog", { name: "Choose a map" });
const filter = () =>
  page.getByRole("combobox", { name: "Filter maps by name" });
const option = (name: string | RegExp) =>
  picker().getByRole("option", { name });
const deleteDialog = (on = page) =>
  on.getByRole("dialog", { name: "Delete map?" });
const projectName = (on = page) =>
  on.getByRole("textbox", { name: "Project name" }).inputValue();

async function addChild(parent: string, text: string) {
  const id = await call("addChild", parent, text);
  if (!id) throw new Error("Child was not created.");
  await node(id).waitFor();
  return id;
}
async function projectMenu(item: string, on = page) {
  await on.getByRole("button", { name: "Project menu" }).click();
  await on.getByRole("menuitem", { name: item }).first().click();
}
async function rename(name: string) {
  const input = page.getByRole("textbox", { name: "Project name" });
  await input.fill(name);
  await input.press("Enter");
}
const opened = (id: string, on = page) =>
  on.waitForFunction((id) => window.harness.projectId() === id, id);
const left = (id: string, on = page) =>
  on.waitForFunction((id) => window.harness.projectId() !== id, id);
// Makes a new map with a name and ideas, and opens it.
async function newMap(name: string, children: string[] = []) {
  const previous = await call("projectId");
  await projectMenu("New map");
  await left(previous);
  await ready();
  await rename(name);
  const root = await rootId();
  for (const text of children) await addChild(root, text);
  return { id: await call("projectId"), root };
}
// The names of the maps the Open map list shows.
async function listedMaps(on = page) {
  await on.getByRole("button", { name: "Project menu" }).click();
  await on.getByRole("menuitem", { name: "Open map" }).first().click();
  const list = on.locator("#saved-projects");
  await list.waitFor();
  const labels = await list
    .getByRole("menuitem")
    .evaluateAll((items) =>
      items.map((item) => item.getAttribute("aria-label") ?? ""),
    );
  await on.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  // Each label is the name, what the row says under it, then the id's start.
  return labels.map((label) => label.replace(/ · .* · [0-9a-f]{8}$/, ""));
}
async function openMap(id: string, on = page) {
  await on.getByRole("button", { name: "Project menu" }).click();
  await on.getByRole("menuitem", { name: "Open map" }).first().click();
  await on.locator("#saved-projects").waitFor();
  await on
    .getByRole("menuitem", { name: new RegExp(` · ${id.slice(0, 8)}$`) })
    .click();
  await opened(id, on);
  await ready(on);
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
const focusedText = (on = page) =>
  on.evaluate(() => document.activeElement?.textContent?.trim());

test("deleting a linked map opens another, and the ideas that linked to it show “Map not found”", async () => {
  await rename("Recipes");
  const recipes = await call("projectId");
  await addChild(await rootId(), "Soups");
  const home = await newMap("Home");
  const cooking = await addChild(home.root, "Cooking");
  const baking = await addChild(home.root, "Baking");
  await link(cooking, "Recipes");
  await link(baking, "Recipes");
  await openMap(recipes);

  await projectMenu("Delete map…");
  const dialog = deleteDialog();
  await dialog.waitFor();
  // It names the map and the ideas that link to it, and starts on Cancel.
  await dialog
    .getByText("“Recipes” will be deleted from this browser.")
    .waitFor();
  await dialog
    .getByText(
      "2 ideas in other maps link to it. They will show “Map not found”.",
    )
    .waitFor();
  expect(await focusedText()).toBe("Cancel");
  await dialog.getByRole("button", { name: "Delete map", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });

  // The other map opens in its place.
  await opened(home.id);
  await ready();
  await notice("Deleted “Recipes”").waitFor();
  expect(await projectName()).toBe("Home");
  for (const idea of [cooking, baking]) {
    await page.waitForSelector(
      `[data-node-id="${idea}"][data-map-link="missing"]`,
    );
    expect(await node(idea).locator(".map-idea-subtitle").textContent()).toBe(
      "Map not found",
    );
    // The link itself stays, so the idea says what it was.
    expect(await linkOf(idea)).toBe(recipes);
  }
  expect(await listedMaps()).toEqual(["Home"]);

  // Nothing brings it back on the next visit.
  await page.reload();
  await ready();
  await opened(home.id);
  expect(await listedMaps()).toEqual(["Home"]);
  await page.waitForSelector(
    `[data-node-id="${cooking}"][data-map-link="missing"]`,
  );
});

test("deleting the only map leaves a fresh one", async () => {
  await rename("Scratch");
  const scratch = await call("projectId");
  await addChild(await rootId(), "Draft");
  await projectMenu("Delete map…");
  // No other map links to it, and the dialog says so.
  await deleteDialog().getByText("“Scratch” will be deleted").waitFor();
  await deleteDialog()
    .getByText("No ideas in other maps link to it.")
    .waitFor();
  await deleteDialog()
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await left(scratch);
  await ready();
  // A new map, as on a first visit: one idea, selected, ready to type.
  const content = await call("content");
  expect(content.nodes.map((node) => node.text)).toEqual(["New idea"]);
  expect(await projectName()).not.toBe("Scratch");
  expect(
    await page.locator("[data-selected=true]").getAttribute("data-node-id"),
  ).toBe(content.nodes[0].id);
  expect(await listedMaps()).toEqual([await projectName()]);
});

test("tabs that all had the only map open share the one new map", async () => {
  await rename("Scratch");
  const scratch = await call("projectId");
  const others = [];
  for (let count = 0; count < 2; count++) {
    const other = await context.newPage();
    other.on("pageerror", (error) => errors.push(error));
    await other.goto(harnessUrl());
    await ready(other);
    await opened(scratch, other);
    others.push(other);
  }
  await projectMenu("Delete map…");
  await deleteDialog()
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await left(scratch);
  const fresh = await call("projectId");
  for (const other of others) await opened(fresh, other);
  expect(await listedMaps()).toHaveLength(1);
});

test("Cancel keeps the map", async () => {
  await rename("Keeper");
  const keeper = await call("projectId");
  await projectMenu("Delete map…");
  await deleteDialog().waitFor();
  expect(await focusedText()).toBe("Cancel");
  // Enter on the focused Cancel, then the same through the button.
  await page.keyboard.press("Enter");
  await deleteDialog().waitFor({ state: "hidden" });
  await projectMenu("Delete map…");
  await deleteDialog().getByRole("button", { name: "Cancel" }).click();
  await deleteDialog().waitFor({ state: "hidden" });
  expect(await call("projectId")).toBe(keeper);
  expect(await listedMaps()).toEqual(["Keeper"]);
});

test("another tab with the deleted map open moves to another map", async () => {
  await rename("Recipes");
  const recipes = await call("projectId");
  const home = await newMap("Home");
  // A second tab opens the latest map, Home.
  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl());
  await ready(other);
  await opened(home.id, other);

  await projectMenu("Delete map…");
  await deleteDialog()
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await opened(recipes);
  await opened(recipes, other);
  await notice("“Home” was deleted in another tab", other).waitFor();
  expect(await listedMaps(other)).toEqual(["Recipes"]);
  expect(await listedMaps()).toEqual(["Recipes"]);
});

test("a peek of a map deleted in another tab closes", async () => {
  await rename("Recipes");
  const recipes = await call("projectId");
  await addChild(await rootId(), "Soups");
  const home = await newMap("Home");
  const cooking = await addChild(home.root, "Cooking");
  await link(cooking, "Recipes");
  await node(cooking).click();
  await page.keyboard.press("Alt+p");
  const peek = page.locator(".map-peek");
  await peek.waitFor();

  const other = await context.newPage();
  other.on("pageerror", (error) => errors.push(error));
  await other.goto(harnessUrl());
  await ready(other);
  await openMap(recipes, other);
  await projectMenu("Delete map…", other);
  await deleteDialog(other)
    .getByRole("button", { name: "Delete map", exact: true })
    .click();
  await peek.waitFor({ state: "detached" });
  await page.waitForSelector(
    `[data-node-id="${cooking}"][data-map-link="missing"]`,
  );
});

test("typing the open map's name shows it as the map that is open, not a new map", async () => {
  await rename("Home");
  const home = await call("projectId");
  const idea = await addChild(await rootId(), "Chores");
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("home ");
  const open = option(/This map is open/);
  await open.waitFor();
  expect(await open.textContent()).toContain("“Home” · This map is open");
  expect(await open.getAttribute("aria-disabled")).toBe("true");
  expect(await open.getAttribute("aria-selected")).toBe("false");
  expect(await option(/^New map/).count()).toBe(0);
  // Nothing to take: Enter and the arrows do nothing, nor does a press.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await open.click({ force: true });
  expect(await picker().isVisible()).toBe(true);
  // The keys stay in the filter.
  expect(
    await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    ),
  ).toBe("Filter maps by name");
  expect(await open.getAttribute("aria-selected")).toBe("false");
  expect(
    await picker()
      .getByRole("button", { name: "Link", exact: true })
      .isDisabled(),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await picker().waitFor({ state: "hidden" });
  expect(await linkOf(idea)).toBeUndefined();

  // With another map that holds the name, the keys skip to that one.
  const homework = await newMap("Homework");
  await openMap(home);
  await node(idea).click();
  await page.keyboard.press("Alt+l");
  await picker().waitFor();
  await filter().fill("Home");
  await option(/^Homework/).waitFor();
  expect(await option(/^Homework/).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("ArrowUp");
  expect(await option(/^Homework/).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("Enter");
  await picker().waitFor({ state: "hidden" });
  expect(await linkOf(idea)).toBe(homework.id);
});

// Mindgrab Cloud for one signed-in account, as the account harness sees it:
// just what saving, listing and deleting maps take.
class Cloud {
  signedIn = false;
  projects = new Map<string, ProjectDocument>();
  revisions = new Map<string, number>();
  registrations: string[] = [];
  deletions: string[] = [];
  revision(id: string) {
    return String(this.revisions.get(id) ?? 0);
  }
  advance(id: string) {
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
  }
  async route(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\//, "");
    const json = (body: unknown) => route.fulfill({ json: body });
    const error = (status: number, code: string) =>
      route.fulfill({ status, json: { error: { code, message: code } } });
    if (path === "startLogin.php") {
      this.signedIn = true;
      return route.fulfill({
        status: 303,
        headers: { Location: `/@fs/${import.meta.dir}/accounts-harness.html` },
      });
    }
    if (!this.signedIn) return error(401, "unauthenticated");
    if (path === "getMe.php")
      return json({
        id: 1,
        name: "Ada",
        email: "ada@test.example",
        external_id: "user_ada",
      });
    if (path === "listPreferences.php") return json({ preferences: [] });
    if (path === "setPreferences.php") return json({ saved: true });
    if (path === "createProject.php") {
      const { projectId } = request.postDataJSON();
      this.registrations.push(projectId);
      if (!this.projects.has(projectId))
        this.projects.set(projectId, openProjectDocument(projectId));
      return json({
        projectId,
        format: "mindgrab-loro-v1",
        schemaVersion: 1,
        name: null,
      });
    }
    if (path === "listProjects.php")
      return json({
        projects: [...this.projects]
          .filter(([, doc]) => doc.ready)
          .map(([projectId]) => ({
            projectId,
            format: "mindgrab-loro-v1",
            schemaVersion: 1,
            name: null,
            revision: this.revision(projectId),
          })),
        nextCursor: null,
      });
    if (path === "deleteProject.php") {
      const { projectId } = request.postDataJSON();
      this.deletions.push(projectId);
      this.projects.get(projectId)?.destroy();
      this.projects.delete(projectId);
      this.advance(projectId);
      return json({ deleted: true });
    }
    const id =
      path === "mergeProject.php"
        ? url.searchParams.get("projectId")
        : request.postDataJSON()?.projectId;
    const doc = id ? this.projects.get(id) : undefined;
    if (!id || !doc) return error(404, "project_not_found");
    const answer = (encoding: string, data = "") => ({
      projectId: id,
      revision: this.revision(id),
      encoding,
      data,
      ...(doc.ready && { head: doc.head() }),
      durable: true,
    });
    if (path === "getProjectSnapshot.php") {
      const held = request.postDataJSON();
      return json(
        held.revision === this.revision(id)
          ? answer("loro-update")
          : answer(
              "loro-snapshot",
              Buffer.from(doc.snapshot()).toString("base64"),
            ),
      );
    }
    if (path === "mergeProject.php") {
      const before = doc.version();
      doc.merge(new Uint8Array(request.postDataBuffer() as Buffer));
      if (doc.version() !== before) this.advance(id);
      return json(answer("loro-update"));
    }
    return error(404, "not_found");
  }
  destroy() {
    for (const doc of this.projects.values()) doc.destroy();
  }
}
async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(20);
  }
}

test("signed in, deleting a map deletes its cloud copy, and no sync brings it back", async () => {
  const cloud = new Cloud();
  const signedIn = await browser.newContext({ reducedMotion: "reduce" });
  try {
    signedIn.on("page", (opened) =>
      opened.on("pageerror", (error) => errors.push(error)),
    );
    await signedIn.route("**/api/**", (route) => cloud.route(route));
    const tab = await signedIn.newPage();
    const id = () => tab.evaluate(() => window.accountHarness.id());
    const cloudSaved = () => tab.getByText(/^Saved to cloud/).waitFor();
    const name = tab.getByRole("textbox", { name: "Project name" });
    await tab.goto(harnessUrl("accounts-harness.html"));
    await ready(tab);
    await tab.getByRole("button", { name: "Sign in", exact: true }).click();
    await tab.getByText("Ada", { exact: true }).waitFor();
    await ready(tab);
    await name.fill("Recipes");
    await name.press("Enter");
    await cloudSaved();
    const recipes = await id();
    await projectMenu("New map", tab);
    await tab.waitForFunction(
      (id) => window.accountHarness.id() !== id,
      recipes,
    );
    await ready(tab);
    await name.fill("Home");
    await name.press("Enter");
    const home = await id();
    await until(() => !!cloud.projects.get(home)?.ready, "Home in the cloud");
    const registered = cloud.registrations.filter((id) => id === home).length;

    await projectMenu("Delete map…", tab);
    await deleteDialog(tab)
      .getByText(
        "“Home” will be deleted from this browser and from Mindgrab Cloud. If you shared it, its link stops working.",
      )
      .waitFor();
    await deleteDialog(tab)
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await tab.waitForFunction(
      (id) => window.accountHarness.id() === id,
      recipes,
    );
    await until(() => cloud.deletions.includes(home), "Home deleted");
    expect(cloud.projects.has(home)).toBe(false);
    // A pass on focus, and a reload, read the cloud again; neither registers
    // the map again nor brings it back.
    await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
    await tab.reload();
    await ready(tab);
    await cloudSaved();
    expect(await listedMaps(tab)).toEqual(["Recipes"]);
    expect(cloud.registrations.filter((id) => id === home)).toHaveLength(
      registered,
    );
    expect(cloud.projects.has(home)).toBe(false);
  } finally {
    await signedIn.close();
    cloud.destroy();
  }
});
