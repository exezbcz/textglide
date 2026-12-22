/**
 * What one mouse move costs while selecting text: the stock PDF.js viewer with and without textglide.
 *
 *   npm run bench:speed                  three rounds, about a minute
 *   npm run bench:speed -- --rounds 9    more repeats
 *
 * Each run is a real mouse drag, one move per frame. The number is main-thread CPU time from Chromium's
 * Performance.getMetrics (threadTicks), so other programs disturb it less than wall time would.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "esbuild";
import { writeLine, writeTable } from "./table.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const CORE = path.join(ROOT, "packages/core/src");
const MOVES = 80;
const MODES = ["pdfjs", "textglide"];
const flag = process.argv.indexOf("--rounds");
const ROUNDS = flag > 0 ? Number(process.argv[flag + 1]) : 3;

/** One page of 3,000 words. Two fonts alternate, so PDF.js cannot merge neighbours into longer runs. */
function densePage(lines = 75, words = 40) {
  let text = "";
  for (let row = 0; row < lines; row++) {
    for (let col = 0; col < words; col++) {
      text += `/F${(col % 2) + 1} 6 Tf 1 0 0 1 ${30 + col * 13.9} ${760 - row * 9.8} Tm (w${(row * words + col) % 97}) Tj\n`;
    }
  }
  const stream = `BT\n${text}ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [5 0 R] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 6 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  const entries = offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(
    `${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`,
  );
}

const PAGES = {
  notes: fs.readFileSync(path.join(ROOT, "demo/public/samples/browser-export.pdf")),
  "two columns": fs.readFileSync(path.join(HERE, "pdfs/two-columns.pdf")),
  "3,000 words": densePage(),
};

const dist = fs.mkdtempSync(path.join(os.tmpdir(), "textglide-bench-"));
await build({
  entryPoints: [path.join(HERE, "viewer.ts")],
  outfile: path.join(dist, "viewer.js"),
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  tsconfigRaw: "{}",
  logLevel: "error",
  loader: { ".svg": "dataurl", ".gif": "dataurl", ".png": "dataurl" },
  alias: { "textglide/styles.css": path.join(CORE, "styles.css"), textglide: path.join(CORE, "index.ts") },
});

const HTML = "<!doctype html><meta charset=utf-8><link rel=stylesheet href=/viewer.css><body style=margin:0><script type=module src=/viewer.js></script>";
const FILES = {
  "/": ["text/html", () => HTML],
  "/viewer.js": ["text/javascript", () => fs.readFileSync(path.join(dist, "viewer.js"))],
  "/viewer.css": ["text/css", () => fs.readFileSync(path.join(dist, "viewer.css"))],
  "/pdf.worker.min.mjs": ["text/javascript", () => fs.readFileSync(path.join(ROOT, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"))],
  ...Object.fromEntries(Object.entries(PAGES).map(([, bytes], i) => [`/${i}.pdf`, ["application/pdf", () => bytes]])),
};
const server = http.createServer((req, res) => {
  const file = FILES[new URL(req.url, "http://x").pathname];
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": file[0] }).end(file[1]());
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${server.address().port}`;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};
const browser = await chromium.launch();

async function run(mode, index) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 1300 }, deviceScaleFactor: 2 });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
    const cpu = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return metrics.find((m) => m.name === "TaskDuration").value * 1000;
    };
    const frame = () => page.evaluate(() => new Promise((next) => requestAnimationFrame(() => next(0))));

    await page.goto(`${origin}/?mode=${mode}&pdf=/${index}.pdf`);
    await page.waitForFunction("window.bench");
    await page.evaluate("bench.open()");
    const spent = {};
    for (const step of ["render", "register"]) {
      const before = await cpu();
      await page.evaluate(`bench.${step}()`);
      await frame();
      spent[step] = (await cpu()) - before;
    }

    // Press on the first word, then sweep left and right across the text, down to its last line.
    const { from, left, right, bottom } = await page.evaluate("bench.path()");
    const move = async (k) => {
      const t = k / MOVES;
      const across = 0.5 - 0.42 * Math.cos(t * Math.PI * 7);
      const [x, y] = k ? [left + (right - left) * across, from[1] + (bottom - from[1]) * 0.96 * t] : from;
      await page.mouse.move(x, y);
      await frame();
    };
    await move(0);
    await page.mouse.down();
    await move(0);
    const start = await cpu();
    let last = start;
    const moves = [];
    for (let k = 1; k <= MOVES; k++) {
      await move(k);
      const now = await cpu();
      moves.push(now - last);
      last = now;
    }
    await page.mouse.up();
    return {
      ...spent,
      perMove: (last - start) / MOVES,
      worst: Math.max(...moves),
      textItems: await page.evaluate("bench.textItems()"),
      selected: await page.evaluate("bench.selected()"),
    };
  } finally {
    await context.close();
  }
}

try {
  const names = Object.keys(PAGES);
  const runs = Object.fromEntries(names.map((name) => [name, { pdfjs: [], textglide: [] }]));
  const load = os.loadavg()[0];
  // Both versions take turns, and the order flips every round, so a busy moment hits both.
  for (let round = 0; round < ROUNDS; round++) {
    for (const [index, name] of names.entries()) {
      for (const mode of round % 2 ? [...MODES].reverse() : MODES) runs[name][mode].push(await run(mode, index));
    }
  }
  const stat = (list, key) => {
    const values = list.map((r) => r[key]);
    return { median: median(values), min: Math.min(...values), max: Math.max(...values) };
  };
  const rows = names.map((name) => ({
    page: name,
    textItems: runs[name].pdfjs[0].textItems,
    ...Object.fromEntries(
      MODES.map((mode) => [
        mode,
        {
          ...Object.fromEntries(["render", "register", "perMove", "worst"].map((key) => [key, stat(runs[name][mode], key)])),
          selected: runs[name][mode][0].selected,
        },
      ]),
    ),
  }));
  const pdfjs = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/pdfjs-dist/package.json"))).version;
  const result = { measuredAt: new Date().toISOString(), machine: os.cpus()[0].model, chromium: browser.version(), pdfjs, rounds: ROUNDS, moves: MOVES, load: Number(load.toFixed(1)), rows };
  fs.writeFileSync(path.join(HERE, "speed.json"), `${JSON.stringify(result, null, 2)}\n`);

  const f = (s, digits = 1) => `${s.median.toFixed(digits)} (${s.min.toFixed(digits)}–${s.max.toFixed(digits)})`;
  writeLine("machine", `${result.machine}, headless Chromium ${result.chromium}, PDF.js ${pdfjs}, ${ROUNDS} rounds, ${result.measuredAt.slice(0, 10)}.`);
  writeTable(
    "speed",
    ["Page", "Text items", "PDF.js", "PDF.js + textglide"],
    rows.map((r) => [r.page, r.textItems, f(r.pdfjs.perMove), f(r.textglide.perMove)]),
  );
  writeTable(
    "once",
    ["Page", "PDF.js renders it", "textglide reads it"],
    rows.map((r) => [r.page, f(r.textglide.render, 0), f(r.textglide.register, 0)]),
  );
  writeTable(
    "worst",
    ["Page", "PDF.js", "PDF.js + textglide"],
    rows.map((r) => [r.page, f(r.pdfjs.worst, 0), f(r.textglide.worst, 0)]),
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dist, { recursive: true, force: true });
}
