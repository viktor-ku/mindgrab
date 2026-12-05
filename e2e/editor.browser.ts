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
const activeLabel = () =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label"));

async function edit(id: string) {
  await node(id).dblclick();
  await editor().waitFor();
}
async function projectMenu(item: string) {
  await page.getByRole("button", { name: "Project menu" }).click();
  // Menu item names include their shortcut hints, such as "Save now ⌘S".
  await page.getByRole("menuitem", { name: item }).first().click();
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
