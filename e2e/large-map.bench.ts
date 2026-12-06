// How the editor feels on a large map: time to a settled first view, frame
// times while panning and zooming, and input-to-paint for typing and adding
// ideas. Not part of the test suite; run it on a machine with a GPU:
//
//   bun --bun ./large-map.bench.ts [ideas...]          (default 5 and 9989)
//
// BENCH_SOLO=1 leaves out the harness's second replica, measuring this
// device alone. HEADLESS=1 runs without a window, and without a GPU.
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { chromium } from "playwright";
import { createServer } from "vite";
import {
  PROJECT_FILE_FORMAT,
  PROJECT_FILE_VERSION,
} from "../webapp/src/project-import-export";
import type { ProjectFileNode } from "../webapp/src/project-import-export";

const sizes = process.argv.slice(2).map(Number);
const renderer = process.env.BENCH_RENDERER;
const webapp = fileURLToPath(new URL("../webapp", import.meta.url));

const WORDS =
  "plan idea research market launch design budget team review risk goal user story metric draft test ship notes".split(
    " ",
  );
// A map of `count` ideas, ten children to a parent, with text of varied length.
function generate(count: number): ProjectFileNode[] {
  let made = 0;
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const idea = (): ProjectFileNode => {
    made++;
    const words = 1 + Math.floor(random() * random() * 9);
    return {
      id: crypto.randomUUID(),
      text: Array.from(
        { length: words },
        () => WORDS[Math.floor(random() * WORDS.length)],
      ).join(" "),
      color: "slate",
      children: [],
    };
  };
  const root = idea();
  const queue = [root];
  while (made < count) {
    const parent = queue.shift()!;
    for (let i = 0; i < 10 && made < count; i++) {
      const child = idea();
      parent.children.push(child);
      queue.push(child);
    }
  }
  return [root];
}

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  return `p50 ${at(0.5).toFixed(1)}ms  p95 ${at(0.95).toFixed(1)}ms  max ${(sorted.at(-1) ?? 0).toFixed(1)}ms`;
};

// Frame intervals while `act` runs.
async function frames(page: Page, act: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; framing: boolean };
    w.frames_ = [];
    w.framing = true;
    let last = performance.now();
    const tick = (now: number) => {
      w.frames_.push(now - last);
      last = now;
      if (w.framing) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await act();
  return page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; framing: boolean };
    w.framing = false;
    return w.frames_.slice(1);
  });
}

// Input-to-paint for each keydown or pointerdown during `act`: from the
// event's timestamp to the first task after the next frame.
async function latencies(page: Page, act: () => Promise<void>) {
  await page.evaluate(() => {
    const w = window as unknown as { latencies: number[]; off?: () => void };
    w.latencies = [];
    const channel = new MessageChannel();
    // Each message carries its own event's time, so events that share a
    // frame are each measured from when they happened.
    channel.port2.onmessage = ({ data }: MessageEvent<number>) =>
      w.latencies.push(performance.now() - data);
    const measure = (event: Event) => {
      const start = event.timeStamp;
      requestAnimationFrame(() => channel.port1.postMessage(start));
    };
    window.addEventListener("keydown", measure, true);
    window.addEventListener("pointerdown", measure, true);
    w.off = () => {
      window.removeEventListener("keydown", measure, true);
      window.removeEventListener("pointerdown", measure, true);
    };
  });
  await act();
  await page.waitForTimeout(200);
  return page.evaluate(() => {
    const w = window as unknown as { latencies: number[]; off: () => void };
    w.off();
    return w.latencies;
  });
}

// Resolves once frames have run smoothly for a while.
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let last = performance.now();
        let smooth = 0;
        // When the run of smooth frames began.
        let since = last;
        const tick = (now: number) => {
          if (now - last < 34) smooth++;
          else {
            smooth = 0;
            since = now;
          }
          last = now;
          if (smooth >= 20) resolve(since);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );

const server = await createServer({
  root: webapp,
  configFile: `${webapp}/vite.config.ts`,
  cacheDir: "node_modules/.vite-browser-tests",
  logLevel: "error",
  server: {
    port: 5198,
    strictPort: false,
    fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
  },
  optimizeDeps: { entries: [`${import.meta.dir}/harness.html`] },
});
await server.listen();
const browser = await chromium.launch({
  headless: !!process.env.HEADLESS,
  args: process.env.HEADLESS ? ["--enable-unsafe-webgpu"] : [],
});

// The default leaves room under the 10,000-idea limit for the ideas added.
for (const count of sizes.length ? sizes : [5, 9989]) {
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  page.on("crash", () => console.error("page crashed"));
  page.on("close", () => console.error("page closed"));
  const url = new URL(
    `/@fs/${import.meta.dir}/harness.html?${new URLSearchParams({
      ...(renderer && { renderer }),
      ...(process.env.BENCH_SOLO && { solo: "" }),
    })}`,
    server.resolvedUrls!.local[0],
  ).href;
  await page.goto(url);
  await page.waitForSelector('[data-storage-ready="true"]');
  const json = JSON.stringify({
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    project: { name: `Bench ${count}`, nodes: generate(count) },
  });
  await page.evaluate(() =>
    Object.defineProperty(window, "showOpenFilePicker", {
      value: undefined,
      configurable: true,
    }),
  );
  const previous = await page.evaluate(() => window.harness.projectId());
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Project menu" }).click();
  await page.getByRole("menuitem", { name: "Import backup" }).first().click();
  const started = await page.evaluate(() => performance.now());
  await (await chooser).setFiles({
    name: "Bench.mindgrab.json",
    mimeType: "application/json",
    buffer: Buffer.from(json),
  });
  await page.waitForFunction(
    (id) => window.harness.projectId() !== id,
    previous,
    { timeout: 120_000 },
  );
  const open = (await settled(page)) - started;
  const ids = await page.evaluate(() => window.harness.ids());

  const canvas = page.getByLabel("Mind map canvas");
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);

  const pan = await frames(page, async () => {
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(i < 30 ? 40 : -40, i % 2 ? 25 : -15);
      await page.waitForTimeout(8);
    }
    await page.waitForTimeout(100);
  });

  // Zoom out to see the whole map, pan across it, then zoom back in.
  await page.keyboard.down("Control");
  const zoom = await frames(page, async () => {
    for (let i = 0; i < 40; i++) {
      await page.mouse.wheel(0, i < 20 ? 60 : -60);
      await page.waitForTimeout(8);
    }
    await page.waitForTimeout(100);
  });
  await page.keyboard.up("Control");

  // Zoomed all the way out: everything in view at once, then pan across it.
  const fit = await latencies(page, () =>
    page.getByRole("button", { name: "Fit map" }).click(),
  );
  await settled(page);
  // Back over the map: the toolbar the button is on keeps the wheel.
  await page.mouse.move(cx, cy);
  const moved = await page.evaluate(
    () => (document.querySelector(".map-layer") as HTMLElement).style.transform,
  );
  const far = await frames(page, async () => {
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(i < 30 ? 80 : -80, i % 2 ? 60 : -40);
      await page.waitForTimeout(8);
    }
    await page.waitForTimeout(100);
  });
  const mounted = await page.evaluate((moved) => {
    const transform = (document.querySelector(".map-layer") as HTMLElement)
      .style.transform;
    const scale = transform.match(/scale\(([^)]+)\)/)?.[1];
    const count = document.querySelectorAll("[data-node-id]").length;
    return `${count} ideas mounted at ${scale}x${
      transform === moved ? ", but the map did not move" : ""
    }`;
  }, moved);
  const unfit = await latencies(page, () =>
    page.getByRole("button", { name: "Zoom to 100%" }).click(),
  );
  await settled(page);

  // Select the root's first child by keyboard, write in it, then add ideas.
  await page.evaluate((id) => {
    (
      document.querySelector(`[data-node-id="${id}"] button`) as HTMLElement
    )?.click();
  }, ids[0]);
  const select = await latencies(page, async () => {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(i % 2 ? "ArrowLeft" : "ArrowRight");
      await page.waitForTimeout(30);
    }
  });
  const typing = await latencies(page, async () => {
    await page.keyboard.press("F2");
    await page.waitForTimeout(100);
    for (const key of "large maps should feel light") {
      await page.keyboard.press(key === " " ? "Space" : key);
      await page.waitForTimeout(20);
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
  });
  const adding = await latencies(page, async () => {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(60);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(60);
    }
  });

  console.log(`\n${count} ideas${renderer ? ` (${renderer})` : ""}`);
  console.log(`  open to settled view  ${open.toFixed(0)}ms`);
  console.log(`  pan frames            ${stats(pan)}`);
  console.log(`  zoom frames           ${stats(zoom)}`);
  console.log(`  fit map / back       ${stats(fit)} / ${stats(unfit)}`);
  console.log(`  zoomed-out pan frames ${stats(far)}  (${mounted})`);
  console.log(`  select (arrow keys)   ${stats(select)}`);
  console.log(`  typing                ${stats(typing)}`);
  console.log(`  add + finish idea     ${stats(adding)}`);
  await context.close();
}

await browser.close();
await server.close();
