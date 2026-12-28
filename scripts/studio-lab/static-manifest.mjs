// Writes (or --check verifies) the SHA-256 manifest for the approved look CSS and
// site.js copied unchanged from the pinned design snapshot into public/app/page/src/site.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifySnapshotOrExit, pinnedUnder, localSha, isThere, pinnedVersion } from "./snapshot-pin.mjs";
const V = pinnedVersion();

const here = resolve(import.meta.dirname, "..", "..");
const dir = join(here, "public/app/page/src/site");
const manifestPath = join(here, "src/studio/static-manifest.json");
const snapshot = process.env.DESIGN_ROOT
  ? join(process.env.DESIGN_ROOT, "studio-v1", "src", "site")
  : resolve(here, "..", "athlesite-design-ref-v1.13", "design-reference", "studio-v1", "src", "site");

const designRoot = join(snapshot, "..", "..", "..");
// A snapshot the caller named must exist, in every mode; one that is there must be the approved one.
if (process.env.DESIGN_ROOT && !isThere(designRoot)) { console.error(`DESIGN_ROOT was given but ${designRoot} does not exist`); process.exit(1); }
if (isThere(designRoot)) verifySnapshotOrExit(designRoot);

// Hashed with CRLF read as LF, so the check holds on any checkout (git may convert line endings).
const sha = (p) => createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");
// The local copies must be exactly the approved site assets, whether or not the snapshot folder is on this machine:
// the pin carries their digests. Otherwise a regenerated manifest could certify a partial or altered set.
const approved = pinnedUnder("studio-v1/src/site/");
if (lstatSync(dir).isSymbolicLink()) { console.error(`${dir} is a symbolic link`); process.exit(1); }
const files = readdirSync(dir).filter((f) => /\.(css|js)$/.test(f)).sort();
// Links are refused before any asset is read.
const links = files.filter((f) => lstatSync(join(dir, f)).isSymbolicLink());
if (links.length > 0) { console.error(`static assets may not be symbolic links: ${links.join(", ")}`); process.exit(1); }
const current = Object.fromEntries(files.map((f) => [f, sha(join(dir, f))]));

const wrong = [
  ...Object.keys(approved).filter((f) => !files.includes(f)).map((f) => `missing: ${f}`),
  ...files.filter((f) => !(f in approved)).map((f) => `unexpected: ${f}`),
  ...files.filter((f) => f in approved && localSha(join(dir, f)) !== approved[f]).map((f) => `differs from the approved file: ${f}`),
];
if (wrong.length > 0) { console.error(`static assets are not the approved set:\n  ${wrong.join("\n  ")}`); process.exit(1); }

if (process.argv.includes("--check")) {
  // A snapshot the caller named must exist: otherwise a wrong path would "pass" having compared nothing.
  if (process.env.DESIGN_ROOT && !existsSync(snapshot)) { console.error(`DESIGN_ROOT was given but ${snapshot} does not exist`); process.exit(1); }
  const committed = JSON.parse(readFileSync(manifestPath, "utf8")).files;
  let ok = JSON.stringify(committed) === JSON.stringify(current);
  if (existsSync(snapshot)) {
    for (const f of files) if (sha(join(snapshot, f)) !== current[f]) ok = false;
  }
  if (!ok) { console.error("static assets differ from the manifest or the snapshot"); process.exit(1); }
  console.log("static assets match the manifest" + (existsSync(snapshot) ? " and the approved snapshot" : ""));
} else {
  writeFileSync(manifestPath, JSON.stringify({
    source: `${V.tag} (${V.commit}), studio-v1/src/site, copied unchanged`,
    files: current,
  }, null, 2) + "\n");
  console.log("wrote manifest for", files.length, "files");
}
