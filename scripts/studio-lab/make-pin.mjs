/**
 * Writes scripts/studio-lab/snapshot-pin.json for an approved design tag, from the design repository's GIT OBJECTS
 * (this repository holds them on `claude/studio-design-reference`), never from an extract. The pin is therefore
 * independent of the folder the ports are read from: a wrong, edited or partial extract fails against it.
 *
 * LOCAL TOOL. Reads git objects only. Changes nothing but the pin file.
 *
 * Usage:  node scripts/studio-lab/make-pin.mjs design-v1.8
 *   covers every file under design-reference/studio-v1/src and design-reference/studio-v1/examples, hashed as
 *   sha-256 of the text with CRLF read as LF (the measure snapshot-pin.mjs uses).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const tag = process.argv[2];
if (!tag || !/^design-v\d+(\.\d+)*$/.test(tag)) {
  console.error("usage: node scripts/studio-lab/make-pin.mjs design-vN.N");
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { encoding: "buffer", maxBuffer: 1 << 28 });
const text = (...args) => git(...args).toString("utf8").trim();

const tagObject = text("rev-parse", tag);
const commit = text("rev-parse", `${tag}^{commit}`);
const designReferenceTree = text("rev-parse", `${tag}:design-reference`);

const listed = git("ls-tree", "-r", "-z", "--name-only", tag, "--", "design-reference/studio-v1/src", "design-reference/studio-v1/examples")
  .toString("utf8")
  .split("\0")
  .filter(Boolean)
  .sort();
const files = {};
for (const path of listed) {
  const body = git("cat-file", "blob", `${tag}:${path}`).toString("utf8").replace(/\r\n/g, "\n");
  files[path.slice("design-reference/".length)] = createHash("sha256").update(body, "utf8").digest("hex");
}

const pin = {
  note: "Independent pin of Willy's approved design snapshot. Generated once from the design repository's git objects (not from the extract) and committed separately from anything generated from the snapshot. sha256 is over the file text with CRLF read as LF. Update only when a new design tag is approved.",
  tag,
  tagObject,
  commit,
  designReferenceTree,
  files,
};
writeFileSync(join(import.meta.dirname, "snapshot-pin.json"), JSON.stringify(pin, null, 1) + "\n");
console.log(`pinned ${tag}: commit ${commit.slice(0, 7)}, ${Object.keys(files).length} files`);
