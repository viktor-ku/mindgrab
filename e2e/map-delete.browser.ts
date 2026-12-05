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

const deleteDialog = (on = page) =>
  on.getByRole("dialog", { name: "Delete map?" });

async function projectMenu(item: string, on = page) {
  await on.getByRole("button", { name: "Project menu" }).click();
  await on.getByRole("menuitem", { name: item }).first().click();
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
