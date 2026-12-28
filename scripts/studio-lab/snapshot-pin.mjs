// Verifies a design snapshot folder against scripts/studio-lab/snapshot-pin.json BEFORE any script reads from it.
// The pin was made from the design repository's git objects for the approved tag, not from the extract, so a
// wrong, edited, partial or extended snapshot fails here instead of being ported and then "checked" against itself.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, statSync, lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const PIN_PATH = join(import.meta.dirname, "snapshot-pin.json");

const sha = (p) => createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");

function lstatOrNull(p) {
  try { return lstatSync(p); } catch { return null; }
}

/** True when something is there, a link (even a dangling one) included: unlike existsSync, it does not follow it. */
export const isThere = (p) => lstatOrNull(p) !== null;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (lstatSync(p).isSymbolicLink()) throw new Error(`${p} is a symbolic link: the snapshot must be self-contained`);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** Returns a list of problems (empty when the folder is exactly the pinned snapshot). */
export function snapshotProblems(designRoot, pin = JSON.parse(readFileSync(PIN_PATH, "utf8"))) {
  try { return snapshotProblemsUnchecked(designRoot, pin); } catch (e) { return [String(e.message)]; }
}

function snapshotProblemsUnchecked(designRoot, pin) {
  const problems = [];
  designRoot = resolve(designRoot); // no trailing slash: lstat must see the folder itself, not what it points to
  if (!isThere(designRoot)) return [`${designRoot} does not exist`];
  // The folders themselves may not be links either: a linked tree could hold the right bytes from somewhere else.
  for (const dir of [designRoot, join(designRoot, "studio-v1"), join(designRoot, "studio-v1", "src"), join(designRoot, "studio-v1", "examples")]) {
    if (lstatOrNull(dir)?.isSymbolicLink()) return [`${dir} is a symbolic link`]; // stop here: nothing is probed through a link
  }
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

/** The pinned files under a folder of the snapshot, as { name: sha256 } (names relative to that folder). */
export function pinnedUnder(prefix) {
  const files = JSON.parse(readFileSync(PIN_PATH, "utf8")).files;
  return Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith(prefix)).map(([f, d]) => [f.slice(prefix.length), d]));
}

/** Sha-256 of a local file, CRLF read as LF: the same measure the pin uses. */
export const localSha = sha;

export function verifySnapshotOrExit(designRoot) {
  const problems = snapshotProblems(designRoot);
  if (problems.length > 0) {
    console.error(`${designRoot} is not the approved snapshot (${JSON.parse(readFileSync(PIN_PATH, "utf8")).tag}):\n  ${problems.slice(0, 10).join("\n  ")}`);
    process.exit(1);
  }
}

/** The pinned tag and its short commit, for the headers the tools write (so a re-pin never leaves an old tag in them). */
export function pinnedVersion() {
  const pin = JSON.parse(readFileSync(PIN_PATH, "utf8"));
  return { tag: pin.tag, short: pin.commit.slice(0, 7), commit: pin.commit };
}
