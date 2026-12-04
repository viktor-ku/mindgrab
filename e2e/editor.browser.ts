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
import {
  DEEP_NOTES,
  HTML_NOTES,
  LINKED_NOTES,
  STALLING_NOTES,
  UNLINKED_NOTES,
} from "../webapp/tests/hostile-notes";
import type { Harness } from "./harness";

// The editor in headless Chromium. The harness page mounts the app with a
// linked in-process replica acting as another device.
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
const editor = () => page.getByLabel("Node text");
const rootId = async () => (await call("ids"))[0];
const frame = () =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
const selected = () =>
  page.locator("[data-selected=true]").getAttribute("data-node-id");
const activeLabel = () =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
const notice = (text: string | RegExp) =>
  page.getByRole("status").filter({ hasText: text });
const nodeData = async (id: string) =>
  (await call("content")).nodes.find((node) => node.id === id);
const textOf = async (id: string) => (await nodeData(id))?.text;
const parentOf = async (id: string) => (await nodeData(id))?.parent;
const childrenOf = async (id: string) => (await nodeData(id))?.children;
const idWithText = async (text: string) =>
  (await call("content")).nodes.find((node) => node.text === text)?.id;

async function addChild(parent: string, text: string) {
  const id = await call("addChild", parent, text);
  if (!id) throw new Error("Child was not created.");
  await node(id).waitFor();
  return id;
}
async function edit(id: string) {
  await node(id).dblclick();
  await editor().waitFor();
}
async function box(id: string) {
  await frame();
  await frame();
  const bounds = await node(id).boundingBox();
  if (!bounds) throw new Error(`Node ${id} is not visible.`);
  return bounds;
}
async function translation(id: string) {
  const transform = await node(id).evaluate((el) => el.style.transform);
  const [x, y] = (transform.match(/-?[\d.]+/g) ?? []).map(Number);
  return { x, y };
}
// Presses the node's center and returns a function that moves the pointer by
// an offset from there.
async function startDrag(id: string) {
  const start = await box(id);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  return async (dx: number, dy: number) =>
    page.mouse.move(x + dx, y + dy, { steps: 4 });
}
// Drags the node's center to a point, without dropping it.
async function dragTo(id: string, to: { x: number; y: number }) {
  const from = await box(id);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
}
async function projectMenu(item: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  // Menu item names include their shortcut hints, such as "Save now ⌘S".
  await page.getByRole("menuitem", { name: item }).first().click();
}
function clipboard(type: "copy" | "cut" | "paste", text = "") {
  return page.evaluate(
    ([type, text]) => {
      const data = new DataTransfer();
      if (text) data.setData("text/plain", text);
      document.querySelector("[aria-label='Mind map canvas']")?.dispatchEvent(
        new ClipboardEvent(type, {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
      return data.getData("text/plain");
    },
    [type, text] as const,
  );
}
// The notes editor reads a click's caret a moment later; waits until it has.
const caretIn = (text: string) =>
  page.waitForFunction((text) => {
    const editor = document.querySelector<
      HTMLElement & {
        editor?: {
          state: {
            selection: {
              $from: {
                parent: {
                  textBetween(
                    from: number,
                    to: number,
                    block: string,
                    leaf: string,
                  ): string;
                  content: { size: number };
                };
              };
            };
          };
        };
      }
    >('[aria-label="Idea notes"]')?.editor;
    const parent = editor?.state.selection.$from.parent;
    return parent?.textBetween(0, parent.content.size, "", "\n") === text;
  }, text);
async function foldedTree() {
  const root = await rootId();
  const a = await addChild(root, "Alpha");
  const needle = await addChild(a, "Needle one");
  const b = await addChild(root, "Beta");
  const second = await addChild(b, "Needle two");
  for (const id of [a, b]) {
    await node(id).click();
    await page.keyboard.press("Alt+g");
  }
  await node(root).click();
  await node(needle).waitFor({ state: "detached" });
  return { root, a, b, needle, second };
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
    name: "Portable.mindgrab.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
  );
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
  const saved = await download;
  const path = await saved.path();
  if (!path) throw new Error("No downloaded file.");
  return { name: saved.suggestedFilename(), json: await Bun.file(path).text() };
}

test("add, edit, navigate, reorder, delete, undo, and zoom", async () => {
  const root = await rootId();
  await node(root).click();
  await page.keyboard.press("Tab");
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second");
  await page.keyboard.press("Enter");
  const [, first, second] = await call("ids");
  expect(await call("text", first)).toBe("First");
  expect(await call("text", second)).toBe("Second");

  await page.keyboard.press("ArrowUp");
  expect(await node(first).getAttribute("data-selected")).toBe("true");
  await page.keyboard.press("Control+ArrowDown");
  expect(await call("ids")).toEqual([root, second, first]);
  await page.keyboard.press("Delete");
  expect(await call("ids")).toEqual([root, second]);
  await page.keyboard.press("Control+z");
  expect(await call("ids")).toEqual([root, second, first]);
  expect(await node(first).getAttribute("data-selected")).toBe("true");
  await page.keyboard.press("Control+z");
  expect(await call("ids")).toEqual([root, first, second]);
  await page.keyboard.press("Control+z");
  expect(await call("text", second)).toBe("New idea");

  await page.getByRole("button", { name: "Zoom in" }).click();
  expect(
    await page.getByRole("button", { name: "Zoom to 100%" }).textContent(),
  ).toBe("120%");
});

test("typing replaces the selected idea, Tab and Shift+Tab keep capturing, and Enter on a central idea adds a child", async () => {
  const root = await rootId();
  expect(await selected()).toBe(root);
  await page.keyboard.type("Plan");
  await editor().waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.type("Step");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("Phase");
  await page.keyboard.press("Escape");
  expect(await textOf(root)).toBe("Plan");
  const phase = (await idWithText("Phase")) as string;
  const step = (await idWithText("Step")) as string;
  expect(await parentOf(phase)).toBe(root);
  expect(await parentOf(step)).toBe(phase);

  await node(root).click();
  await page.keyboard.press("Enter");
  await editor().waitFor();
  await page.keyboard.type("Second");
  await page.keyboard.press("Escape");
  expect(await parentOf((await idWithText("Second")) as string)).toBe(root);
  expect((await call("content")).roots).toHaveLength(1);

  // With an idea selected even shortcut characters type into it; with
  // nothing selected "/" opens search.
  await node(root).click();
  await page.keyboard.type("/?!");
  await page.keyboard.press("Escape");
  expect(await textOf(root)).toBe("/?!");
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await page.getByRole("searchbox", { name: "Search ideas" }).waitFor();
});

test("typing, newlines, emoji, and paste become incremental operations", async () => {
  const id = await rootId();
  await edit(id);
  await page.keyboard.press("End");
  await page.keyboard.type("!?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText("😀");
  await page.keyboard.press("Backspace");
  await page.evaluate(() => navigator.clipboard.writeText("pasted"));
  await page.keyboard.press("ControlOrMeta+V");
  expect(await call("text", id)).toBe("New idea!?\npasted");
  await page.keyboard.press("Enter");
  await editor().waitFor({ state: "detached" });
  expect(await node(id).textContent()).toBe("New idea!?\npasted");
});

test("a drag commits once, rebased on remote edits made during it", async () => {
  const root = await rootId();
  const child = (await call("addChild", root, "Child")) as string;
  const grandchild = (await call("addChild", child, "Grandchild")) as string;
  const gone = (await call("addChild", child, "Gone")) as string;
  const start = await translation(child);
  const updates = await call("localUpdates");

  const move = await startDrag(child);
  await move(40, 10);
  await call("edit", child, 0, 0, "Remote ");
  await call("place", grandchild, 500, 300);
  await call("remove", gone);
  await move(100, 40);
  const moved = await translation(child);
  expect(moved.x).toBeCloseTo(start.x + 100, 2);
  expect(moved.y).toBeCloseTo(start.y + 40, 2);
  expect(await call("localUpdates")).toBe(updates);
  await page.mouse.up();

  expect(await call("localUpdates")).toBe(updates + 1);
  const placed = await call("position", child);
  expect(placed?.x).toBeCloseTo(start.x + 100, 2);
  expect(placed?.y).toBeCloseTo(start.y + 40, 2);
  expect(await call("position", grandchild)).toEqual({
    x: 600,
    y: 340,
  });
  expect(await call("text", child)).toBe("Remote Child");
  expect(await call("deleted", gone)).toBe(true);
  expect(await call("position", gone)).toBeUndefined();
});

test("dropping onto an idea's middle reparents, its edges place before or after, and each move undoes", async () => {
  const root = await rootId();
  const a = await addChild(root, "A");
  const b = await addChild(root, "B");
  const c = await addChild(root, "C");

  const target = await box(a);
  await dragTo(c, {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  });
  await page.getByText("Move under “A”", { exact: true }).waitFor();
  await page.mouse.up();
  expect(await parentOf(c)).toBe(a);
  expect(await selected()).toBe(c);
  expect(await call("position", c)).toBeUndefined();
  await notice("Moved “C” under “A”")
    .getByRole("button", { name: "Undo" })
    .click();
  expect(await parentOf(c)).toBe(root);
  expect(await childrenOf(root)).toEqual([a, b, c]);

  const first = await box(a);
  await dragTo(c, { x: first.x + first.width / 2, y: first.y + 3 });
  await page.getByText("Move before “A”", { exact: true }).waitFor();
  await page.mouse.up();
  expect(await childrenOf(root)).toEqual([c, a, b]);

  const second = await box(a);
  await dragTo(c, {
    x: second.x + second.width / 2,
    y: second.y + second.height - 3,
  });
  await page.getByText("Move after “A”", { exact: true }).waitFor();
  await page.mouse.up();
  expect(await childrenOf(root)).toEqual([a, c, b]);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await childrenOf(root)).toEqual([c, a, b]);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await childrenOf(root)).toEqual([a, b, c]);
});

test("search finds an idea inside a folded branch and Enter keeps it", async () => {
  const { b, second } = await foldedTree();
  await page.keyboard.press("ControlOrMeta+f");
  const field = page.getByRole("searchbox", { name: "Search ideas" });
  await field.waitFor();
  await field.fill("two");
  await field.press("Enter");
  await field.waitFor({ state: "detached" });
  expect(await selected()).toBe(second);
  expect(await node(b).getAttribute("data-collapsed")).toBe("false");
  expect(await activeLabel()).toBe("Mind map canvas");
});

test("? opens the shortcuts in the preferences, held at all maps", async () => {
  // The list moved out of a toolbar button into the preferences.
  expect(
    await page
      .getByRole("button", { name: "Shortcuts and navigation" })
      .count(),
  ).toBe(0);
  await node(await rootId()).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Preferences" });
  await dialog.waitFor();
  expect(
    await dialog
      .getByRole("button", { name: "Shortcuts", exact: true })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(await dialog.getByText("Select all ideas to color").count()).toBe(1);
  // Shortcuts are for all maps only, so there is no scope to choose.
  const scope = dialog.getByRole("group", { name: "Applies to" });
  expect(await scope.count()).toBe(0);
  // The long list scrolls inside the section, not the dialog's frame.
  expect(
    await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight),
  ).toBe(true);
  // What scrolling does is still a choice, kept on this device.
  await dialog.getByRole("button", { name: "Zooms", exact: true }).click();
  expect(
    await page.evaluate(() => localStorage.getItem("mindgrab:wheel-mode")),
  ).toBe("zoom");
  // Other sections still choose between this map and all maps.
  await dialog.getByRole("button", { name: "Colors", exact: true }).click();
  expect(
    await scope
      .getByRole("button", { name: "This map" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

test("the theme follows the device until one is chosen, and is kept", async () => {
  const theme = () =>
    page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  // The canvas, and the card ideas start with, as they are painted.
  const painted = () =>
    page.evaluate(() => ({
      paper: getComputedStyle(document.querySelector(".map-canvas") as Element)
        .backgroundColor,
      card: getComputedStyle(document.querySelector(".idea-default") as Element)
        .backgroundColor,
    }));
  const LIGHT = { paper: "rgb(239, 239, 237)", card: "rgb(255, 255, 255)" };
  const DARK = { paper: "rgb(19, 21, 25)", card: "rgb(42, 46, 55)" };
  await addChild(await rootId(), "Child");
  // Nothing chosen: the stylesheet follows the device by itself.
  expect(await theme()).toBe(null);
  expect(await painted()).toEqual(LIGHT);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await painted()).toEqual(DARK);
  // Light is chosen in the preferences, for every map, and holds on a dark
  // device.
  const openPreferences = async () => {
    await node(await rootId()).click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("?");
  };
  await openPreferences();
  const dialog = page.getByRole("dialog", { name: "Preferences" });
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("radio", { name: /^System/ }).waitFor();
  expect(await dialog.getByRole("group", { name: "Applies to" }).count()).toBe(
    0,
  );
  expect(await dialog.getByRole("radio", { name: /^System/ }).isChecked()).toBe(
    true,
  );
  await dialog.getByRole("radio", { name: /^Light/ }).check();
  expect(await theme()).toBe("light");
  expect(await painted()).toEqual(LIGHT);
  // Dark holds on a light one, and through a reload.
  await page.emulateMedia({ colorScheme: "light" });
  await dialog.getByRole("radio", { name: /^Dark/ }).check();
  expect(await theme()).toBe("dark");
  expect(await painted()).toEqual(DARK);
  // The preference is written shortly after the choice.
  await page.waitForTimeout(600);
  await page.reload();
  await ready();
  expect(await theme()).toBe("dark");
  expect(await painted()).toEqual(DARK);
  await openPreferences();
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  expect(await dialog.getByRole("radio", { name: /^Dark/ }).isChecked()).toBe(
    true,
  );
  // Back to the device's.
  await dialog.getByRole("radio", { name: /^System/ }).check();
  expect(await theme()).toBe(null);
  expect(await painted()).toEqual(LIGHT);
});

test("folded branches survive reopening the project", async () => {
  const root = await rootId();
  const a = await addChild(root, "Alpha");
  const a1 = await addChild(a, "Alpha one");
  const b = await addChild(root, "Beta");
  await addChild(b, "Beta one");
  await node(a).click();
  await page.keyboard.press("Alt+g");
  await node(a1).waitFor({ state: "detached" });
  const project = await call("projectId");
  // The view preference is written shortly after the last change.
  await page.waitForTimeout(600);

  await page.reload();
  await ready();
  expect(await call("projectId")).toBe(project);
  await node(a).waitFor();
  expect(await node(a).getAttribute("data-collapsed")).toBe("true");
  expect(await node(b).getAttribute("data-collapsed")).toBe("false");
  expect(await node(a1).count()).toBe(0);
});

test("notes are rich text kept as Markdown, with a toolbar, shortcuts, undo and remote edits", async () => {
  const root = await rootId();
  await node(root).click();
  await page.keyboard.press("Alt+n");
  const notes = page.getByRole("textbox", { name: "Idea notes" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Idea notes",
  );
  const toolbar = page.getByRole("toolbar", { name: "Formatting" });
  const bold = toolbar.getByRole("button", { name: "Bold" });

  // The toolbar formats what comes next and gives the keyboard back.
  await bold.click();
  expect(await activeLabel()).toBe("Idea notes");
  expect(await bold.getAttribute("aria-pressed")).toBe("true");
  await page.keyboard.type("Plan");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type(" for the week");
  expect(await bold.getAttribute("aria-pressed")).toBe("false");
  expect(await call("note", root)).toBe("**Plan** for the week");

  // Markdown shortcuts start lists; the toolbar switches their kind.
  await page.keyboard.press("Enter");
  await page.keyboard.type("- Monday");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Tuesday");
  expect(await call("note", root)).toBe(
    "**Plan** for the week\n\n- Monday\n- Tuesday",
  );
  await toolbar.getByRole("button", { name: "Numbered list" }).click();
  expect(
    await toolbar
      .getByRole("button", { name: "Numbered list" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(await call("note", root)).toBe(
    "**Plan** for the week\n\n1. Monday\n2. Tuesday",
  );

  // Sizes are headings.
  await notes
    .locator("p")
    .first()
    .click({ position: { x: 4, y: 4 } });
  await caretIn("Plan for the week");
  await toolbar
    .getByRole("combobox", { name: "Text size" })
    .selectOption({ label: "Heading 1" });
  expect(await activeLabel()).toBe("Idea notes");
  expect(await call("note", root)).toBe(
    "# **Plan** for the week\n\n1. Monday\n2. Tuesday",
  );
  expect(await notes.locator("h1").innerText()).toBe("Plan for the week");

  // Undo is the map's: it steps the note back and keeps the writer there.
  await page.keyboard.press("ControlOrMeta+z");
  expect(await call("note", root)).toBe(
    "**Plan** for the week\n\n1. Monday\n2. Tuesday",
  );
  expect(await notes.locator("h1").count()).toBe(0);
  expect(await activeLabel()).toBe("Idea notes");

  // Another device's edit shows without moving the caret.
  await notes.locator("li").last().click();
  await caretIn("Tuesday");
  await page.keyboard.press("End");
  await call("editNote", root, 0, 0, "Agenda\n\n");
  await notes.locator("p", { hasText: "Agenda" }).waitFor();
  await page.keyboard.type(" and Wednesday");
  expect(await call("note", root)).toBe(
    "Agenda\n\n**Plan** for the week\n\n1. Monday\n2. Tuesday and Wednesday",
  );
});

// Every element a note may put on the page, and what each attribute may hold.
// A note is someone else's writing: anything past this list is a way in.
const NOTE_ELEMENTS: Record<string, Record<string, string>> = {
  a: {
    href: "^(https?://|mailto:)",
    target: "^_blank$",
    rel: "^noopener noreferrer nofollow$",
    title: "",
  },
  blockquote: {},
  br: { class: "^ProseMirror-trailingBreak$" },
  code: {},
  div: { class: "^ProseMirror-[a-z -]*$", contenteditable: "^false$" },
  em: {},
  h1: {},
  h2: {},
  h3: {},
  hr: { contenteditable: "^false$" },
  img: { class: "^ProseMirror-separator$", alt: "^$" },
  input: { type: "^checkbox$", "aria-label": "", checked: "" },
  label: { contenteditable: "^false$" },
  li: { "data-checked": "^(true|false)$" },
  ol: { start: "^[0-9]+$" },
  p: { class: "^is-empty( is-editor-empty)?$", "data-placeholder": "" },
  pre: {},
  s: {},
  // The label of a checklist box, for screen readers only.
  span: { style: "^position: absolute; width: 1px; height: 1px; [^<>]*$" },
  strong: {},
  ul: { "data-type": "^taskList$" },
};
const NOTES = '[aria-label="Idea notes"]';
// The elements in the notes that are not on the list, as written.
const strayNoteElements = (target: Page) =>
  target.evaluate(
    ([notes, allowed]) =>
      [...document.querySelectorAll(`${notes} *`)]
        .filter((element) => {
          const attributes = allowed[element.localName];
          if (!attributes) return true;
          if (
            element instanceof HTMLAnchorElement &&
            !(
              ["http:", "https:", "mailto:"].includes(element.protocol) &&
              element.target === "_blank" &&
              element.rel === "noopener noreferrer nofollow"
            )
          )
            return true;
          return [...element.attributes].some(
            ({ name, value }) =>
              !(name in attributes) ||
              !new RegExp(attributes[name]).test(value),
          );
        })
        .map((element) => (element.cloneNode(false) as Element).outerHTML),
    [NOTES, NOTE_ELEMENTS] as const,
  );
const noteLinks = (target: Page) =>
  target
    .locator(`${NOTES} a`)
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
// The notes as a shared link shows them, in a tab of their own.
async function sharedNotes() {
  const shared = await context.newPage();
  shared.on("pageerror", (error) => errors.push(error));
  const url = server.resolvedUrls?.local[0] ?? "http://localhost:5199/";
  await shared.goto(
    new URL(`/@fs/${import.meta.dir}/notes-harness.html`, url).href,
  );
  await shared.locator(NOTES).waitFor();
  return shared;
}

test("a hostile note runs nothing and links nowhere unsafe, for its writer or on a shared link", async () => {
  const shared = await sharedNotes();
  // Script that ran would say so, and markup that loaded would ask for it.
  const ran: string[] = [];
  const asked: string[] = [];
  for (const target of [page, shared]) {
    target.on("dialog", (dialog) => {
      ran.push(dialog.message());
      void dialog.dismiss();
    });
    target.on("request", (request) => {
      if (new URL(request.url()).origin !== new URL(target.url()).origin)
        asked.push(request.url());
    });
  }
  await context.route("https://example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Elsewhere</title>",
    }),
  );

  const root = await rootId();
  await node(root).click();
  await page.keyboard.press("Alt+n");
  const notes = page.getByRole("textbox", { name: "Idea notes" });
  // Each note arrives as another device's edit, under a line that says the
  // editor has drawn it, and shows on the shared link as it is.
  let shown = 0;
  let stored = "";
  const show = async (note: string) => {
    const heading = `note ${++shown}`;
    await call("editNote", root, 0, stored.length, `${heading}\n\n${note}`);
    stored = `${heading}\n\n${note}`;
    await notes.getByText(heading, { exact: true }).waitFor();
    await shared.evaluate((note) => window.showNote(note), note);
  };

  for (const note of [...UNLINKED_NOTES, ...HTML_NOTES, ...DEEP_NOTES]) {
    await show(note);
    for (const target of [page, shared]) {
      const seen = { strays: await strayNoteElements(target), links: 0 };
      seen.links = await target.locator(`${NOTES} a`).count();
      expect([note, seen]).toEqual([note, { strays: [], links: 0 }]);
    }
  }
  // A note written to stall the reader shows as its text, soon.
  for (const note of STALLING_NOTES) {
    const started = Date.now();
    await show(note);
    expect(Date.now() - started).toBeLessThan(10_000);
    for (const target of [page, shared]) {
      expect(await strayNoteElements(target)).toEqual([]);
      expect(await target.locator(`${NOTES} :not(p, br)`).count()).toBe(0);
    }
  }
  for (const [note, href] of LINKED_NOTES) {
    await show(note);
    for (const target of [page, shared]) {
      expect([note, await strayNoteElements(target)]).toEqual([note, []]);
      expect([note, await noteLinks(target)]).toEqual([note, [href]]);
    }
  }
  // Reading a note leaves it as it was written.
  expect(await call("note", root)).toBe(stored);

  // HTML gives a link its address and nothing else: where it opens and how
  // it looks stay the app's.
  await show(
    'see <a href="https://example.com/a" target="_top" rel="opener" class="fixed inset-0 z-50" style="position:fixed;inset:0" id="root" onclick="alert(1)">here</a>',
  );
  for (const target of [page, shared]) {
    expect(await strayNoteElements(target)).toEqual([]);
    expect(await noteLinks(target)).toEqual(["https://example.com/a"]);
  }
  const opened = async (press: () => Promise<void>) => {
    const tab = context.waitForEvent("page");
    await press();
    const elsewhere = await tab;
    await elsewhere.waitForLoadState();
    const result = {
      url: elsewhere.url(),
      opener: await elsewhere.evaluate(() => window.opener),
    };
    await elsewhere.close();
    return result;
  };
  const elsewhere = { url: "https://example.com/a", opener: null };
  // On a shared link it opens in a tab that cannot reach back.
  const sharedUrl = shared.url();
  expect(await opened(() => shared.locator(`${NOTES} a`).click())).toEqual(
    elsewhere,
  );
  expect(shared.url()).toBe(sharedUrl);
  // Its writer's press edits it; with Ctrl or Cmd it opens the same way.
  await notes.locator("a").click();
  await frame();
  expect(context.pages().length).toBe(2);
  expect(
    await opened(() =>
      notes.locator("a").click({ modifiers: ["ControlOrMeta"] }),
    ),
  ).toEqual(elsewhere);

  expect({ ran, asked }).toEqual({ ran: [], asked: [] });
  await shared.close();
});

test("pasted and typed text becomes a note of text, formatting and safe links", async () => {
  const ran: string[] = [];
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    ran.push(dialog.message());
    void dialog.dismiss();
  });
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin)
      asked.push(request.url());
  });
  const root = await rootId();
  await node(root).click();
  await page.keyboard.press("Alt+n");
  const notes = page.getByRole("textbox", { name: "Idea notes" });
  await notes.waitFor();
  // What a page a person copies from can put on the clipboard.
  await notes.evaluate((editor, html) => {
    const data = new DataTransfer();
    data.setData("text/html", html);
    data.setData("text/plain", "plain");
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, '<p><a href="javascript:alert(1)" onclick="alert(1)">script</a> <a href="https://example.com/a" target="_top" rel="opener" class="fixed inset-0 z-50" style="position:fixed">web</a> <a href="//evil.example/a">near</a> <a href="ftp://evil.example/a">files</a><img src="https://evil.example/pixel.png" onerror="alert(1)"><script>alert(1)</script><iframe src="https://evil.example/"></iframe></p><p style="position:fixed;inset:0" class="fixed inset-0" onmouseover="alert(1)"><b onclick="alert(1)">styled</b></p><pre><code class="language-x fixed inset-0 z-50">code</code></pre>');
  await notes.locator("pre").waitFor();
  expect(await strayNoteElements(page)).toEqual([]);
  expect(await noteLinks(page)).toEqual(["https://example.com/a"]);
  expect(await call("note", root)).toBe(
    "script [web](https://example.com/a) near files\n\n**styled**\n\n```x\ncode\n```",
  );

  // Typing links a web address, and only one.
  await call("editNote", root, 0, (await call("note", root))?.length ?? 0, "");
  await notes.locator("pre").waitFor({ state: "detached" });
  await notes.click();
  await page.keyboard.type(
    "javascript:alert(1) www.example.com ftp://evil.example/a <img src=x onerror=alert(1)> ",
  );
  expect(await strayNoteElements(page)).toEqual([]);
  expect(await noteLinks(page)).toEqual(["http://www.example.com/"]);
  expect({ ran, asked }).toEqual({ ran: [], asked: [] });
});

test("branches copy as outlines and indented text pastes as a branch", async () => {
  const root = await rootId();
  const child = await addChild(root, "Trip");
  await addChild(child, "Flights");
  await node(child).click();
  expect(await clipboard("copy")).toBe("- Trip\n  - Flights");

  await node(root).click();
  await clipboard("paste", "# Packing\n- Clothes\n  - Socks\n- Camera");
  await notice(/Pasted 4 ideas under/).waitFor();
  const packing = (await idWithText("Packing")) as string;
  expect(await parentOf(packing)).toBe(root);
  expect(await parentOf((await idWithText("Clothes")) as string)).toBe(packing);
  expect(await parentOf((await idWithText("Socks")) as string)).toBe(
    await idWithText("Clothes"),
  );
  await page.keyboard.press("ControlOrMeta+z");
  expect(await idWithText("Packing")).toBeUndefined();

  await node(child).click();
  await clipboard("cut");
  expect(await idWithText("Trip")).toBeUndefined();
});

test("Ctrl+A selects every idea to copy or delete, and keeps selecting text while editing", async () => {
  const root = await rootId();
  const child = await addChild(root, "Trip");
  await addChild(child, "Flights");
  const allSelected = () =>
    page
      .locator("[data-node-id]")
      .evaluateAll((nodes) =>
        nodes.every((node) => node.getAttribute("data-selected") === "true"),
      );

  await node(child).dblclick();
  await editor().waitFor();
  await page.keyboard.press("ControlOrMeta+a");
  expect(
    await editor().evaluate(
      (input: HTMLTextAreaElement) => input.selectionEnd - input.selectionStart,
    ),
  ).toBe(4);
  expect(await allSelected()).toBe(false);
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+a");
  expect(await allSelected()).toBe(true);
  await page.keyboard.press("Escape");
  expect(await page.locator("[data-selected=true]").count()).toBe(0);

  await page.keyboard.press("ControlOrMeta+a");
  expect(await clipboard("copy")).toBe(
    `- ${await textOf(root)}\n  - Trip\n    - Flights`,
  );
  await page.keyboard.press("Delete");
  expect(await call("ids")).toEqual([]);
  await notice("Deleted 3 ideas").waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  expect((await call("ids")).length).toBe(3);

  // Inside a focused branch only that branch is selected, and the selection
  // ends with the focus, even when another device deletes the branch.
  const other = await addChild(root, "Other");
  await node(child).click();
  await page.keyboard.press("Alt+f");
  await page.keyboard.press("ControlOrMeta+a");
  expect(await allSelected()).toBe(true);
  await call("remove", child);
  await node(child).waitFor({ state: "detached" });
  await node(other).waitFor();
  expect(await page.locator("[data-selected=true]").count()).toBe(0);
  await page.keyboard.press("Delete");
  expect(await call("ids")).toEqual([root, other]);
});

test("Shift+Up/Down selects sibling ideas to color, copy or delete together", async () => {
  const root = await rootId();
  const a = await addChild(root, "A");
  const b = await addChild(root, "B");
  const c = await addChild(root, "C");
  const d = await addChild(root, "D");
  const under = await addChild(b, "B1");
  const selectedIds = async () =>
    (
      await page
        .locator("[data-selected=true]")
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute("data-node-id")),
        )
    ).sort();
  const expectSelected = async (ids: string[]) =>
    expect(await selectedIds()).toEqual([...ids].sort());
  const colorOf = async (id: string) => (await nodeData(id))?.color;
  const style = page.locator('[aria-label="Idea style"]');
  const pick = (name: string) =>
    style.getByRole("button", { name, exact: true }).click();

  // Top-level ideas are separate maps, not siblings, so they never form a run.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await editor().waitFor();
  await page.keyboard.type("Other map");
  await page.keyboard.press("Escape");
  const other = (await idWithText("Other map")) as string;
  expect((await call("content")).roots).toEqual([root, other]);
  await node(root).click();
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected([root]);
  await node(other).click();
  await page.keyboard.press("Shift+ArrowUp");
  await expectSelected([other]);

  await node(b).click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected([b, c, d]);
  // The run stops at the last sibling, and shrinks back toward where it
  // started before growing the other way.
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected([b, c, d]);
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Shift+ArrowUp");
  await expectSelected([b]);
  await page.keyboard.press("Shift+ArrowUp");
  await expectSelected([a, b]);
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected([b, c]);

  // A color goes to each selected idea, as one undo step.
  expect(await style.getByRole("button", { name: "These ideas" }).count()).toBe(
    1,
  );
  await pick("Green 200");
  expect(await colorOf(b)).toBe("green-200");
  expect(await colorOf(c)).toBe("green-200");
  expect(await colorOf(under)).toBe("slate");
  expect(await colorOf(a)).toBe("slate");
  expect(await colorOf(d)).toBe("slate");
  await expectSelected([b, c]);
  // Mixed colors leave no swatch pressed.
  await page.keyboard.press("Shift+ArrowDown");
  expect(
    await style.locator('.style-swatch[aria-pressed="true"]').count(),
  ).toBe(0);
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await colorOf(b)).toBe("slate");
  expect(await colorOf(c)).toBe("slate");
  await style.getByRole("button", { name: "Their branches" }).click();
  await pick("Blue 200");
  expect(await colorOf(under)).toBe("blue-200");
  expect(await colorOf(c)).toBe("blue-200");

  // Esc ends the run, keeping the idea the keys moved to.
  await page.keyboard.press("Escape");
  await expectSelected([c]);
  // A plain arrow ends the run too, even where it cannot move.
  await page.keyboard.press("Shift+ArrowDown");
  await expectSelected([c, d]);
  await page.keyboard.press("ArrowRight");
  await expectSelected([d]);

  await node(a).click();
  await page.keyboard.press("Shift+ArrowDown");
  expect(await clipboard("copy")).toBe("- A\n- B\n  - B1");
  await page.keyboard.press("Delete");
  await notice("Deleted 3 ideas").waitFor();
  expect(await childrenOf(root)).toEqual([c, d]);
  await expectSelected([c]);
  // The toolbar's More actions deletes the whole run as well.
  await page.keyboard.press("Shift+ArrowDown");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: /^Delete 2 ideas/ }).click();
  expect(await childrenOf(root)).toEqual([]);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await childrenOf(root)).toEqual([c, d]);

  // Undo brings back a select-all only in the view it was made in.
  await node(c).click();
  await page.keyboard.press("Alt+f");
  await page.keyboard.press("ControlOrMeta+a");
  await pick("Yellow 200");
  expect(await colorOf(c)).toBe("yellow-200");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await node(d).waitFor();
  await page.keyboard.press("ControlOrMeta+z");
  expect(await colorOf(c)).toBe("blue-200");
  await expectSelected([]);

  // Undo from inside another branch's focus brings back the whole run: focus
  // leaves to show it, and the run stays selected.
  const inC = await addChild(c, "C1");
  await node(c).click();
  await page.keyboard.press("Shift+ArrowDown");
  await pick("Green 200");
  expect(await colorOf(d)).toBe("green-200");
  await node(inC).click();
  await page.keyboard.press("Alt+f");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await colorOf(c)).toBe("blue-200");
  expect(await colorOf(d)).toBe("slate");
  await node(root).waitFor();
  await expectSelected([c, d]);

  // Ctrl/Cmd+A colors every idea.
  await page.keyboard.press("ControlOrMeta+a");
  await pick("Red 200");
  for (const id of await call("ids")) expect(await colorOf(id)).toBe("red-200");

  // Phones color the selection from the toolbar, which after Ctrl/Cmd+A
  // offers nothing that needs one idea.
  await page.setViewportSize({ width: 390, height: 800 });
  const toolbar = page.getByRole("region", { name: "Selected idea" });
  await toolbar.getByRole("button", { name: "Color" }).click();
  expect(
    await toolbar.getByRole("button", { name: "More actions" }).count(),
  ).toBe(0);
  await pick("Green 200");
  for (const id of await call("ids"))
    expect(await colorOf(id)).toBe("green-200");
});

test("a backup downloads offline and imports twice with fresh identities and empty undo stacks", async () => {
  await page.getByRole("textbox", { name: "Project name" }).fill("Portable");
  const originalId = await call("projectId");
  const root = await rootId();
  await edit(root);
  await editor().fill("Offline\nHäid mõtteid 😀 日本語");
  await page.keyboard.press("Escape");
  await call("addChild", root, "Child");
  await call("place", root, -30, 80);
  await context.setOffline(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const saved = await downloadProject();
  expect(saved.name).toBe("Portable.mindgrab.json");
  const file = JSON.parse(saved.json);
  expect(file.format).toBe("mindgrab-project");
  expect(file.version).toBe(PROJECT_FILE_VERSION);
  expect(file.project.nodes[0].text).toBe("Offline\nHäid mõtteid 😀 日本語");
  expect(file.project.nodes[0].position).toEqual({ x: -30, y: 80 });
  const originalNodes = await call("ids");

  await uploadProject(saved.json);
  const firstId = await call("projectId");
  const firstNodes = await call("ids");
  expect(firstId).not.toBe(originalId);
  expect(firstNodes.every((id) => !originalNodes.includes(id))).toBe(true);
  expect(
    await page.getByRole("button", { name: "Undo", exact: true }).count(),
  ).toBe(0);
  expect(
    await page.getByRole("button", { name: "Redo", exact: true }).count(),
  ).toBe(0);

  await uploadProject(saved.json);
  const secondId = await call("projectId");
  const secondNodes = await call("ids");
  expect(new Set([originalId, firstId, secondId]).size).toBe(3);
  expect(secondNodes.every((id) => !firstNodes.includes(id))).toBe(true);
  await edit(secondNodes[0]);
  await editor().fill("Only the second import");
  await page.keyboard.press("Escape");
  await projectMenu("Open map");
  await page.locator("#saved-projects").waitFor();
  expect(
    await page.getByRole("menuitem", { name: /^Portable · / }).count(),
  ).toBe(3);
  await page
    .getByRole("menuitem", {
      name: new RegExp(`^Portable · .+ · ${firstId.slice(0, 8)}$`),
    })
    .click();
  await page.waitForFunction(
    (id) => window.harness.projectId() === id,
    firstId,
  );
  expect(await call("text", firstNodes[0])).toBe(
    "Offline\nHäid mõtteid 😀 日本語",
  );
  expect(
    await page.getByRole("button", { name: "Undo", exact: true }).count(),
  ).toBe(0);
});

test("the map exports as a PNG, an SVG or a copied image, whole or one branch", async () => {
  await page.getByRole("textbox", { name: "Project name" }).fill("Pictured");
  const root = await rootId();
  const branch = await addChild(root, "Branch idea");
  await addChild(branch, "Leaf");
  await addChild(root, "Other side");
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const dialog = page.getByRole("dialog", { name: "Export image" });
  const save = async (format: "PNG" | "SVG") => {
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: format, exact: true }).click();
    const saved = await download;
    const path = await saved.path();
    if (!path) throw new Error("No downloaded file.");
    return { name: saved.suggestedFilename(), file: Bun.file(path) };
  };
  // A PNG's width and height are the first two fields of its header.
  const pngSize = async (file: Blob) => {
    const view = new DataView(await file.arrayBuffer());
    expect(view.getUint32(0)).toBe(0x89504e47);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  };

  await projectMenu("Export image");
  await dialog.getByRole("img", { name: "Preview of the map" }).waitFor();
  const png = await save("PNG");
  expect(png.name).toBe("Pictured.png");
  const whole = await pngSize(png.file);
  // Twice the map's size by default, padding included.
  expect(whole.width).toBeGreaterThan(400);
  expect(whole.height).toBeGreaterThan(200);

  const svg = await save("SVG");
  expect(svg.name).toBe("Pictured.svg");
  const markup = await svg.file.text();
  expect(markup).toStartWith("<?xml");
  expect(markup).toContain("<foreignObject");
  expect(markup).toContain("Branch idea");
  // The fonts travel inside the file.
  expect(markup).toContain("data:font/woff2");

  await dialog.getByRole("button", { name: "Copy to clipboard" }).click();
  await dialog.getByText("Copied to the clipboard").waitFor();
  expect(
    await page.evaluate(async () =>
      (await navigator.clipboard.read()).flatMap((item) => item.types),
    ),
  ).toContain("image/png");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await node(branch).click();
  await page.keyboard.press("Control+Shift+E");
  await dialog.getByRole("button", { name: "Branch", exact: true }).click();
  await dialog.getByRole("img", { name: "Preview of the branch" }).waitFor();
  const part = await pngSize((await save("PNG")).file);
  expect(part.width).toBeLessThan(whole.width);
  expect(part.height).toBeLessThan(whole.height);
});

test("image export survives deleted branches, odd text, huge maps and an emptied map", async () => {
  const root = await rootId();
  const branch = await addChild(root, "Branch");
  await addChild(branch, "Under it");
  const odd = await addChild(root, "Vertical\u000btab");
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const dialog = page.getByRole("dialog", { name: "Export image" });
  const save = async (format: "PNG" | "SVG") => {
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: format, exact: true }).click();
    const path = await (await download).path();
    if (!path) throw new Error("No downloaded file.");
    return Bun.file(path);
  };

  await node(branch).click();
  await page.keyboard.press("Control+Shift+E");
  await dialog.getByRole("button", { name: "Branch", exact: true }).click();
  await dialog.getByRole("img", { name: "Preview of the branch" }).waitFor();
  // Deleted on another device: the picture goes back to the whole map.
  await call("remove", branch);
  await dialog.getByRole("img", { name: "Preview of the map" }).waitFor();
  expect(
    await dialog
      .getByRole("button", { name: "Whole map", exact: true })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    await dialog
      .getByRole("button", { name: "Branch", exact: true })
      .isDisabled(),
  ).toBe(true);

  // Characters XML forbids are left out, so the SVG still parses.
  const markup = await (await save("SVG")).text();
  expect(markup).toContain("Verticaltab");
  expect(
    await page.evaluate(
      (text) =>
        !new DOMParser()
          .parseFromString(text, "image/svg+xml")
          .querySelector("parsererror"),
      markup,
    ),
  ).toBe(true);

  // Too big for a canvas: drawn smaller, still a real PNG.
  await call("place", odd, 100_000, 0);
  await dialog.getByText("(reduced to fit)").waitFor();
  const view = new DataView(await (await save("PNG")).arrayBuffer());
  expect(view.getUint32(0)).toBe(0x89504e47);
  expect(view.getUint32(16)).toBeLessThanOrEqual(65_535);
  expect(view.getUint32(16)).toBeGreaterThan(0);

  // Emptied meanwhile: no stale preview, nothing to save.
  await call("remove", odd);
  await call("remove", root);
  await dialog.getByText("Nothing to export yet").waitFor();
  expect(await dialog.getByRole("img").count()).toBe(0);
  expect(
    await dialog.getByRole("button", { name: "PNG", exact: true }).isDisabled(),
  ).toBe(true);
});

test("a save still writing when the scale changes still reports its failure", async () => {
  // The save dialog accepts, then writing the file fails a moment later.
  await page.evaluate(() =>
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: async () => ({
        createWritable: () =>
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("Disk full")), 500),
          ),
      }),
    }),
  );
  await page.keyboard.press("Control+Shift+E");
  const dialog = page.getByRole("dialog", { name: "Export image" });
  await dialog.getByRole("img", { name: "Preview of the map" }).waitFor();
  const png = dialog.getByRole("button", { name: "PNG", exact: true });
  await png.click();
  await dialog.getByRole("button", { name: "3×" }).click();
  // Still working: a second press waits for the first.
  expect(await png.getAttribute("aria-disabled")).toBe("true");
  await dialog
    .getByRole("alert")
    .filter({ hasText: "Couldn’t save the image: Disk full" })
    .waitFor();
});
