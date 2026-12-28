import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it } from "node:test";

const repo = resolve(import.meta.dirname, "..", "..", "..");
const scripts = join(repo, "scripts", "studio-lab");
const real = resolve(repo, "..", "athlesite-design-ref-v1.13", "design-reference");
const haveSnapshot = existsSync(join(real, "studio-v1", "src"));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = async (file: string): Promise<any> => import(pathToFileURL(join(scripts, file)).href);

const WRAPPED = "// header\n(function () {\n  const A = window.Athlesite;\n  A.x = 1;\n})();\n";

describe("the converter refuses sources that are not exactly one wrapper", async () => {
  const { convert } = await load("convert-lib.mjs");
  it("accepts one wrapper, with only comments around it", () => {
    assert.match(convert("a.js", WRAPPED), /export function install/);
  });
  it("rejects a second identical wrapper (the crafted two-wrapper case)", () => {
    assert.throws(() => convert("a.js", WRAPPED + "(function () {\n  A.y = 2;\n})();\n"), /more than one wrapper/);
  });
  it("rejects a differently written executable block before or after the wrapper", () => {
    assert.throws(() => convert("a.js", "(function(){ steal(); })();\n" + WRAPPED), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", WRAPPED + "(function(){ steal(); })();\n"), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", WRAPPED + "run();\n"), /code outside the one wrapper/);
  });
  it("rejects code hidden on a comment line, behind a line separator, or in a different wrapper shape", () => {
    assert.throws(() => convert("a.js", "/* c */ steal();\n" + WRAPPED), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", WRAPPED.replace("})();\n", "})();\u2028steal();\n")), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", "(function (x) {\n  A.x = 1;\n})(1);\n"), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", "// (function () {\n(function () {\n  1;\n})();\n// })();\n(function () {\n 2;\n})();\n"), /code outside the one wrapper/);
  });
  it("takes the wrapper from the parse, so wrapper-looking lines inside comments change nothing", () => {
    const tricky = "/*\n(function () {\n*/\n(function () {\n  A.x = 1;\n})();\n/*\n})();\n*/\n";
    const out = convert("a.js", tricky);
    assert.match(out, /export function install\(A: Dict\): void \{\n {2}A\.x = 1;\n\}\n$/);
  });
  it("rejects async and generator wrappers", () => {
    assert.throws(() => convert("a.js", "(async function () {\n  await 1;\n})();\n"), /code outside the one wrapper/);
    assert.throws(() => convert("a.js", "(function* () {\n  yield 1;\n})();\n"), /code outside the one wrapper/);
  });
  it("rejects a leftover reference to window.Athlesite and a missing wrapper", () => {
    assert.throws(() => convert("a.js", "(function () {\n  window.Athlesite.zzz = 1;\n})();\n"), /window\.Athlesite/);
    assert.throws(() => convert("a.js", "var a = 1;\n"), /code outside the one wrapper/);
  });
});

describe("the snapshot pin", async () => {
  const pin = JSON.parse(readFileSync(join(scripts, "snapshot-pin.json"), "utf8"));
  const { snapshotProblems } = await load("snapshot-pin.mjs");

  it("names the approved tag and commit and pins every source file", () => {
    assert.equal(pin.tag, "design-v1.13");
    assert.equal(pin.tagObject, "bdb3fdc29ac1dff1f35edff04acea404be294e7b");
    assert.equal(pin.commit, "610e0493fbf671fe4f1bb4e45ef2033171115472");
    assert.match(pin.designReferenceTree, /^[0-9a-f]{40}$/);
    for (const needed of ["studio-v1/src/render.js", "studio-v1/src/highlight-url.js", "studio-v1/src/qr.js", "studio-v1/src/site/base.css", "studio-v1/src/site/site.js", "studio-v1/src/studio/studio.css", "studio-v1/examples/examples.js"]) {
      assert.match(pin.files[needed] ?? "", /^[0-9a-f]{64}$/, needed);
    }
  });

  it("the committed static assets are exactly the pinned site files, with no snapshot folder needed", async () => {
    const { pinnedUnder, localSha } = await load("snapshot-pin.mjs");
    const approved = pinnedUnder("studio-v1/src/site/");
    const dir = join(repo, "public", "app", "page", "src", "site");
    const local = Object.fromEntries(readdirSync(dir).filter((f) => /\.(css|js)$/.test(f)).map((f) => [f, localSha(join(dir, f))]));
    assert.deepEqual(local, approved);
  });

  it("a folder that does not exist is not the snapshot", () => {
    assert.deepEqual(snapshotProblems(join(tmpdir(), "no-such-snapshot-folder")).length, 1);
  });

  const maybe = haveSnapshot ? it : it.skip;
  maybe("the real extract is exactly the pinned snapshot", () => {
    assert.deepEqual(snapshotProblems(real), []);
  });

  const copy = () => {
    const dir = mkdtempSync(join(tmpdir(), "snapshot-"));
    cpSync(join(real, "studio-v1"), join(dir, "studio-v1"), { recursive: true });
    return dir;
  };

  maybe("a modified, missing, or extra file is reported", () => {
    const dir = copy();
    try {
      appendFileSync(join(dir, "studio-v1", "src", "render.js"), "\n// tampered\n");
      rmSync(join(dir, "studio-v1", "src", "qr.js"));
      writeFileSync(join(dir, "studio-v1", "src", "extra.js"), "x");
      const problems: string[] = snapshotProblems(dir);
      assert.ok(problems.includes("modified: studio-v1/src/render.js"));
      assert.ok(problems.includes("missing: studio-v1/src/qr.js"));
      assert.ok(problems.includes("unexpected: studio-v1/src/extra.js"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  maybe("a symbolic link anywhere in the tree is refused", (t) => {
    const dir = copy();
    try {
      const aside = join(dir, "aside.js");
      writeFileSync(aside, readFileSync(join(dir, "studio-v1", "src", "qr.js"), "utf8"));
      rmSync(join(dir, "studio-v1", "src", "qr.js"));
      try { symlinkSync(aside, join(dir, "studio-v1", "src", "qr.js")); } catch { t.skip("this machine does not allow symbolic links"); return; }
      assert.ok(snapshotProblems(dir).some((m: string) => /symbolic link/.test(m)));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  maybe("line endings alone do not count as a modification", () => {
    const dir = copy();
    try {
      const p = join(dir, "studio-v1", "src", "render.js");
      writeFileSync(p, readFileSync(p, "utf8").replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
      assert.deepEqual(snapshotProblems(dir), []);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  const older = resolve(repo, "..", "athlesite-design-ref", "design-reference");
  (existsSync(join(older, "studio-v1", "src")) ? it : it.skip)("the older approved snapshot (v1.2) is refused", () => {
    assert.ok(snapshotProblems(older).length > 0);
  });

  maybe("every script refuses a modified snapshot before reading or writing anything", () => {
    const dir = copy();
    try {
      appendFileSync(join(dir, "studio-v1", "src", "render.js"), "\n// tampered\n");
      const before = readFileSync(join(repo, "src", "lib", "studio-render", "ported", "render.ts"), "utf8");
      for (const script of ["port-from-snapshot.mjs", "golden.mjs", "scope-studio-css.mjs", "static-manifest.mjs"]) {
        for (const args of [["--check"], []]) {
          const run = spawnSync(process.execPath, [join(scripts, script), ...args], { env: { ...process.env, DESIGN_ROOT: dir }, encoding: "utf8" });
          // scope/static only read files that were not touched; the pin is over the whole snapshot, so all four refuse
          assert.equal(run.status, 1, `${script} ${args.join(" ")}: ${run.stdout}${run.stderr}`);
          assert.match(run.stderr, /not the approved snapshot/, script);
        }
      }
      assert.equal(readFileSync(join(repo, "src", "lib", "studio-render", "ported", "render.ts"), "utf8"), before, "nothing was written");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  maybe("a wrong folder given as DESIGN_ROOT fails the checks", () => {
    const run = spawnSync(process.execPath, [join(scripts, "port-from-snapshot.mjs"), "--check"], { env: { ...process.env, DESIGN_ROOT: join(tmpdir(), "nowhere") }, encoding: "utf8" });
    assert.equal(run.status, 1);
  });
});
