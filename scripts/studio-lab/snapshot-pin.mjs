// Verifies a design snapshot folder against scripts/studio-lab/snapshot-pin.json BEFORE any script reads from it.
// The pin was made from the design repository's git objects for the approved tag, not from the extract, so a
// wrong, edited, partial or extended snapshot fails here instead of being ported and then "checked" against itself.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const PIN_PATH = join(import.meta.dirname, "snapshot-pin.json");

const sha = (p) => createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Returns a list of problems (empty when the folder is exactly the pinned snapshot). */
export function snapshotProblems(designRoot, pin = JSON.parse(readFileSync(PIN_PATH, "utf8"))) {
  const problems = [];
  if (!existsSync(designRoot)) return [`${designRoot} does not exist`];
  const present = new Set();
  for (const sub of ["studio-v1/src", "studio-v1/examples"]) {
    const dir = join(designRoot, ...sub.split("/"));
    if (!existsSync(dir)) { problems.push(`${sub} is missing`); continue; }
    for (const p of walk(dir)) present.add(relative(designRoot, p).split(sep).join("/"));
  }
  for (const [file, digest] of Object.entries(pin.files)) {
    if (!present.has(file)) problems.push(`missing: ${file}`);
    else if (sha(join(designRoot, ...file.split("/"))) !== digest) problems.push(`modified: ${file}`);
  }
  for (const file of present) if (!(file in pin.files)) problems.push(`unexpected: ${file}`);
  return problems;
}

export function verifySnapshotOrExit(designRoot) {
  const problems = snapshotProblems(designRoot);
  if (problems.length > 0) {
    console.error(`${designRoot} is not the approved snapshot (${JSON.parse(readFileSync(PIN_PATH, "utf8")).tag}):\n  ${problems.slice(0, 10).join("\n  ")}`);
    process.exit(1);
  }
}
