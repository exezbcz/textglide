import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("require() finds the package", (t) => {
  // The published package.json beside an empty build, so the test runs before `npm run build` too
  const app = realpathSync(mkdtempSync(path.join(tmpdir(), "textglide-")));
  t.after(() => rmSync(app, { recursive: true }));
  const installed = path.join(app, "node_modules/textglide");
  mkdirSync(path.join(installed, "dist"), { recursive: true });
  writeFileSync(path.join(installed, "dist/index.js"), "");
  cpSync(fileURLToPath(new URL("../packages/core/package.json", import.meta.url)), path.join(installed, "package.json"));

  assert.equal(createRequire(path.join(app, "index.js")).resolve("textglide"), path.join(installed, "dist/index.js"));

  mkdirSync(path.join(installed, "dist/latex"));
  writeFileSync(path.join(installed, "dist/latex/index.js"), "");
  assert.equal(createRequire(path.join(app, "index.js")).resolve("textglide/latex"), path.join(installed, "dist/latex/index.js"));
});
