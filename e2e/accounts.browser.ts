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
import type { User } from "../webapp/src/auth-session";
import {
  createProjectDocument,
  renameProject,
  openProjectDocument,
} from "../webapp/src/project-document";
import { PROJECT_FILE_VERSION } from "../webapp/src/project-import-export";
import type { AccountHarness } from "./accounts-harness";
import { preferenceKey, preferenceRow } from "../webapp/src/preferences";
import type {
  PreferenceRow,
  PreferenceTarget,
} from "../webapp/src/preferences";

setDefaultTimeout(30_000);
const harnessPath = `/@fs/${import.meta.dir}/accounts-harness.html`;
const A: User = {
  id: 1,
  name: "Account A",
  email: "a@test.example",
  external_id: "user_a",
};
const B: User = {
  id: 2,
  name: "Account B",
  email: "b@test.example",
  external_id: "user_b",
};
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
class Backend {
  user?: User;
  nextUser = A;
  meGate?: ReturnType<typeof deferred>;
  // Fails this many "recent projects" requests with a transient 503.
  recentFailures = 0;
  // Fails this many share link reads the same way.
  shareLinkFailures = 0;
  meStarted = false;
  // Holds registrations, which keeps a migration at its pending marker.
  registerGate?: ReturnType<typeof deferred>;
  lostRegistration = false;
  leaveCookieOnLogout = false;
  projects = new Map<
    string,
    {
      ownerId: number;
      doc: ProjectDocument;
      updatedAt?: string;
      createdAt?: string;
    }
  >();
  // Commit times are strictly increasing, like the server's updated_at.
  clock = Date.parse("2026-01-01T00:00:00Z");
  // Counts each id's saves and deletions. Kept apart from the project, which
  // a deletion removes, so a revision never names two contents.
  revisions = new Map<string, number>();
  advance(id: string) {
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
  }
  revision(id: string) {
    return String(this.revisions.get(id) ?? 0);
  }
  registrations: string[] = [];
  // The account that deleted each deleted map, whose id stays its own.
  deleted = new Map<string, number>();
  // Each map's cloud copy deleted, with the account's preferences then.
  deletions: { projectId: string; preferences: PreferenceRow[] }[] = [];
  // Deletes a map's cloud copy, as the account's other device does.
  deleteElsewhere(projectId: string) {
    const record = this.projects.get(projectId);
    if (!record) throw new Error("No such map in the cloud.");
    this.projects.delete(projectId);
    this.deleted.set(projectId, record.ownerId);
    this.advance(projectId);
    record.doc.destroy();
  }
  // Each account's preferences, by scope, map and name.
  preferences = new Map<number, Map<string, PreferenceRow>>();
  preferencesOf(ownerId: number) {
    const rows = this.preferences.get(ownerId) ?? new Map();
    this.preferences.set(ownerId, rows);
    return rows;
  }
  // Puts a map in the cloud as the account's other device makes it, or
  // brings it back, under this id.
  makeElsewhere(projectId: string, name: string, createdAt?: string) {
    const doc = createProjectDocument(projectId, name, { text: name });
    this.projects.get(projectId)?.doc.destroy();
    this.projects.set(projectId, {
      ownerId: A.id,
      doc,
      updatedAt: new Date(this.clock++).toISOString(),
      createdAt,
    });
    this.deleted.delete(projectId);
    this.advance(projectId);
  }
  // Renames a map's cloud copy, as the account's other device does.
  renameElsewhere(projectId: string, name: string) {
    const record = this.projects.get(projectId);
    if (!record) throw new Error("No such map in the cloud.");
    renameProject(record.doc, name);
    record.updatedAt = new Date(this.clock++).toISOString();
    this.advance(projectId);
  }
  // Holds reads of these maps until released.
  heldReads = new Map<string, ReturnType<typeof deferred>>();
  // Called as a map's cloud copy is read.
  onRead?: (id: string) => void;
  // The account's preferences as each map registered.
  registeredWith = new Map<string, PreferenceRow[]>();
  // The cloud cannot be reached, as from a device offline.
  unreachable = false;
  async route(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.method()).toBe("POST");
    expect(url.pathname).toEndWith(".php");
    if (this.unreachable) return route.abort("internetdisconnected");
    const owner = this.user;
    const error = (status: number, code: string) =>
      route.fulfill({ status, json: { error: { code, message: code } } });
    if (url.pathname === "/api/startLogin.php") {
      this.user = this.nextUser;
      return route.fulfill({
        status: 303,
        headers: { Location: harnessPath },
      });
    }
    if (url.pathname === "/api/logout.php") {
      if (!this.leaveCookieOnLogout) this.user = undefined;
      return route.fulfill({
        status: 303,
        headers: { Location: harnessPath },
      });
    }
    if (url.pathname === "/api/getMe.php") {
      this.meStarted = true;
      await this.meGate?.promise;
      return owner
        ? route.fulfill({ json: owner })
        : error(401, "unauthenticated");
    }
    const expected = request.headers()["x-mindgrab-account"];
    if (!owner) return error(401, "unauthenticated");
    if (expected !== String(owner.id)) return error(409, "account_changed");
    if (url.pathname === "/api/listPreferences.php")
      return route.fulfill({
        json: { preferences: [...this.preferencesOf(owner.id).values()] },
      });
    if (url.pathname === "/api/setPreferences.php") {
      const { set = [], clear = [] } = request.postDataJSON() as {
        set?: PreferenceRow[];
        clear?: PreferenceTarget[];
      };
      const rows = this.preferencesOf(owner.id);
      for (const target of clear) rows.delete(preferenceKey(target));
      for (const row of set) rows.set(preferenceKey(row), row);
      return route.fulfill({ json: { saved: true } });
    }
    if (url.pathname === "/api/createProject.php") {
      const { projectId, fresh, createdAt } = request.postDataJSON();
      let record = this.projects.get(projectId);
      if (record && record.ownerId !== owner.id)
        return error(409, "project_id_conflict");
      if (!record && (this.deleted.get(projectId) ?? owner.id) !== owner.id)
        return error(409, "project_id_conflict");
      // Like the server: a new map never takes a deleted map's id.
      if (!record && fresh && this.deleted.has(projectId))
        return error(409, "project_id_conflict");
      if (!record) {
        record = {
          ownerId: owner.id,
          doc: openProjectDocument(projectId),
          createdAt: new Date(
            Math.min(createdAt ?? Date.now(), Date.now()),
          ).toISOString(),
        };
        this.projects.set(projectId, record);
        this.deleted.delete(projectId);
      }
      this.registrations.push(projectId);
      this.registeredWith.set(projectId, [
        ...this.preferencesOf(owner.id).values(),
      ]);
      await this.registerGate?.promise;
      if (this.lostRegistration) {
        this.lostRegistration = false;
        return route.abort("failed");
      }
      return route.fulfill({
        json: {
          projectId,
          format: "mindgrab-loro-v1",
          schemaVersion: 1,
          name: null,
        },
      });
    }
    if (url.pathname === "/api/listProjects.php") {
      const { recent = false, limit = 100 } = request.postDataJSON();
      if (recent && this.recentFailures > 0) {
        this.recentFailures--;
        return error(503, "unavailable");
      }
      // Like the server: by UUID, or a single page with the latest change first.
      const projects = [...this.projects]
        .filter(([, entry]) => entry.ownerId === owner.id && entry.doc.ready)
        .sort(
          ([a, x], [b, y]) =>
            (recent && (y.updatedAt ?? "").localeCompare(x.updatedAt ?? "")) ||
            a.localeCompare(b),
        )
        .slice(0, limit)
        .map(([projectId, entry]) => ({
          projectId,
          format: "mindgrab-loro-v1",
          schemaVersion: 1,
          name: null,
          revision: this.revision(projectId),
          ...(entry.updatedAt && { updatedAt: entry.updatedAt }),
          ...(entry.createdAt && { createdAt: entry.createdAt }),
        }));
      return route.fulfill({ json: { projects, nextCursor: null } });
    }
    if (url.pathname === "/api/deleteProject.php") {
      const { projectId } = request.postDataJSON();
      if (this.projects.get(projectId)?.ownerId === owner.id) {
        this.projects.delete(projectId);
        this.deleted.set(projectId, owner.id);
        this.advance(projectId);
        this.deletions.push({
          projectId,
          preferences: [...this.preferencesOf(owner.id).values()],
        });
      }
      return route.fulfill({ json: { deleted: true } });
    }
    if (url.pathname === "/api/getShareLink.php") {
      if (this.shareLinkFailures > 0) {
        this.shareLinkFailures--;
        return error(503, "unavailable");
      }
      const { projectId } = request.postDataJSON();
      return route.fulfill({ json: { projectId, token: null } });
    }
    const operation = url.pathname;
    const { projectId: id } =
      operation === "/api/mergeProject.php"
        ? Object.fromEntries(url.searchParams)
        : request.postDataJSON();
    const record = this.projects.get(id);
    if (!record || record.ownerId !== owner.id)
      return error(
        404,
        this.deleted.get(id) === owner.id
          ? "project_deleted"
          : "project_not_found",
      );
    // Like the server, but simpler: a read finds the map unchanged or sends
    // all of it, never only the difference, and a save gets a receipt.
    const revision = () => this.revision(id);
    const head = () => record.doc.head();
    const answer = (encoding: string, data = "", head?: string) => ({
      projectId: id,
      revision: revision(),
      encoding,
      data,
      ...(head === undefined ? {} : { head }),
      durable: true,
    });
    if (operation === "/api/getProjectSnapshot.php") {
      this.onRead?.(id);
      await this.heldReads.get(id)?.promise;
      const held = request.postDataJSON();
      return route.fulfill({
        json:
          held.revision === revision()
            ? answer("loro-update")
            : answer("loro-snapshot", base64(record.doc.snapshot()), head()),
      });
    }
    if (operation === "/api/mergeProject.php") {
      const bytes = new Uint8Array(request.postDataBuffer() as Buffer);
      // Like the server: a different map is not saved into this one.
      if (record.doc.ready && record.doc.native().unrelated(bytes))
        return error(409, "unrelated_history");
      const before = record.doc.version();
      record.doc.merge(bytes);
      if (record.doc.version() !== before) {
        record.updatedAt = new Date(this.clock++).toISOString();
        this.advance(id);
      }
      return route.fulfill({ json: answer("loro-update", "", head()) });
    }
    return error(404, "not_found");
  }
}
let server: ViteDevServer;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let backend: Backend;
let errors: Error[];
let appUrl: string;
beforeAll(async () => {
  const root = fileURLToPath(new URL("../webapp", import.meta.url));
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    cacheDir: "node_modules/.vite-account-tests",
    define: { "import.meta.env.VITE_BACKEND_URL": JSON.stringify("") },
    logLevel: "error",
    server: {
      port: 5197,
      strictPort: false,
      fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
    },
    optimizeDeps: { entries: [`${import.meta.dir}/accounts-harness.html`] },
  });
  await server.listen();
  appUrl = new URL(harnessPath, server.resolvedUrls?.local[0]).href;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
});
// A fresh browser context has no local projects, account hints or cookies.
async function openFreshBrowser() {
  context = await browser.newContext();
  // Shorter than a test's own timeout, which would take the browser with it.
  context.setDefaultTimeout(15_000);
  context.on("page", (page) =>
    page.on("pageerror", (error) => errors.push(error)),
  );
  await context.route("**/api/**", (route) => backend.route(route));
  page = await context.newPage();
  await page.goto(appUrl);
  await ready(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
}
beforeEach(async () => {
  backend = new Backend();
  errors = [];
  await openFreshBrowser();
});
afterEach(async () => {
  backend.meGate?.resolve();
  backend.registerGate?.resolve();
  for (const read of backend.heldReads.values()) read.resolve();
  await context.close();
  for (const record of backend.projects.values()) record.doc.destroy();
  expect(errors).toEqual([]);
});
type AccountAction = {
  [K in keyof AccountHarness]: AccountHarness[K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never;
}[keyof AccountHarness];

function call<K extends AccountAction>(
  name: K,
  ...args: Parameters<AccountHarness[K]>
): Promise<Awaited<ReturnType<AccountHarness[K]>>> {
  return page.evaluate(
    ([name, args]) =>
      (window.accountHarness[name] as (...args: unknown[]) => unknown)(...args),
    [name, args] as const,
  ) as never;
}
async function ready(target = page) {
  await target.waitForSelector('[data-storage-ready="true"]');
  await target.waitForSelector("[data-node-id]");
}
async function login(user = A) {
  backend.nextUser = user;
  await page.getByRole("button", { name: /Sign in/ }).click();
  await page.getByText(user.name, { exact: true }).waitFor();
  await ready();
}
async function signOut(target = page) {
  await target
    .locator('[aria-label="Account"] button[aria-haspopup="menu"]')
    .click();
  await target.getByRole("menuitem", { name: "Sign out", exact: true }).click();
}
async function projectMenu(item: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  // Menu item names include their shortcut hints, such as "Save now ⌘S".
  await page.getByRole("menuitem", { name: item }).first().click();
}
async function rename(name: string) {
  await page.getByRole("textbox", { name: "Project name" }).fill(name);
  await page.getByRole("textbox", { name: "Project name" }).press("Enter");
  await projectMenu("Save now");
  await page
    .locator(".notice")
    .getByText("Saved locally", { exact: true })
    .waitFor();
}
async function edit(text: string) {
  await page.locator("[data-node-id]").first().dblclick();
  await page.getByRole("textbox", { name: "Node text" }).fill(text);
  await page.getByRole("textbox", { name: "Node text" }).press("Escape");
}
async function refreshAccount() {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}
async function cloudSaved(target = page) {
  await target.getByText(/^Saved to cloud/).waitFor();
}
// Adds a child to the first idea from the keyboard, as a user types on.
async function addChild(text: string, target = page) {
  await target.locator("[data-node-id]").first().click();
  await target.keyboard.press("Tab");
  await target.getByRole("textbox", { name: "Node text" }).waitFor();
  await target.keyboard.type(text);
  await target.keyboard.press("Enter");
  await target.getByText(text, { exact: true }).waitFor();
}
// The migration never asks or tells: no banner, no alert, no notice.
async function expectSilence(target = page) {
  const messages = await target.evaluate(() =>
    window.accountHarness.messages(),
  );
  expect(messages.filter((text) => !text.startsWith("Saved locally"))).toEqual(
    [],
  );
}
const claimPhase = (id: string, target = page) =>
  target.evaluate(
    async (id) =>
      (await window.accountHarness.catalog("anonymous", true)).find(
        (entry) => entry.id === id,
      )?.claim?.phase,
    id,
  );
// Playwright's waitForFunction takes an async predicate's promise for a truthy
// answer and returns at once, so anything read from IndexedDB polls here.
async function eventually(check: () => Promise<boolean>, what: string) {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(20);
  }
}
async function claimed(id: string, target = page) {
  await eventually(
    async () => (await claimPhase(id, target)) === "complete",
    `claim of ${id} to complete`,
  );
}
async function accountCatalogSize(size: number) {
  await eventually(
    async () => (await call("catalog", "account-1")).length === size,
    `account catalog of ${size}`,
  );
}
async function untilRegistrationRequested(count = 1, id?: string) {
  const deadline = Date.now() + 10_000;
  const requested = () =>
    backend.registrations.filter((entry) => id === undefined || entry === id)
      .length;
  while (requested() < count) {
    if (Date.now() > deadline) throw new Error("No registration request");
    await Bun.sleep(10);
  }
}

test("lost registration and repeated/concurrent claims reuse one target and retain Loro history", async () => {
  await rename("Interrupted anonymous claim");
  const id = await call("id");
  backend.registerGate = deferred();
  backend.lostRegistration = true;
  await login();
  // The map stays on screen and the copy begins behind it, without a word.
  expect(await call("id")).toBe(id);
  await eventually(
    async () => (await claimPhase(id)) === "pending",
    "claim to begin",
  );
  await untilRegistrationRequested();
  expect(
    (await call("catalog", "anonymous", true)).find((entry) => entry.id === id)
      ?.claim,
  ).toEqual({ ownerId: A.id, targetId: id, phase: "pending" });
  expect(
    (await call("catalog", "account-1")).some((entry) => entry.id === id),
  ).toBe(false);
  await expectSilence();
  await edit("Edited while the claim waits");
  expect(await call("id")).toBe(id);
  // The lost response fails this registration; the query retries after a
  // second, and the retry is held so the failed state can be observed.
  const first = backend.registerGate;
  backend.registerGate = deferred();
  first.resolve();
  await untilRegistrationRequested(2, id);
  // After the failure: same map, still pending, still silent, still editable.
  expect(await call("id")).toBe(id);
  expect(await claimPhase(id)).toBe("pending");
  await expectSilence();
  await addChild("Edited after the failure");
  expect(await call("id")).toBe(id);
  // A second tab opens the pending map too and waits for the claim lock the
  // first tab holds, so both contend for one target.
  const concurrent = await context.newPage();
  await concurrent.goto(appUrl);
  await ready(concurrent);
  expect(await concurrent.evaluate(() => window.accountHarness.id())).toBe(id);
  expect(await claimPhase(id, concurrent)).toBe("pending");
  await expectSilence(concurrent);
  expect(
    (await call("catalog", "account-1")).some((entry) => entry.id === id),
  ).toBe(false);
  backend.registerGate.resolve();
  backend.registerGate = undefined;
  await cloudSaved();
  await cloudSaved(concurrent);
  await claimed(id);
  // A reload lands on the finished account copy, with every edit.
  await page.reload();
  await ready();
  await page
    .getByText("Edited while the claim waits", { exact: true })
    .waitFor();
  await page.getByText("Edited after the failure", { exact: true }).waitFor();
  await page.waitForFunction((id) => window.accountHarness.id() === id, id);
  await cloudSaved();
  await cloudSaved(concurrent);
  await expectSilence();
  await expectSilence(concurrent);
  expect(
    (await call("catalog", "account-1")).filter((entry) => entry.id === id),
  ).toHaveLength(1);
  expect(await claimPhase(id)).toBe("complete");
  expect(backend.registrations.filter((entry) => entry === id).length).toBe(2);
  const pending = await call("historyClaim", A.id);
  expect(pending.equal).toBe(true);
  expect(pending.after).toEqual(pending.before);
});

test("editing the placeholder while storage fails keeps the edit through Retry local saving", async () => {
  const stored = await call("id");
  await call("failOpen", true);
  await page.reload();
  await page.waitForSelector('[data-storage-ready="false"]');
  await page.waitForSelector("[data-node-id]");
  const retry = page.getByRole("button", { name: "Retry local saving" });
  await retry.waitFor();
  const draft = await call("id");
  expect(draft).not.toBe(stored);
  await edit("Typed while storage failed");
  const name = page.getByRole("textbox", { name: "Project name" });
  await name.fill("Named while storage failed");
  await name.press("Enter");
  await call("failOpen", false);
  await retry.click();
  await ready();
  await retry.waitFor({ state: "detached" });
  expect(await call("id")).toBe(draft);
  await page.getByText("Typed while storage failed", { exact: true }).waitFor();
  expect(await name.inputValue()).toBe("Named while storage failed");
  expect(
    (await call("catalog", "anonymous")).filter((entry) => entry.id === draft),
  ).toHaveLength(1);
  await page.reload();
  await ready();
  expect(await call("id")).toBe(draft);
  await page.getByText("Typed while storage failed", { exact: true }).waitFor();
  expect(await name.inputValue()).toBe("Named while storage failed");
});

// Two cloud maps under account A, "Podcast plan" changed last; the browser
// forgets everything local and signs out before each case.
async function cloudAccountWithTwoMaps() {
  const renameInCloud = async (name: string) => {
    await rename(name);
    const id = await call("id");
    const record = () => backend.projects.get(id)?.doc;
    const deadline = Date.now() + 10_000;
    while (!record()?.ready || record()?.view().name !== name) {
      if (Date.now() > deadline)
        throw new Error(`"${name}" (${id}) never reached the cloud`);
      await Bun.sleep(10);
    }
    return id;
  };
  // An account without maps gets exactly one first map.
  await login();
  const older = await renameInCloud("Older plan");
  expect(accountMaps()).toHaveLength(1);
  await projectMenu("New map");
  await page.waitForFunction((id) => window.accountHarness.id() !== id, older);
  const latest = await renameInCloud("Podcast plan");
  expect(accountMaps()).toHaveLength(2);
  return latest;
}
const accountMaps = () =>
  [...backend.projects.values()].filter((entry) => entry.ownerId === A.id);
async function freshBrowser() {
  await context.close();
  backend.user = undefined;
  await openFreshBrowser();
}

test("signing in from a fresh browser opens the latest cloud map instead of adding an empty one", async () => {
  const latest = await cloudAccountWithTwoMaps();
  const registrations = backend.registrations.length;
  // A transient catalog failure is retried rather than seeding a map.
  for (const failures of [0, 1]) {
    await freshBrowser();
    backend.recentFailures = failures;
    const seed = await call("id");
    await login();
    // The most recently changed map opens, not an empty new one.
    await page.waitForFunction(
      (id) => window.accountHarness.id() === id,
      latest,
    );
    expect(backend.recentFailures).toBe(0);
    expect(await page.getByLabel("Project name").inputValue()).toBe(
      "Podcast plan",
    );
    await cloudSaved();
    // Background discovery brings the older map to this browser as well.
    await accountCatalogSize(2);
    expect(accountMaps()).toHaveLength(2);
    expect(backend.registrations).toHaveLength(registrations);
    expect(
      (await call("catalog", "account-1")).some((entry) => entry.id === seed),
    ).toBe(false);
    await expectSilence();
  }
});

test("signing in from a fresh browser with a draft keeps the draft and adds the cloud maps behind it", async () => {
  await cloudAccountWithTwoMaps();
  const registrations = backend.registrations.length;
  await freshBrowser();
  await edit("First browser draft");
  const draft = await call("id");
  backend.registerGate = deferred();
  await login();
  // The draft stays on screen, and the swap to its copy resets nothing.
  expect(await call("id")).toBe(draft);
  await page.getByText("First browser draft", { exact: true }).waitFor();
  await page.locator("[data-node-id]").first().click();
  expect(await page.locator("[data-selected=true]").count()).toBe(1);
  await untilRegistrationRequested();
  backend.registerGate.resolve();
  backend.registerGate = undefined;
  await cloudSaved();
  await claimed(draft);
  expect(await call("id")).toBe(draft);
  await page.getByText("First browser draft", { exact: true }).waitFor();
  expect(await page.locator("[data-selected=true]").count()).toBe(1);
  expect(backend.registrations).toHaveLength(registrations + 1);
  expect(backend.projects.get(draft)?.ownerId).toBe(A.id);
  await accountCatalogSize(3);
  expect(accountMaps()).toHaveLength(3);
  await expectSilence();
});

test("a UUID owned elsewhere is copied to a new UUID without merging unrelated content", async () => {
  await edit("Mine before sign-in");
  await rename("My anonymous work");
  const id = await call("id");
  backend.projects.set(id, { ownerId: B.id, doc: openProjectDocument(id) });
  await login();
  await page.waitForFunction((id) => window.accountHarness.id() !== id, id);
  const replacement = await call("id");
  await page.getByText("Mine before sign-in", { exact: true }).waitFor();
  await cloudSaved();
  expect(replacement).not.toBe(id);
  expect(backend.projects.get(id)?.ownerId).toBe(B.id);
  expect(backend.projects.get(replacement)?.ownerId).toBe(A.id);
  expect(
    (await call("catalog", "account-1")).some((entry) => entry.id === id),
  ).toBe(false);
  const marker = (await call("catalog", "anonymous", true)).find(
    (entry) => entry.id === id,
  )?.claim;
  expect(marker?.targetId).toBe(replacement);
  expect(marker?.phase).toBe("complete");
  await expectSilence();
});

test("a map copied to a new UUID keeps the links to it from the other copies", async () => {
  await rename("Recipes");
  const recipes = await call("id");
  await projectMenu("New map");
  await eventually(async () => (await call("id")) !== recipes, "a new map");
  await rename("Home");
  const home = await call("id");
  const idea = page.locator("[data-node-id]").first();
  await idea.click();
  await page.keyboard.press("Alt+l");
  const picker = page.getByRole("dialog", { name: "Choose a map" });
  await picker
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Recipes");
  await picker.getByRole("option", { name: /^Recipes/ }).click();
  await page.locator('[data-map-link="ready"]').waitFor();
  // Recipes' UUID is another account's, so its copy takes a new one.
  backend.projects.set(recipes, {
    ownerId: B.id,
    doc: openProjectDocument(recipes),
  });
  await login();
  await claimed(home);
  await claimed(recipes);
  const replacement = (await call("catalog", "anonymous", true)).find(
    (entry) => entry.id === recipes,
  )?.claim?.targetId;
  expect(replacement).toBeDefined();
  expect(replacement).not.toBe(recipes);
  // Home's copy links to Recipes' copy, and says so.
  expect(await call("id")).toBe(home);
  await page.locator('[data-map-link="ready"]').waitFor();
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe(
    "Recipes",
  );
  await cloudSaved();
  await eventually(
    async () =>
      backend.projects
        .get(home)
        ?.doc.view()
        .nodes.some((node) => node.map === replacement) ?? false,
    "the new link to reach the cloud",
  );
  await expectSilence();
});

// A backup of the map `id`, whose one idea links to the map `link`.
const backup = (id: string, name = "Imported", link?: string) =>
  JSON.stringify({
    format: "mindgrab-project",
    version: PROJECT_FILE_VERSION,
    project: {
      id,
      name,
      nodes: [
        {
          id: "root",
          text: "Root",
          color: "slate",
          children: [],
          ...(link && { map: link }),
        },
      ],
    },
  });
// Imports a backup, which opens, and gives its map's id.
async function upload(json: string, signedIn = true) {
  await page.evaluate(() =>
    Object.defineProperty(window, "showOpenFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const previous = await call("id");
  const chooser = page.waitForEvent("filechooser");
  await projectMenu("Import backup");
  await (await chooser).setFiles({
    name: "map.mindgrab.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await eventually(async () => (await call("id")) !== previous, "import");
  if (signedIn) await cloudSaved();
  return call("id");
}
// Another account's map with this id.
function takenElsewhere(id: string) {
  backend.projects.set(id, { ownerId: B.id, doc: openProjectDocument(id) });
}
const cloudLink = (id: string) =>
  backend.projects.get(id)?.doc.view().nodes[0]?.map;

test("an imported backup keeps its map's id in the account, unless another account owns it", async () => {
  await login();
  const free = crypto.randomUUID();
  expect(await upload(backup(free))).toBe(free);
  expect(backend.projects.get(free)?.ownerId).toBe(A.id);
  // Another account's id gives way before the copy is stored, so the copy
  // saves to the cloud under its own.
  const taken = crypto.randomUUID();
  takenElsewhere(taken);
  const copy = await upload(backup(taken));
  expect(copy).not.toBe(taken);
  expect(backend.projects.get(taken)?.ownerId).toBe(B.id);
  expect(backend.projects.get(copy)?.ownerId).toBe(A.id);
  // A map the account has already: a copy, under a new id.
  const again = await upload(backup(free));
  expect(again).not.toBe(free);
  expect(backend.projects.get(again)?.ownerId).toBe(A.id);
  // Nothing but the imports themselves to report.
  const messages = await page.evaluate(() => window.accountHarness.messages());
  expect(
    messages.filter(
      (text) =>
        !text.startsWith("Saved locally") && !text.startsWith("Imported"),
    ),
  ).toEqual([]);
});

test("linked backups whose ids are taken elsewhere stay linked, whichever is imported first", async () => {
  await login();
  const linked = async () => {
    await page.locator('[data-map-link="ready"]').waitFor();
    expect(await page.locator(".map-idea-subtitle").textContent()).toBe("Beta");
  };
  // Alpha first: its link leads nowhere until Beta arrives under a new id.
  let beta = crypto.randomUUID();
  takenElsewhere(beta);
  let alpha = await upload(backup(crypto.randomUUID(), "Alpha", beta));
  await page.locator('[data-map-link="missing"]').waitFor();
  let moved = await upload(backup(beta, "Beta"));
  expect(moved).not.toBe(beta);
  await openAccountMap(alpha);
  await linked();
  await eventually(
    async () => cloudLink(alpha) === moved,
    "Alpha's new link to reach the cloud",
  );
  // Beta imported again is a copy: links keep leading to the first.
  const again = await upload(backup(beta, "Beta"));
  expect(again).not.toBe(moved);
  const copy = await upload(backup(alpha, "Alpha", beta));
  expect(copy).not.toBe(alpha);
  await linked();
  expect(cloudLink(copy)).toBe(moved);
  expect(cloudLink(alpha)).toBe(moved);

  // Beta first: Alpha's link follows it as Alpha comes in.
  beta = crypto.randomUUID();
  takenElsewhere(beta);
  moved = await upload(backup(beta, "Beta"));
  expect(moved).not.toBe(beta);
  alpha = await upload(backup(crypto.randomUUID(), "Alpha", beta));
  await linked();
  expect(cloudLink(alpha)).toBe(moved);
});

test("a claimed copy turned away from its id leaves nothing behind, so linked backups imported later still link", async () => {
  const beta = crypto.randomUUID();
  takenElsewhere(beta);
  // Signed out, Beta's backup keeps its id; the claim at sign-in can't.
  expect(await upload(backup(beta, "Beta"), false)).toBe(beta);
  await login();
  await claimed(beta);
  const alpha = await upload(backup(crypto.randomUUID(), "Alpha", beta));
  const moved = await upload(backup(beta, "Beta"));
  expect(moved).not.toBe(beta);
  await openAccountMap(alpha);
  await page.locator('[data-map-link="ready"]').waitFor();
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe("Beta");
  await eventually(
    async () => cloudLink(alpha) === moved,
    "Alpha's link to follow the imported Beta",
  );
});

test("linked backups imported again after their copies were deleted link to the new copies", async () => {
  await login();
  const beta = crypto.randomUUID();
  const alphaId = crypto.randomUUID();
  takenElsewhere(beta);
  const deleteShown = async () => {
    const shown = await call("id");
    await projectMenu("Delete map…");
    const dialog = page.getByRole("dialog", { name: "Delete map?" });
    await dialog
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await dialog.waitFor({ state: "hidden" });
    await eventually(async () => (await call("id")) !== shown, "another map");
    await ready();
  };
  const first = await upload(backup(beta, "Beta"));
  const alpha = await upload(backup(alphaId, "Alpha", beta));
  expect(cloudLink(alpha)).toBe(first);
  await deleteShown();
  await openAccountMap(first);
  await deleteShown();
  // Imported again, Alpha first: its link waits for Beta, then follows it.
  const again = await upload(backup(alphaId, "Alpha", beta));
  await page.locator('[data-map-link="missing"]').waitFor();
  const second = await upload(backup(beta, "Beta"));
  expect(second).not.toBe(first);
  await openAccountMap(again);
  await page.locator('[data-map-link="ready"]').waitFor();
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe("Beta");
  await eventually(
    async () => cloudLink(again) === second,
    "Alpha's link to reach the cloud",
  );
});

// "Recipes" and "Home", whose first idea links to Recipes, both saved to the
// cloud, with Home open.
async function linkedMaps() {
  await login();
  await rename("Recipes");
  const recipes = await call("id");
  await cloudSaved();
  await projectMenu("New map");
  await eventually(async () => (await call("id")) !== recipes, "a new map");
  await rename("Home");
  const home = await call("id");
  await page.locator("[data-node-id]").first().click();
  await page.keyboard.press("Alt+l");
  const picker = page.getByRole("dialog", { name: "Choose a map" });
  await picker
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Recipes");
  await picker.getByRole("option", { name: /^Recipes/ }).click();
  await page.locator('[data-map-link="ready"]').waitFor();
  await eventually(
    async () =>
      backend.projects
        .get(home)
        ?.doc.view()
        .nodes.some((node) => node.map === recipes) ?? false,
    "the link to reach the cloud",
  );
  await cloudSaved();
  return { recipes, home };
}
const accountMapIds = async () =>
  (await call("catalog", "account-1")).map((entry) => entry.id);
async function openAccountMap(id: string) {
  await projectMenu("Open map");
  await page
    .getByRole("menuitem", { name: new RegExp(` · ${id.slice(0, 8)}$`) })
    .click();
  await eventually(async () => (await call("id")) === id, "the map to open");
  await ready();
}

test("a map deleted on another device leaves this one, and the ideas that link to it show “Map not found”", async () => {
  const { recipes, home } = await linkedMaps();
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await page.locator('[data-map-link="missing"]').waitFor();
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe(
    "Map not found",
  );
  expect(await accountMapIds()).toEqual([home]);
  expect(await call("id")).toBe(home);
  // Nothing brings it back, here or in the cloud.
  await page.reload();
  await ready();
  await refreshAccount();
  await cloudSaved();
  expect(await accountMapIds()).toEqual([home]);
  expect(backend.projects.has(recipes)).toBe(false);
  expect(backend.registrations.filter((id) => id === recipes)).toHaveLength(1);
});

test("a map deleted on another device while it is open here makes way for another, and says why", async () => {
  const { recipes, home } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await page
    .locator(".notice")
    .getByText("“Recipes” was deleted on another device", { exact: true })
    .waitFor();
  await eventually(async () => (await call("id")) === home, "Home to open");
  await page.locator('[data-map-link="missing"]').waitFor();
  expect(await accountMapIds()).toEqual([home]);
  expect(await page.getByText("Cloud saving needs attention").count()).toBe(0);
});

const keptNotice = () =>
  page
    .locator(".notice")
    .getByText(
      "“Recipes” was deleted on another device. Your changes are in a copy, “Recipes (kept from this device)”.",
      { exact: true },
    );
const shownTexts = () =>
  page
    .locator("[data-node-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent));

test("ideas added offline to a map deleted on another device are kept in a new map", async () => {
  const { recipes, home } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  backend.unreachable = true;
  await addChild("Soups");
  await addChild("Breads");
  backend.deleteElsewhere(recipes);
  backend.unreachable = false;
  await refreshAccount();
  await keptNotice().waitFor();
  // The kept map takes the deleted one's place, with both ideas.
  const kept = await call("id");
  expect([recipes, home]).not.toContain(kept);
  expect(
    await page.getByRole("textbox", { name: "Project name" }).inputValue(),
  ).toBe("Recipes (kept from this device)");
  expect(await shownTexts()).toEqual(
    expect.arrayContaining(["Soups", "Breads"]),
  );
  expect((await accountMapIds()).sort()).toEqual([home, kept].sort());
  // It is a map of its own, saved to the cloud like any other.
  await eventually(
    async () =>
      backend.projects
        .get(kept)
        ?.doc.view()
        .nodes.some((node) => node.text === "Breads") ?? false,
    "the kept map to reach the cloud",
  );
});

test("text being typed in a map deleted on another device is kept, to the last letter", async () => {
  const { recipes } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  await page.locator("[data-node-id]").first().click();
  await page.keyboard.press("Tab");
  await page.getByRole("textbox", { name: "Node text" }).waitFor();
  await page.keyboard.type("Half");
  backend.deleteElsewhere(recipes);
  // The next letters save, and find the map gone.
  await page.keyboard.type(" typed");
  await keptNotice().waitFor();
  expect(await call("id")).not.toBe(recipes);
  // The editor stays open, in the kept map.
  await page.keyboard.press("Escape");
  await eventually(
    async () => (await shownTexts()).includes("Half typed"),
    "the typed text in the kept map",
  );
});

test("an idea being written in a map deleted on another device is kept, though its letters reached the cloud", async () => {
  const { recipes } = await linkedMaps();
  await openAccountMap(recipes);
  await addChild("Soups");
  await page.keyboard.press("Escape");
  await page.locator("[data-node-id]", { hasText: "Soups" }).dblclick();
  const editor = page.getByRole("textbox", { name: "Node text" });
  await editor.waitFor();
  await page.keyboard.press("End");
  await page.keyboard.type(" and stews");
  await eventually(
    async () =>
      backend.projects
        .get(recipes)
        ?.doc.view()
        .nodes.some((node) => node.text === "Soups and stews") ?? false,
    "the letters to reach the cloud",
  );
  await cloudSaved();
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await keptNotice().waitFor();
  expect(await call("id")).not.toBe(recipes);
  expect(await editor.inputValue()).toBe("Soups and stews");
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  expect(await shownTexts()).toContain("Soups and stews!");
});

test("a map kept out of the cloud on another device stays here", async () => {
  const { recipes } = await linkedMaps();
  // That device tells the account before it deletes the cloud copy.
  backend
    .preferencesOf(A.id)
    .set(
      preferenceKey({ scope: "map", projectId: recipes, name: "saveInCloud" }),
      preferenceRow("map", recipes, "saveInCloud", false),
    );
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await eventually(
    async () =>
      (await call("catalog", "account-1")).find((entry) => entry.id === recipes)
        ?.saving?.cloud === false,
    "Recipes to stay out of the cloud",
  );
  expect((await accountMapIds()).sort()).toContain(recipes);
  await page.locator('[data-map-link="ready"]').waitFor();
  // And this device turning it off tells the account first, the same way.
  await openAccountMap(recipes);
  await call("setSaving", { local: true, cloud: true }, "account-1");
  await cloudSaved();
  await call("setSaving", { local: true, cloud: false }, "account-1");
  await eventually(
    async () => backend.deletions.some((entry) => entry.projectId === recipes),
    "the cloud copy to go",
  );
  const deletion = backend.deletions.find(
    (entry) => entry.projectId === recipes,
  );
  expect(
    deletion?.preferences.some(
      (row) =>
        row.projectId === recipes &&
        row.name === "saveInCloud" &&
        row.value === false,
    ),
  ).toBe(true);
});

test("keys typed as a map deleted on another device gives way to its copy all land in the copy", async () => {
  const { recipes } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  await page.locator("[data-node-id]").first().click();
  await page.keyboard.press("Tab");
  const editor = page.getByRole("textbox", { name: "Node text" });
  await editor.waitFor();
  await page.keyboard.type("Half");
  let typed = "Half";
  backend.deleteElsewhere(recipes);
  // Typing goes on, a key at a time, while the delete is found and the copy
  // takes the map's place.
  for (let keys = 0; (await call("id")) === recipes; keys++) {
    if (keys > 300) throw new Error("The kept copy never opened");
    await page.keyboard.type("x", { delay: 30 });
    typed += "x";
  }
  await page.keyboard.type("MORE", { delay: 30 });
  typed += "MORE";
  await keptNotice().waitFor();
  // Still writing, in the copy: nothing dropped, doubled or replaced.
  expect(await editor.inputValue()).toBe(typed);
  await page.keyboard.press("Escape");
  expect(
    (await shownTexts()).filter((text) => text?.startsWith("Half")),
  ).toEqual([typed]);
  const kept = await call("id");
  await eventually(
    async () =>
      backend.projects
        .get(kept)
        ?.doc.view()
        .nodes.some((node) => node.text === typed) ?? false,
    "the typed text to reach the cloud",
  );
});

test("a map name being typed as a map deleted on another device gives way to its copy is kept", async () => {
  const { recipes } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  backend.unreachable = true;
  await addChild("Soups");
  const name = page.getByRole("textbox", { name: "Project name" });
  await name.click();
  await name.press("End");
  await page.keyboard.type(" and soups");
  backend.deleteElsewhere(recipes);
  backend.unreachable = false;
  await refreshAccount();
  await keptNotice().waitFor();
  const kept = await call("id");
  expect(kept).not.toBe(recipes);
  expect(await name.inputValue()).toBe("Recipes and soups");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await eventually(
    async () =>
      backend.projects.get(kept)?.doc.view().name === "Recipes and soups!",
    "the name to reach the copy in the cloud",
  );
});

test("changes to a map deleted on another device while another map is open are kept in a copy, with a notice", async () => {
  const { recipes, home } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  backend.unreachable = true;
  await addChild("Soups");
  await openAccountMap(home);
  backend.deleteElsewhere(recipes);
  backend.unreachable = false;
  await refreshAccount();
  await page
    .locator(".notice")
    .getByText(
      "Changes to “Recipes”, deleted on another device, are in a copy, “Recipes (kept from this device)”.",
      { exact: true },
    )
    .waitFor();
  expect(await call("id")).toBe(home);
  const ids = await accountMapIds();
  expect(ids).toHaveLength(2);
  expect(ids).toContain(home);
  expect(ids).not.toContain(recipes);
});

test("a peek of a map deleted on another device closes within moments", async () => {
  const { recipes } = await linkedMaps();
  await page.locator('[data-map-link="ready"]').click();
  await page.keyboard.press("Alt+p");
  const peek = page.locator(".map-peek");
  await peek.waitFor();
  backend.deleteElsewhere(recipes);
  // Well before the cloud's next pass, half a minute on.
  await peek.waitFor({ state: "detached", timeout: 8000 });
  await page.locator('[data-map-link="missing"]').waitFor();
});

test("a map just made on another device is found at once by a link to it or its address", async () => {
  await login();
  await cloudSaved();
  const made = crypto.randomUUID();
  backend.makeElsewhere(made, "Made elsewhere");
  // A link to it, here before the map itself.
  await upload(backup(crypto.randomUUID(), "Alpha", made));
  await page.locator('[data-map-link="ready"]').waitFor({ timeout: 5000 });
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe(
    "Made elsewhere",
  );
  // Its address.
  const addressed = crypto.randomUUID();
  backend.makeElsewhere(addressed, "Addressed");
  await page.goto(`${appUrl}?map=${addressed}`);
  await ready();
  expect(await call("id")).toBe(addressed);
  expect(
    await page.getByRole("textbox", { name: "Project name" }).inputValue(),
  ).toBe("Addressed");
});

test("a map deleted on another device comes back once the account has it again", async () => {
  const { recipes, home } = await linkedMaps();
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await page.locator('[data-map-link="missing"]').waitFor();
  expect(await accountMapIds()).toEqual([home]);
  // Back in the cloud under its id, as when the other device turns its
  // cloud saving on again.
  backend.makeElsewhere(recipes, "Recipes");
  await page.reload();
  await ready();
  await page.locator('[data-map-link="ready"]').waitFor();
  expect(await page.locator(".map-idea-subtitle").textContent()).toBe(
    "Recipes",
  );
  expect((await accountMapIds()).sort()).toEqual([home, recipes].sort());
});

test("a backup imported signed out of a map the account has becomes a copy at sign-in, not part of the map", async () => {
  await login();
  await rename("Planets");
  const id = await call("id");
  await eventually(
    async () => backend.projects.get(id)?.doc.view().name === "Planets",
    "Planets to reach the cloud",
  );
  const before = backend.projects.get(id)?.doc.view();
  await freshBrowser();
  // This browser has not downloaded the account's map when the claim runs.
  backend.heldReads.set(id, deferred());
  expect(await upload(backup(id, "Planets"), false)).toBe(id);
  await login();
  await claimed(id);
  const copy = (await call("catalog", "anonymous", true)).find(
    (entry) => entry.id === id,
  )?.claim?.targetId;
  expect(copy).toBeDefined();
  expect(copy).not.toBe(id);
  await page
    .locator(".notice")
    .getByText(
      "“Planets” was already in your account, so the one made here is a copy.",
      { exact: true },
    )
    .waitFor();
  backend.heldReads.get(id)?.resolve();
  await eventually(
    async () => (await accountMapIds()).includes(id),
    "the account's own map to come down",
  );
  await eventually(
    async () => backend.projects.get(copy ?? "")?.ownerId === A.id,
    "the copy to reach the cloud",
  );
  expect(backend.projects.get(id)?.doc.view()).toEqual(before);
});

// Another device of the account, signed in as this one is, which can be
// taken offline on its own.
async function otherDevice() {
  const other = await browser.newContext();
  other.setDefaultTimeout(15_000);
  let offline = false;
  await other.route("**/api/**", (route) =>
    offline ? route.abort("internetdisconnected") : backend.route(route),
  );
  const device = await other.newPage();
  device.on("pageerror", (error) => errors.push(error));
  await device.goto(appUrl);
  await ready(device);
  return {
    page: device,
    context: other,
    setOffline: (value: boolean) => {
      offline = value;
    },
    id: () => device.evaluate(() => window.accountHarness.id()),
    catalog: () =>
      device.evaluate(() => window.accountHarness.catalog("account-1")),
  };
}
const roots = (id: string) => backend.projects.get(id)?.doc.view().roots.length;

test("a map deleted and imported again from its backup is a new map, which a device that missed the delete does not double", async () => {
  await login();
  await rename("Restore open");
  const id = await call("id");
  await addChild("X1");
  await eventually(
    async () =>
      backend.projects
        .get(id)
        ?.doc.view()
        .nodes.some((node) => node.text === "X1") ?? false,
    "X1 to reach the cloud",
  );
  const other = await otherDevice();
  try {
    await eventually(async () => (await other.id()) === id, "the other device");
    await other.page.getByText("X1", { exact: true }).waitFor();
    // It misses the delete and the import.
    other.setOffline(true);
    await projectMenu("Delete map…");
    const dialog = page.getByRole("dialog", { name: "Delete map?" });
    await dialog
      .getByRole("button", { name: "Delete map", exact: true })
      .click();
    await eventually(async () => backend.deleted.has(id), "the delete");
    const restored = await upload(backup(id, "Restore open"));
    expect(restored).not.toBe(id);
    // Back online, it lets the deleted map go and finds the new one, whole.
    other.setOffline(false);
    await other.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await eventually(async () => {
      const ids = (await other.catalog()).map((entry) => entry.id);
      return !ids.includes(id) && ids.includes(restored);
    }, "the other device to swap the deleted map for the new one");
    expect(backend.projects.has(id)).toBe(false);
    expect(roots(restored)).toBe(1);
    for (const [, record] of backend.projects)
      if (record.ownerId === A.id)
        expect(record.doc.view().roots).toHaveLength(1);
  } finally {
    await other.context.close();
  }
});

test("a new map name being typed when its map is deleted on another device is kept in a copy, still being typed", async () => {
  const { recipes, home } = await linkedMaps();
  await openAccountMap(recipes);
  await cloudSaved();
  const name = page.getByRole("textbox", { name: "Project name" });
  await name.click();
  await name.press("End");
  await page.keyboard.type(" and soups");
  backend.deleteElsewhere(recipes);
  await refreshAccount();
  await keptNotice().waitFor();
  const kept = await call("id");
  expect([recipes, home]).not.toContain(kept);
  expect(await name.inputValue()).toBe("Recipes and soups");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await eventually(
    async () =>
      backend.projects.get(kept)?.doc.view().name === "Recipes and soups!",
    "the name to reach the copy in the cloud",
  );
  // No key reached another map.
  await openAccountMap(home);
  expect(await shownTexts()).not.toContain("");
});

test("a backup of a map the account keeps out of the cloud on another device imports as a copy, and links still lead to the original", async () => {
  const offline = crypto.randomUUID();
  backend
    .preferencesOf(A.id)
    .set(
      preferenceKey({ scope: "map", projectId: offline, name: "saveInCloud" }),
      preferenceRow("map", offline, "saveInCloud", false),
    );
  await login();
  const home = await upload(backup(crypto.randomUUID(), "Home", offline));
  await page.locator('[data-map-link="missing"]').waitFor();
  const copy = await upload(backup(offline, "Offline Notes"));
  expect(copy).not.toBe(offline);
  await openAccountMap(home);
  await page.locator('[data-map-link="missing"]').waitFor();
  await cloudSaved();
  expect(cloudLink(home)).toBe(offline);
});

test("signing in with a backup of a map the account keeps out of the cloud on another device leaves that map out", async () => {
  const kept = crypto.randomUUID();
  // The account's other device keeps this map out of the cloud: its cloud
  // copy went, and the account's preferences say so.
  backend.deleted.set(kept, A.id);
  const key = preferenceKey({
    scope: "map",
    projectId: kept,
    name: "saveInCloud",
  });
  backend
    .preferencesOf(A.id)
    .set(key, preferenceRow("map", kept, "saveInCloud", false));
  expect(await upload(backup(kept, "Secret"), false)).toBe(kept);
  await login();
  await claimed(kept);
  const copy = (await call("catalog", "anonymous", true)).find(
    (entry) => entry.id === kept,
  )?.claim?.targetId;
  expect(copy).toBeDefined();
  expect(copy).not.toBe(kept);
  await cloudSaved();
  // The other device's map stays out of the cloud.
  expect(backend.preferencesOf(A.id).get(key)).toEqual(
    preferenceRow("map", kept, "saveInCloud", false),
  );
  expect(backend.projects.has(kept)).toBe(false);
});

test("signing in with a backup, to an account that keeps all its maps out of the cloud, leaves the other device's map alone", async () => {
  const kept = crypto.randomUUID();
  // The account keeps every map out of the cloud: the other device's map
  // under this id has no row in the cloud, nor any preference of its own.
  const all = preferenceKey({
    scope: "global",
    projectId: null,
    name: "saveInCloud",
  });
  backend
    .preferencesOf(A.id)
    .set(all, preferenceRow("global", null, "saveInCloud", false));
  expect(await upload(backup(kept, "Secret"), false)).toBe(kept);
  await login();
  await claimed(kept);
  const copy = (await call("catalog", "anonymous", true)).find(
    (entry) => entry.id === kept,
  )?.claim?.targetId;
  expect(copy).toBeDefined();
  expect(copy).not.toBe(kept);
  await cloudSaved();
  // Nothing under the other device's id: no preference turning its cloud
  // saving on, and no map in the cloud.
  expect(
    backend
      .preferencesOf(A.id)
      .get(
        preferenceKey({ scope: "map", projectId: kept, name: "saveInCloud" }),
      ),
  ).toBeUndefined();
  expect(backend.projects.has(kept)).toBe(false);
  // The copy's own switch, keeping it in the cloud, reached the account
  // before the copy did: the account's other devices leave it there.
  expect(
    backend.registeredWith
      .get(copy ?? "")
      ?.some(
        (row) =>
          row.scope === "map" &&
          row.projectId === copy &&
          row.name === "saveInCloud" &&
          row.value === true,
      ),
  ).toBe(true);
});

test("a map kept out of the cloud, once the cloud has a different map under its id, stays apart from it in a copy", async () => {
  const all = preferenceKey({
    scope: "global",
    projectId: null,
    name: "saveInCloud",
  });
  backend
    .preferencesOf(A.id)
    .set(all, preferenceRow("global", null, "saveInCloud", false));
  await login();
  // A map made in the account, which follows its saving for all maps.
  await newMap();
  await rename("Secret");
  await addChild("Mine");
  const id = await call("id");
  await eventually(
    async () =>
      (await call("catalog", "account-1")).find((entry) => entry.id === id)
        ?.saving?.cloud === false,
    "the map to stay out of the cloud",
  );
  expect(backend.projects.has(id)).toBe(false);
  // Another device saved a different map under its id, such as a backup of
  // it imported there, then the account keeps its maps in the cloud again.
  backend.makeElsewhere(id, "Secret");
  backend.preferencesOf(A.id).delete(all);
  await page.reload();
  await ready();
  await page
    .locator(".notice")
    .getByText(
      "Another device saved a different “Secret” to Mindgrab Cloud. This device's is “Secret (kept from this device)”.",
      { exact: true },
    )
    .waitFor();
  const kept = await call("id");
  expect(kept).not.toBe(id);
  await page.getByText("Mine", { exact: true }).waitFor();
  await eventually(async () => {
    // Registered first, then saved.
    const doc = backend.projects.get(kept)?.doc;
    return (
      !!doc?.ready && doc.view().nodes.some((node) => node.text === "Mine")
    );
  }, "this device's map to reach the cloud as the kept copy");
  // Neither map took the other's ideas.
  expect(roots(kept)).toBe(1);
  expect(roots(id)).toBe(1);
  expect(
    backend.projects
      .get(id)
      ?.doc.view()
      .nodes.map((node) => node.text),
  ).toEqual(["Secret"]);
  // The cloud's map comes down beside it.
  await refreshAccount();
  await eventually(
    async () => (await accountMapIds()).includes(id),
    "the cloud's map to come down",
  );
});

test("a map another device keeps in the cloud, unlike the account's other maps, is not deleted here", async () => {
  const all = preferenceKey({
    scope: "global",
    projectId: null,
    name: "saveInCloud",
  });
  backend
    .preferencesOf(A.id)
    .set(all, preferenceRow("global", null, "saveInCloud", false));
  await login();
  const plan = crypto.randomUUID();
  // The map's own switch reaches the account just after the map does: this
  // device reads the map before it learns the map stays in the cloud.
  backend.onRead = (id) => {
    if (id !== plan) return;
    backend.onRead = undefined;
    backend
      .preferencesOf(A.id)
      .set(
        preferenceKey({ scope: "map", projectId: plan, name: "saveInCloud" }),
        preferenceRow("map", plan, "saveInCloud", true),
      );
  };
  backend.makeElsewhere(plan, "Plan");
  await refreshAccount();
  await eventually(
    async () => (await accountMapIds()).includes(plan),
    "the map to come down",
  );
  // Well past this device's next look at its maps.
  await page.waitForTimeout(6000);
  expect(backend.projects.has(plan)).toBe(true);
  expect(backend.deletions.map((entry) => entry.projectId)).not.toContain(plan);
});

test("a map deleted on another device leaves this one within seconds, though it isn't open", async () => {
  const { recipes, home } = await linkedMaps();
  backend.deleteElsewhere(recipes);
  // Well before the cloud's next pass, half a minute on.
  await page.locator('[data-map-link="missing"]').waitFor({ timeout: 10_000 });
  expect(await accountMapIds()).toEqual([home]);
});

test("a map renamed on another device shows its new name here within seconds, though it isn't open", async () => {
  const { recipes } = await linkedMaps();
  // Once the pass the sign-in started is long done.
  await page.waitForTimeout(6000);
  backend.renameElsewhere(recipes, "Cookbook");
  // Well before the cloud's next pass, half a minute on.
  await page
    .locator(".map-idea-subtitle")
    .getByText("Cookbook", { exact: true })
    .waitFor({ timeout: 9000 });
});

test("a map made on another device shows when it was made, not when it came", async () => {
  await login();
  await cloudSaved();
  const made = crypto.randomUUID();
  backend.makeElsewhere(made, "Old plan", "2025-06-01T09:00:00.000Z");
  await refreshAccount();
  await eventually(
    async () =>
      (await call("catalog", "account-1")).find((entry) => entry.id === made)
        ?.createdAt === "2025-06-01T09:00:00.000Z",
    "the map to come down with its creation time",
  );
  // And a map made here tells the cloud when it was made.
  const here = await call("id");
  const createdHere = (await call("catalog", "account-1")).find(
    (entry) => entry.id === here,
  )?.createdAt;
  expect(backend.projects.get(here)?.createdAt).toBe(createdHere);
});

test("logout from another tab fences a delayed getMe response and survives a stale server cookie", async () => {
  await login();
  await rename("Hidden after logout");
  await cloudSaved();
  const id = await call("id");
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  backend.meStarted = false;
  backend.meGate = deferred();
  await refreshAccount();
  while (!backend.meStarted) await Bun.sleep(10);
  backend.leaveCookieOnLogout = true;
  await signOut(other);
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  await ready();
  backend.meGate.resolve();
  backend.meGate = undefined;
  expect(await call("id")).not.toBe(id);
  expect(await call("sockets")).toEqual([]);
  await page.reload();
  await ready();
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  expect(await page.getByText(A.name, { exact: true }).count()).toBe(0);
  expect(
    (await call("catalog", "anonymous")).some((entry) => entry.id === id),
  ).toBe(false);
});

test("signing out in another tab says so here, and an Enter typed for the map it left makes no idea", async () => {
  await login();
  await rename("Typing here");
  await cloudSaved();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  await page.locator("[data-node-id]").first().click();
  await page.keyboard.press("Tab");
  await page.getByRole("textbox", { name: "Node text" }).waitFor();
  await page.keyboard.type("Half");
  await signOut(other);
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  await page
    .locator(".notice")
    .getByText("Signed out in another tab", { exact: true })
    .waitFor();
  const before = await shownTexts();
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.waitForTimeout(300);
  expect(await shownTexts()).toEqual(before);
});

test("signing back in in another tab says so here, and keys typed as the account's map comes back make nothing", async () => {
  await login();
  await rename("Typing here");
  await cloudSaved();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  await signOut(other);
  const notice = (text: string) =>
    page.locator(".notice").getByText(text, { exact: true });
  await notice("Signed out in another tab").waitFor();
  const name = page.getByRole("textbox", { name: "Project name" });
  await eventually(
    async () => (await name.inputValue()) !== "Typing here",
    "a blank map, signed out",
  );
  // Someone at the blank map, its central idea selected.
  await page.locator("[data-node-id]").first().click();
  backend.nextUser = A;
  await other.getByRole("button", { name: /Sign in/ }).click();
  await other.getByText(A.name, { exact: true }).waitFor();
  await notice(`Signed in as ${A.name} in another tab`).waitFor();
  expect(await notice("Signed out in another tab").count()).toBe(0);
  // The keys of someone still at the blank map land as the account's map
  // takes its place, and make nothing there.
  await eventually(
    async () => (await name.inputValue()) === "Typing here",
    "the account's map to come back",
  );
  const before = await shownTexts();
  expect(
    await page.evaluate(() =>
      document.activeElement?.classList.contains("map-canvas"),
    ),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.waitForTimeout(300);
  expect(await shownTexts()).toEqual(before);
  expect(await page.getByRole("textbox", { name: "Node text" }).count()).toBe(
    0,
  );
});

test("an Enter as another tab's sign-in lands, long after a sign-out, makes nothing", async () => {
  await login();
  await rename("Typing here");
  await cloudSaved();
  const account = await shownTexts();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  await signOut(other);
  await page
    .locator(".notice")
    .getByText("Signed out in another tab", { exact: true })
    .waitFor();
  const name = page.getByRole("textbox", { name: "Project name" });
  await eventually(
    async () => (await name.inputValue()) !== "Typing here",
    "a blank map, signed out",
  );
  await page.locator("[data-node-id]").first().click();
  // Long after the sign-out, whose own guard has passed.
  await page.waitForTimeout(1600);
  backend.nextUser = A;
  await other.getByRole("button", { name: /Sign in/ }).click();
  // Enter pressed as soon as the account's map replaces the blank one.
  await page.waitForFunction(
    () =>
      (
        document.querySelector(
          '[aria-label="Project name"]',
        ) as HTMLInputElement | null
      )?.value === "Typing here",
    undefined,
    { polling: "raf", timeout: 15_000 },
  );
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(await shownTexts()).toEqual(account);
  await cloudSaved();
});

test("a picker open as another tab signs in closes, and makes no map in the account", async () => {
  await login();
  await rename("Pantry");
  await cloudSaved();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  await signOut(other);
  await page
    .locator(".notice")
    .getByText("Signed out in another tab", { exact: true })
    .waitFor();
  const name = page.getByRole("textbox", { name: "Project name" });
  await eventually(
    async () => (await name.inputValue()) !== "Pantry",
    "a blank map, signed out",
  );
  await page.locator("[data-node-id]").first().click();
  await page.keyboard.press("Alt+l");
  const picker = page.getByRole("dialog", { name: "Choose a map" });
  await picker.waitFor();
  await picker
    .getByRole("combobox", { name: "Filter maps by name" })
    .fill("Pan");
  const maps = backend.projects.size;
  backend.nextUser = A;
  await other.getByRole("button", { name: /Sign in/ }).click();
  await other.getByText(A.name, { exact: true }).waitFor();
  await picker.waitFor({ state: "hidden" });
  // The Enter meant for the picker makes nothing.
  await page.keyboard.press("Enter");
  await eventually(
    async () => (await name.inputValue()) === "Pantry",
    "the account's map",
  );
  await page.waitForTimeout(500);
  expect(backend.projects.size).toBe(maps);
  expect(await page.getByText("Made the map", { exact: false }).count()).toBe(
    0,
  );
});

test("a Share dialog open as another tab signs in closes, and keys pressed long after make nothing", async () => {
  await login();
  await rename("Pantry");
  await cloudSaved();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  await other.getByText(A.name, { exact: true }).waitFor();
  await signOut(other);
  const name = page.getByRole("textbox", { name: "Project name" });
  await eventually(
    async () => (await name.inputValue()) !== "Pantry",
    "a blank map, signed out",
  );
  await page.waitForTimeout(1600);
  await projectMenu("Share link");
  const dialog = page.getByRole("dialog", { name: /Share/ });
  await dialog.waitFor();
  backend.nextUser = A;
  await other.getByRole("button", { name: /Sign in/ }).click();
  await other.getByText(A.name, { exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  await eventually(
    async () => (await name.inputValue()) === "Pantry",
    "the account's map",
  );
  const before = await shownTexts();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(await shownTexts()).toEqual(before);
});

test("keys pressed as the account's map arrives, long after another tab's sign-in, make nothing", async () => {
  const latest = await cloudAccountWithTwoMaps();
  await freshBrowser();
  await page.locator("[data-node-id]").first().click();
  const other = await context.newPage();
  await other.goto(appUrl);
  await ready(other);
  // The account's maps take longer to read than any fixed guard would wait.
  const held = deferred();
  backend.heldReads.set(latest, held);
  backend.nextUser = A;
  await other.getByRole("button", { name: /Sign in/ }).click();
  await other.getByText(A.name, { exact: true }).waitFor();
  await page.waitForTimeout(16_000);
  held.resolve();
  await page.waitForFunction(
    (id) => window.accountHarness.id() === id,
    latest,
    { polling: "raf", timeout: 15_000 },
  );
  const arrived = await shownTexts();
  await page.keyboard.press("Enter");
  await page.keyboard.type("qq");
  await page.waitForTimeout(300);
  expect(await shownTexts()).toEqual(arrived);
}, 60_000);

test("anonymous projects with cloud saving off migrate locally without ever being uploaded", async () => {
  const id = await call("id");
  await call("setSaving", { local: true, cloud: false });
  await eventually(
    async () =>
      (await call("catalog", "anonymous")).find((entry) => entry.id === id)
        ?.saving?.cloud === false,
    "the anonymous catalog to record cloud saving off",
  );
  await login();
  await claimed(id);
  expect(await call("id")).toBe(id);
  expect(backend.projects.has(id)).toBe(false);
  expect(backend.registrations).toHaveLength(0);
  expect(
    (await call("catalog", "account-1")).find((entry) => entry.id === id)
      ?.saving?.cloud,
  ).toBe(false);
  await page
    .getByText("Saved locally · cloud saving off", { exact: true })
    .waitFor();
  await expectSilence();
});

async function newMap() {
  const previous = await call("id");
  await projectMenu("New map");
  await eventually(async () => (await call("id")) !== previous, "a new map");
}

// Holds registration so a second map is still being copied once it is opened
// from Load. Its copy then completes while the user is typing in the original.
async function typingAcrossCompletion() {
  await rename("Waiting map");
  const waiting = await call("id");
  await newMap();
  await rename("Open map");
  backend.registerGate = deferred();
  await login();
  await untilRegistrationRequested();
  await projectMenu("Open map");
  await page.getByRole("menuitem", { name: /Waiting map/ }).click();
  await eventually(async () => (await call("id")) === waiting, "Load to open");
  await page.locator("[data-node-id]").first().dblclick();
  await page.getByRole("textbox", { name: "Node text" }).waitFor();
  await page.keyboard.type("Early");
  backend.registerGate.resolve();
  backend.registerGate = undefined;
  await claimed(waiting);
  await page.keyboard.type(" LATE");
  return waiting;
}

test("text typed right before a reload reaches the account copy after it", async () => {
  const waiting = await typingAcrossCompletion();
  await eventually(
    async () =>
      (await call("texts", "anonymous", waiting)).includes("Early LATE"),
    "the keystrokes to be stored",
  );
  await page.reload();
  await ready();
  await eventually(
    async () =>
      (await call("texts", "account-1", waiting)).includes("Early LATE"),
    "late text to reach the copy after the reload",
  );
  const [entry] = (await call("catalog", "anonymous", true)).filter(
    (entry) => entry.id === waiting,
  );
  expect(entry?.claim?.stale).toBeUndefined();
});

// Which maps the open preferences section is for.
const appliesTo = (name: "This map" | "All maps") =>
  page.getByRole("group", { name: "Applies to" }).getByRole("button", { name });

async function connectionStyle(name: string) {
  await page.getByRole("radio", { name: new RegExp(`^${name}`) }).check();
}
const cloudPreferences = () => [...backend.preferencesOf(A.id).values()];

test("a map's own connection style follows it into the account, beside the account's style for all maps", async () => {
  await rename("Styled map");
  const id = await call("id");
  await projectMenu("Preferences");
  await page
    .getByRole("navigation", { name: "Preference sections" })
    .getByRole("button", { name: "Connections" })
    .click();
  await expect(
    appliesTo("This map").getAttribute("aria-pressed"),
  ).resolves.toBe("true");
  await page.getByText("This map uses your connection style").waitFor();
  await connectionStyle("Square");
  await page.getByText("This map has its own connection style.").waitFor();
  await page.keyboard.press("Escape");

  await login();
  await claimed(id);
  await cloudSaved();
  // Signed in, the copy's own style reaches the account in the cloud.
  await eventually(
    async () =>
      cloudPreferences().some(
        (row) =>
          row.scope === "map" &&
          row.projectId === id &&
          row.name === "linkStyle" &&
          row.value === "square",
      ),
    "the map's connection style to reach the cloud",
  );

  await projectMenu("Preferences");
  await page
    .getByRole("navigation", { name: "Preference sections" })
    .getByRole("button", { name: "Connections" })
    .click();
  await page.getByText("This map has its own connection style.").waitFor();
  expect(await page.getByRole("radio", { name: /^Square/ }).isChecked()).toBe(
    true,
  );
  // All maps get freeform lines; this one keeps its own until it lets go.
  await appliesTo("All maps").click();
  await connectionStyle("Freeform");
  await appliesTo("This map").click();
  expect(await page.getByRole("radio", { name: /^Square/ }).isChecked()).toBe(
    true,
  );
  await page
    .getByRole("button", { name: "Use the connection style for all maps" })
    .click();
  await page.getByText("This map uses your connection style").waitFor();
  expect(await page.getByRole("radio", { name: /^Freeform/ }).isChecked()).toBe(
    true,
  );
  await eventually(
    async () =>
      JSON.stringify(cloudPreferences()) ===
      JSON.stringify([
        {
          scope: "global",
          projectId: null,
          name: "linkStyle",
          value: "freeform",
        },
      ]),
    "only the style for all maps to stay in the cloud",
  );
  await expectSilence();
});

async function openPreferences(section: string) {
  await projectMenu("Preferences");
  await page
    .getByRole("navigation", { name: "Preference sections" })
    .getByRole("button", { name: section })
    .click();
}

test("cloud saving off for all maps applies to a map without its own, until the map keeps itself there", async () => {
  await rename("Kept where told");
  const id = await call("id");
  await login();
  await claimed(id);
  await cloudSaved();
  expect(backend.projects.has(id)).toBe(true);

  await openPreferences("Saving");
  await appliesTo("All maps").click();
  await page.getByRole("switch", { name: "Save in Mindgrab Cloud" }).click();
  // The open map follows: its cloud copy goes, and it stays in this browser.
  await page
    .getByText("Saved locally · cloud saving off", { exact: true })
    .waitFor();
  await eventually(
    async () => !backend.projects.has(id),
    "the cloud copy to be deleted",
  );
  expect(cloudPreferences()).toEqual([
    { scope: "global", projectId: null, name: "saveInCloud", value: false },
  ]);

  await appliesTo("This map").click();
  await page.getByText("This map uses your saving for all maps").waitFor();
  expect(
    await page
      .getByRole("switch", { name: "Save in Mindgrab Cloud" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  await page.getByRole("switch", { name: "Save in Mindgrab Cloud" }).click();
  await page.getByText("This map has its own saving.").waitFor();
  await cloudSaved();
  expect(backend.projects.has(id)).toBe(true);
  // Before the map did: the account's other devices leave it in the cloud.
  expect(
    backend.registeredWith
      .get(id)
      ?.some(
        (row) =>
          row.scope === "map" &&
          row.projectId === id &&
          row.name === "saveInCloud" &&
          row.value === true,
      ),
  ).toBe(true);
  await eventually(
    async () =>
      cloudPreferences().some(
        (row) =>
          row.scope === "map" &&
          row.projectId === id &&
          row.name === "saveInCloud" &&
          row.value === true,
      ),
    "the map's own cloud saving to reach the cloud",
  );
  await expectSilence();
});

test("the share dialog checks its link without taking the map out of the page", async () => {
  await login();
  await cloudSaved();
  // The closed dialog reads the link. Each update of a query read while it
  // had no data suspended the page, which detached the map and dropped focus.
  await page.evaluate(() => {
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
  backend.shareLinkFailures = 1;
  await projectMenu("Share link");
  const failed = page.getByText("Could not reach Mindgrab Cloud", {
    exact: false,
  });
  await failed.waitFor();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await failed.waitFor({ state: "hidden" });
  const share = page.getByRole("switch", {
    name: "Anyone with the link can view",
  });
  expect(await share.getAttribute("aria-checked")).toBe("false");
  expect(
    await page.evaluate(
      () => (window as unknown as { canvasDetached: number }).canvasDetached,
    ),
  ).toBe(0);
  // Retry hands focus to the switch, which stayed in the page.
  expect(
    await share.evaluate((element) => element === document.activeElement),
  ).toBe(true);
});

test("letters typed at once after choosing a map in the picker all reach the idea", async () => {
  await rename("Recipes");
  const recipes = await call("id");
  await projectMenu("New map");
  await eventually(async () => (await call("id")) !== recipes, "a new map");
  await rename("Home");
  const editor = page.getByRole("textbox", { name: "Node text" });
  for (let round = 0; round < 4; round++) {
    await page.locator("[data-node-id]").first().click();
    await page.keyboard.press("Alt+l");
    const picker = page.getByRole("dialog", { name: "Choose a map" });
    await picker.waitFor();
    await page.keyboard.type("Recipes");
    await picker.getByRole("option", { name: /^Recipes/ }).waitFor();
    await page.keyboard.press("Enter");
    // Typing on the chosen idea writes in it, from the first letter, also
    // once the picker has reported its close.
    await page.keyboard.type(`Linky ${round}`);
    await Bun.sleep(100);
    expect(await editor.inputValue()).toBe(`Linky ${round}`);
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "hidden" });
  }
});
