// Writes (or --check verifies) the SHA-256 manifest for the approved look CSS and
// site.js copied unchanged from the design-v1.3 snapshot into src/dev/studio-lab/static.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifySnapshotOrExit } from "./snapshot-pin.mjs";

const here = resolve(import.meta.dirname, "..", "..");
const dir = join(here, "src/dev/studio-lab/static");
const manifestPath = join(here, "src/dev/studio-lab/static-manifest.json");
const snapshot = process.env.DESIGN_ROOT
  ? join(process.env.DESIGN_ROOT, "studio-v1", "src", "site")
  : resolve(here, "..", "athlesite-design-ref-v1.3", "design-reference", "studio-v1", "src", "site");

if (existsSync(snapshot)) verifySnapshotOrExit(join(snapshot, "..", "..", ".."));

// Hashed with CRLF read as LF, so the check holds on any checkout (git may convert line endings).
const sha = (p) => createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");
const files = readdirSync(dir).filter((f) => /\.(css|js)$/.test(f)).sort();
const current = Object.fromEntries(files.map((f) => [f, sha(join(dir, f))]));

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
    source: "design-v1.3 (7408451241248d92a238e8728a65eb821c8e2ba3), studio-v1/src/site, copied unchanged",
    files: current,
  }, null, 2) + "\n");
  console.log("wrote manifest for", files.length, "files");
}
