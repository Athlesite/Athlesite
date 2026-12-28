/**
 * Ports Willy's approved renderer files to TypeScript modules, mechanically.
 *
 * LOCAL TOOL. Reads the approved design snapshot (the pinned tag, see snapshot-pin.json) and writes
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
 *   DESIGN_ROOT   the snapshot's design-reference folder (default ../athlesite-design-ref-v1.13/design-reference)
 *   --check       write nothing; exit 1 if the committed files differ from what this would write
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { convert, sha } from "./convert-lib.mjs";
import { verifySnapshotOrExit, pinnedVersion } from "./snapshot-pin.mjs";
const V = pinnedVersion();

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.DESIGN_ROOT ?? path.resolve(here, "../../../athlesite-design-ref-v1.13/design-reference");
verifySnapshotOrExit(root); // before anything is read from it or written
const studio = path.join(root, "studio-v1");
const out = path.resolve(here, "../../src/lib/studio-render/ported");
const check = process.argv.includes("--check");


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
  ["src/card.js", "card.ts"], // cover cards: a thumbnail of the page (needs A.cardContext from render.js, used only when called)
];

/** The examples are data: exported as they are, typed loosely. */
function convertExamples(source, text) {
  // design-v1.13 gives the object no prototype, so an unknown name can never find an inherited one. That is kept.
  const marker = "(window.Athlesite = window.Athlesite || {}).EXAMPLES = Object.setPrototypeOf({";
  if (!text.includes(marker) || !/\}, null\);\s*$/.test(text)) throw new Error(`${source}: marker not found`);
  const body = text.replace(marker, "export const EXAMPLES: Record<string, { data: Record<string, unknown>; design: Record<string, unknown> }> = Object.setPrototypeOf({");
  const header2 = `/**
 * FICTIONAL EXAMPLE ATHLETES, ported from the approved design snapshot. DO NOT EDIT BY HAND.
 * Every person, school, number and handle here is made up. No real athlete data.
 *
 *   source : design-reference/studio-v1/${source}  (${V.tag}, commit ${V.short})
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
// The cards' stylesheet: the approved text, unchanged, under a header. Every selector is in the card's own `.ac` namespace.
const cardCss = await readFile(path.join(studio, "src/card.css"), "utf8");
results.push(["card.css", `/* PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 * source : design-reference/studio-v1/src/card.css  (${V.tag}, commit ${V.short})
 * sha256 : ${sha(cardCss.replace(/\r\n/g, "\n"))} (of the text with line endings as LF)
 * how    : scripts/studio-lab/port-from-snapshot.mjs (copied unchanged under this header)
 * Not loaded by any page yet: the cards are a foundation for the mobile Studio (development only). */
${cardCss.replace(/\r\n/g, "\n")}`]);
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
