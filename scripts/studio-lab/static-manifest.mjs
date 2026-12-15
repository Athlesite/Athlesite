// Writes (or --check verifies) the SHA-256 manifest for the approved look CSS and
// site.js copied unchanged from the design-v1.2 snapshot into src/dev/studio-lab/static.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..", "..");
const dir = join(here, "src/dev/studio-lab/static");
const manifestPath = join(here, "src/dev/studio-lab/static-manifest.json");
const snapshot = process.env.DESIGN_ROOT
  ? join(process.env.DESIGN_ROOT, "..", "studio-v1", "src", "site")
  : resolve(here, "..", "athlesite-design-ref", "design-reference", "studio-v1", "src", "site");

// Hashed with CRLF read as LF, so the check holds on any checkout (git may convert line endings).
const sha = (p) => createHash("sha256").update(readFileSync(p, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");
const files = readdirSync(dir).filter((f) => /\.(css|js)$/.test(f)).sort();
const current = Object.fromEntries(files.map((f) => [f, sha(join(dir, f))]));

if (process.argv.includes("--check")) {
  const committed = JSON.parse(readFileSync(manifestPath, "utf8")).files;
  let ok = JSON.stringify(committed) === JSON.stringify(current);
  if (existsSync(snapshot)) {
    for (const f of files) if (sha(join(snapshot, f)) !== current[f]) ok = false;
  }
  if (!ok) { console.error("static assets differ from the manifest or the snapshot"); process.exit(1); }
  console.log("static assets match the manifest" + (existsSync(snapshot) ? " and the approved snapshot" : ""));
} else {
  writeFileSync(manifestPath, JSON.stringify({
    source: "design-v1.2 (3a1784aa6853e567a319923481862a5136ba73cf), studio-v1/src/site, copied unchanged",
    files: current,
  }, null, 2) + "\n");
  console.log("wrote manifest for", files.length, "files");
}
