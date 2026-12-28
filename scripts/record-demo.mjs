/**
 * Records what the site's copy demo and its "why" figure show: real mouse drags in the complete PDF.js viewer,
 * without and with textglide, and what a real Cmd+C then puts on the clipboard.
 *
 *   node scripts/record-demo.mjs
 *
 * Writes demo/src/recordings/*.json, demo/public/media/copy-*.webp and demo/public/media/why-*.
 * The number of pieces it prints for "why" is the one in the text of the page.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5297;
const SCALE = 4; // CSS pixels per point of the PDF
/** Boxes in points of the page: [x, y, width, height]. The paths of the mouse too. */
const SCENES = {
  paragraph: { pdf: "demo/public/samples/columns.pdf", clip: [15.5, 183, 181, 227], from: [30.2, 284], via: [[95, 285], [172, 297], [150, 308], [85.4, 319.5]], seconds: 2.4 },
  formula: { pdf: "scripts/samples/matrix.pdf", clip: [0, 0, 181, 227], from: [23.7, 93.7], via: [[82, 93], [140, 102], [146, 116], [152, 100], [168, 93.5]], seconds: 2.6 },
};
/** The matrix and the sentence below it. */
const WHY = { ...SCENES.formula, clip: [0, 57, 181, 104.5], via: [[82, 93], [140, 102], [147, 125], [140, 144], [155.4, 148.5]], seconds: 1 };

/** One smooth curve through all points, sixty steps a second, that starts and ends at rest. */
function drag({ from, via, seconds }) {
  const points = [from, ...via];
  const line = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let k = i ? 1 : 0; k <= 200; k++) {
      const u = k / 200;
      line.push([0, 1].map((j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * u + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * u * u + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * u ** 3)));
    }
  }
  const length = [0];
  for (let i = 1; i < line.length; i++) length.push(length[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const steps = Math.round(seconds * 60);
  let j = 0;
  return Array.from({ length: steps + 1 }, (_, k) => {
    const goal = (0.5 - 0.5 * Math.cos((Math.PI * k) / steps)) * length.at(-1);
    while (j < length.length - 2 && length[j + 1] < goal) j++;
    const u = Math.min(1, (goal - length[j]) / (length[j + 1] - length[j] || 1));
    return [0, 1].map((x) => line[j][x] + (line[j + 1][x] - line[j][x]) * u);
  });
}

const server = await createServer({ configFile: path.join(ROOT, "demo/vite.config.ts"), logLevel: "warn", server: { port: PORT, strictPort: true, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch();
const media = path.join(ROOT, "demo/public/media");
const recordings = path.join(ROOT, "demo/src/recordings");
fs.mkdirSync(recordings, { recursive: true });

async function open(scene, side) {
  const context = await browser.newContext({ viewport: { width: 1700, height: 1800 }, deviceScaleFactor: scene === WHY ? 2 : 1.5, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.on("pageerror", (error) => { throw error; });
  await page.goto(`http://localhost:${PORT}/textglide/record.html?side=${side}&scale=${SCALE}&pdf=/textglide/@fs${path.join(ROOT, scene.pdf)}`);
  await page.waitForFunction("window.ready", null, { timeout: 40000 });
  const origin = await page.evaluate(() => { const { x, y } = document.querySelector(".textLayer").getBoundingClientRect(); return [x, y]; });
  const [x, y, width, height] = scene.clip.map((v) => v * SCALE);
  return { page, at: (point) => point.map((v, i) => v * SCALE + origin[i]), clip: { x: x + origin[0], y: y + origin[1], width, height } };
}
const frame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
async function save(page, png, name) {
  const url = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [image.width, image.height];
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.9);
  }, `data:image/png;base64,${png.toString("base64")}`);
  fs.writeFileSync(path.join(media, `${name}.webp`), Buffer.from(url.split(",")[1], "base64"));
}

async function copied(page) {
  await page.bringToFront();
  await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
  await page.keyboard.press("ControlOrMeta+c");
  await page.waitForTimeout(200);
  return page.evaluate(() => navigator.clipboard.readText());
}

async function record(name, scene) {
  const path_ = drag(scene);
  const [pdfjs, textglide] = await Promise.all([open(scene, "pdfjs"), open(scene, "textglide")]);
  await save(pdfjs.page, await pdfjs.page.screenshot({ clip: pdfjs.clip }), name === "why" ? "why-page" : `copy-${name}`);
  if (name === "why") {
    await pdfjs.page.evaluate(() => { document.body.className = "text"; for (const el of [document.documentElement, document.body, ...document.querySelectorAll("#host, .pdfViewer, .page, .canvasWrapper")]) el.style.background = "transparent"; });
    await save(pdfjs.page, await pdfjs.page.screenshot({ clip: pdfjs.clip, omitBackground: true }), "why-text");
  }
  await pdfjs.page.evaluate(() => (document.body.className = ""));

  // textglide reads a page once, on the first selection. The recording is any drag after that one
  const { page: glide, at } = textglide;
  await glide.mouse.move(...at(path_[0]));
  await glide.mouse.down();
  await glide.mouse.move(...at(path_.at(-1)), { steps: 5 });
  await glide.mouse.up();
  await glide.waitForTimeout(1500);
  await glide.mouse.click(...at([2, 2]));

  const { x, y, width, height } = textglide.clip;
  const origin = at([0, 0]);
  const view = [x - origin[0], y - origin[1], width, height];
  const outlines = [];
  const boxes = [];
  await Promise.all([
    (async () => {
      await glide.mouse.move(...at(path_[0]));
      await glide.mouse.down();
      for (const point of path_) {
        await glide.mouse.move(...at(point));
        await frame(glide);
        outlines.push(await glide.evaluate("outline()"));
      }
      await glide.mouse.up();
    })(),
    (async () => {
      await pdfjs.page.mouse.move(...pdfjs.at(path_[0]));
      await pdfjs.page.mouse.down();
      for (const point of path_) {
        await pdfjs.page.mouse.move(...pdfjs.at(point));
        await frame(pdfjs.page);
        boxes.push(await pdfjs.page.evaluate("boxes()"));
      }
      await pdfjs.page.mouse.up();
    })(),
  ]);
  const count = await pdfjs.page.evaluate("pieces()");
  if (name === "why") {
    for (const [file, d] of [["why-boxes", boxes.at(-1)], ["why-outline", outlines.at(-1)]])
      fs.writeFileSync(path.join(media, `${file}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view.join(" ")}"><path fill="#0060ff" fill-opacity="0.25" d="${d}"/></svg>\n`);
    console.log(`\nwhy: ${count} pieces of text, ${boxes.at(-1).split("M").length - 1} boxes`);
    return;
  }
  const clipboard = { pdfjs: await copied(pdfjs.page), textglide: await copied(glide) };

  /** Steps that look the same are stored once. */
  const once = (list) => {
    const keys = list.map((one) => JSON.stringify(one));
    const kept = [...new Set(keys)];
    return { kept: kept.map((key) => JSON.parse(key)), at: keys.map((key) => kept.indexOf(key)) };
  };
  const { kept, at: shown } = once(outlines);
  const steps = path_.map(([px, py], i) => [Math.round(px * SCALE - view[0]), Math.round(py * SCALE - view[1]), shown[i]]);
  const recording = { view, steps, outlines: kept, clipboard };
  fs.writeFileSync(path.join(recordings, `${name}.json`), `${JSON.stringify(recording)}\n`);

  if (name === "formula") {
    const tex = /^\$\$([^]+)\$\$$/u.exec(clipboard.textglide);
    if (!tex) throw new Error(`Not one formula: ${clipboard.textglide}`);
    await glide.evaluate((source) => { document.body.style.background = "transparent"; document.documentElement.style.background = "transparent"; return window.formula(source); }, tex[1]);
    await save(glide, await glide.locator("#formula").screenshot({ omitBackground: true, scale: "device" }), "copy-rendered");
  }
  console.log(`\n${name}: ${path_.length} steps, ${kept.length} different outlines, ${count} pieces of text, ${fs.statSync(path.join(recordings, `${name}.json`)).size} bytes`);
  console.log(JSON.stringify(clipboard, null, 1));
}

try {
  await Promise.all([record("paragraph", SCENES.paragraph), record("formula", SCENES.formula), record("why", WHY)]);
} finally {
  await browser.close();
  await server.close();
}
