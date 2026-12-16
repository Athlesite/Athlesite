/**
 * Ports Willy's approved renderer files to TypeScript modules, mechanically.
 *
 * LOCAL TOOL. Reads the approved design snapshot (design-v1.3, `7408451`) and writes
 * `src/lib/studio-render/ported/*.ts`. It changes nothing in the snapshot.
 *
 * What it does to each file, and nothing else:
 *   - the file's `(function () { ... })();` wrapper becomes `export function install(A) { ... }`,
 *     so nothing runs when the module is imported and nothing is placed on `window`;
 *   - the few references to `window.Athlesite` become the `A` the function receives;
 *   - a header records where the file came from and the SHA-256 of that source.
 * The body of every file is the approved code, unchanged. That is the point: the output of the port
 * must equal the output of the reference, and the golden tests (render.test.ts) check that it does.
 *
 * Usage:  node scripts/studio-lab/port-from-snapshot.mjs [--check]
 *   DESIGN_ROOT   the snapshot's design-reference folder (default ../athlesite-design-ref-v1.3/design-reference)
 *   --check       write nothing; exit 1 if the committed files differ from what this would write
 */
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.DESIGN_ROOT ?? path.resolve(here, "../../../athlesite-design-ref-v1.3/design-reference");
const studio = path.join(root, "studio-v1");
const out = path.resolve(here, "../../src/lib/studio-render/ported");
const check = process.argv.includes("--check");

const sha = (text) => createHash("sha256").update(text).digest("hex");

/** [source file, output file] for the code that runs; looks are registered by name. */
const MODULES = [
  ["src/sports.js", "sports.ts"],
  ["src/profile.js", "profile.ts"],
  ["src/color.js", "color.ts"],
  ["src/highlight-url.js", "highlight-url.ts"],
  ["src/render.js", "render.ts"],
  ["src/qr.js", "qr.ts"],
  ["src/looks/cinematic.js", "look-cinematic.ts"],
  ["src/looks/editorial.js", "look-editorial.ts"],
  ["src/looks/highlight.js", "look-highlight.ts"],
  ["src/looks/portrait.js", "look-portrait.ts"],
  ["src/looks/prospect.js", "look-prospect.ts"],
  ["src/public-view.js", "public-view.ts"],
];

function header(source, text, kind) {
  return `/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/${source}  (design-v1.3, commit 7408451)
 *   sha256 : ${sha(text)}
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (${kind})
 *
 * The body is the approved code, unchanged: only the wrapper and the references to \`window\` differ,
 * so that importing this module does nothing and the code can run on the server. It is not typed
 * inside on purpose (a faithful port first; typing is later work). The typed entry point is
 * ../index.ts. If the snapshot changes, run the script again; the golden tests say whether the
 * output still matches.
 */
type Dict = Record<string, any>;
`;
}

function convert(source, text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const first = lines.findIndex((l) => /^\(function \(\) \{\s*$/.test(l));
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^\}\)\(\);\s*$/.test(lines[i])) { last = i; break; }
  }
  if (first < 0 || last < first) throw new Error(`${source}: wrapper not found`);
  // Before the wrapper only blank lines and comments may stand (the header comment is kept; anything else would run at module level).
  if (lines.slice(0, first).some((l) => l.trim() !== "" && !/^\s*(\/\/|\/\*|\*)/.test(l))) throw new Error(`${source}: code before the wrapper`);
  // Exactly one wrapper: a second one (or any extra code at the left margin) would be mangled or dropped.
  if (lines.filter((l) => /^\(function \(\) \{\s*$/.test(l)).length !== 1 || lines.filter((l) => /^\}\)\(\);\s*$/.test(l)).length !== 1) {
    throw new Error(`${source}: more than one wrapper`);
  }
  // Nothing may follow the closing wrapper: it would be dropped from the port without a word.
  if (lines.slice(last + 1).some((l) => l.trim() !== "" && !/^\s*\/\//.test(l))) throw new Error(`${source}: content after the closing wrapper`);
  const body = lines.slice(first + 1, last).filter((l) => !/^\s*const A = (\(window\.Athlesite = window\.Athlesite \|\| \{\}\)|window\.Athlesite);\s*$/.test(l));
  let code = body.join("\n")
    .replaceAll("window.Athlesite.SPORT_CATALOG", "A.SPORT_CATALOG")
    .replace("window.Athlesite = Object.assign(window.Athlesite || {}, {", "Object.assign(A, {");
  if (/window\.Athlesite/.test(code)) throw new Error(`${source}: a reference to window.Athlesite is left`);
  const comment = lines.slice(0, first).join("\n").trim();
  return `${header(source, text, "wrapper and window references only")}${comment ? comment + "\n" : ""}export function install(A: Dict): void {\n${code}\n}\n`;
}

/** The examples are data: exported as they are, typed loosely. */
function convertExamples(source, text) {
  const marker = "(window.Athlesite = window.Athlesite || {}).EXAMPLES = ";
  if (!text.includes(marker)) throw new Error(`${source}: marker not found`);
  const body = text.replace(marker, "export const EXAMPLES: Record<string, { data: Record<string, unknown>; design: Record<string, unknown> }> = ");
  const header2 = `/**
 * FICTIONAL EXAMPLE ATHLETES, ported from the approved design snapshot. DO NOT EDIT BY HAND.
 * Every person, school, number and handle here is made up. No real athlete data.
 *
 *   source : design-reference/studio-v1/${source}  (design-v1.3, commit 7408451)
 *   sha256 : ${sha(text)}
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (the data, with its assignment rewritten as an export)
 *
 * Photos are referenced by path only and are not part of this repository.
 */
`;
  return header2 + body.replace(/^\/\*.*?\*\/\n/s, "");
}

const results = [];
for (const [source, file] of MODULES) {
  const text = await readFile(path.join(studio, source), "utf8");
  results.push([file, convert(source, text)]);
}
const examples = await readFile(path.join(studio, "examples/examples.js"), "utf8");
results.push(["mock-athletes.ts", convertExamples("examples/examples.js", examples)]);

let differs = 0;
for (const [file, content] of results) {
  const target = path.join(out, file);
  if (check) {
    const current = await readFile(target, "utf8").catch(() => null);
    // Compared ignoring line endings: a checkout on Windows may turn LF into CRLF.
    if (current === null || current.replace(/\r\n/g, "\n") !== content.replace(/\r\n/g, "\n")) { differs += 1; console.log(`differs: ${file}`); }
  } else {
    await mkdir(out, { recursive: true });
    await writeFile(target, content);
    console.log(`wrote ${file} (${content.length} bytes)`);
  }
}
if (check) {
  console.log(differs ? `${differs} file(s) differ` : "all ported files match the snapshot");
  process.exit(differs ? 1 : 0);
}
