/** Prints a table and writes it between its markers in bench/README.md and the main README. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = [path.join(HERE, "README.md"), path.join(path.dirname(HERE), "README.md")];

function fill(name, content) {
  for (const file of FILES) {
    const text = fs.readFileSync(file, "utf8");
    const between = new RegExp(`(<!-- ${name}:start -->)[\\s\\S]*?(<!-- ${name}:end -->)`);
    if (between.test(text)) fs.writeFileSync(file, text.replace(between, `$1${content}$2`));
  }
}

export const writeLine = (name, line) => fill(name, line);

export function writeTable(name, head, rows) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  const align = head.map((_, i) => (i ? "--:" : "---"));
  const table = [line(head), line(align), ...rows.map(line)].join("\n");
  console.log(`\n${name}\n${table}`);
  fill(name, `\n${table}\n`);
}
