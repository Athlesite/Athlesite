import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { GET as getAsset } from "@/app/(dev)/studio-lab/assets/[...path]/route";
import { GET as getStatic } from "@/app/(dev)/studio-lab/src/site/[file]/route";
import StudioLabPage from "@/app/(dev)/studio-lab/page";
import { assertDevelopment, isDevelopment } from "@/dev/studio-lab/dev-guard";
import { isInsideRoot, serveAsset, serveStatic } from "@/dev/studio-lab/handlers";
import { loadExamples } from "@/dev/studio-lab/examples";
import { buildLabPage, hrefFor, parseState } from "@/dev/studio-lab/state";
import { LOOK_IDS } from "@/lib/studio-render/index";

const examples = await loadExamples();
const ATHLETE_SLUGS = Object.keys(examples);
const original = process.env.NODE_ENV;
const setEnv = (v: string | undefined) => {
  if (v === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
  else (process.env as Record<string, string | undefined>).NODE_ENV = v;
};
afterEach(() => setEnv(original));

describe("development-only gate", () => {
  it("is open only when NODE_ENV is exactly development", () => {
    for (const [env, open] of [["development", true], ["production", false], ["test", false], [undefined, false], ["Development", false], ["", false]] as const) {
      setEnv(env);
      assert.equal(isDevelopment(), open, String(env));
      if (open) assert.doesNotThrow(() => assertDevelopment());
      else assert.throws(() => assertDevelopment(), /notFound/);
    }
  });

  it("in production the page and both file routes refuse before doing anything", async () => {
    setEnv("production");
    await assert.rejects(() => StudioLabPage({ searchParams: Promise.resolve({}) }), /notFound/);
    await assert.rejects(() => getStatic(new Request("http://localhost/x"), { params: Promise.resolve({ file: "site.js" }) }), /notFound/);
    await assert.rejects(() => getAsset(new Request("http://localhost/x"), { params: Promise.resolve({ path: ["img", "a.jpg"] }) }), /notFound/);
  });

  it("the example athletes are not loaded at all in production", async () => {
    setEnv("production");
    assert.deepEqual(await loadExamples(), {});
    setEnv("development");
    assert.equal(Object.keys(await loadExamples()).length, 15);
  });

  it("the file routes answer only plain local hosts", async () => {
    setEnv("development");
    const root = mkdtempSync(join(tmpdir(), "studio-lab-hostroot-"));
    mkdirSync(join(root, "img"), { recursive: true });
    writeFileSync(join(root, "img", "a.jpg"), "bytes");
    process.env.STUDIO_LAB_ASSET_ROOT = root;
    const ask = (host: string) => getStatic(new Request("http://x/", { headers: { host } }), { params: Promise.resolve({ file: "site.js" }) });
    assert.equal((await ask("localhost:3000")).status, 200);
    assert.equal((await ask("127.0.0.1:3000")).status, 200);
    for (const bad of ["192.168.1.20:3000", "evil.example", "localhost.evil.example", "localhost@evil", ""]) assert.equal((await ask(bad)).status, 404, bad);
    const getA = (host: string) => getAsset(new Request("http://x/", { headers: { host } }), { params: Promise.resolve({ path: ["img", "a.jpg"] }) });
    try {
      assert.equal((await getA("localhost:3000")).status, 200, "the fixture is served to a local host");
      assert.equal((await getA("10.0.0.5:3000")).status, 404, "and refused to any other");
    } finally {
      delete process.env.STUDIO_LAB_ASSET_ROOT;
    }
  });

  it("in development the static route serves the approved files", async () => {
    setEnv("development");
    const res = await getStatic(new Request("http://localhost/x", { headers: { host: "localhost:3000" } }), { params: Promise.resolve({ file: "site.js" }) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /javascript/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  });
});

describe("approved look files", () => {
  it("match the committed manifest (and the approved snapshot when present), ignoring line endings", () => {
    execFileSync(process.execPath, ["scripts/studio-lab/static-manifest.mjs", "--check"], { cwd: process.cwd(), stdio: "pipe" });
  });
});

describe("file serving", () => {
  it("serves only the eight approved names", () => {
    for (const f of ["base.css", "cinematic.css", "editorial.css", "highlight.css", "portrait.css", "prospect.css", "showcase.css", "site.js"]) {
      assert.equal(serveStatic(f).status, 200, f);
    }
    for (const f of ["../site.js", "..%2fsite.js", "static-manifest.json", "site.js ", "SITE.JS", "__proto__", "constructor", "toString", ""]) {
      assert.equal(serveStatic(f).status, 404, JSON.stringify(f));
    }
  });

  it("serves photos only inside the root, by allow-listed type, and refuses traversal", () => {
    const root = mkdtempSync(join(tmpdir(), "studio-lab-assets-"));
    mkdirSync(join(root, "img", "examples"), { recursive: true });
    writeFileSync(join(root, "img", "examples", "a.jpg"), "jpg-bytes");
    writeFileSync(join(root, "img", "note.txt"), "text");
    writeFileSync(join(root, "img", "x.svg"), "<svg/>");
    writeFileSync(join(tmpdir(), "studio-lab-secret.jpg"), "secret");
    assert.equal(serveAsset(["img", "examples", "a.jpg"], root).status, 200);
    assert.equal(serveAsset(["img", "examples", "a.jpg"], root).headers.get("content-type"), "image/jpeg");
    for (const bad of [
      ["img", "..", "..", "studio-lab-secret.jpg"], ["..", "studio-lab-secret.jpg"], ["img", "note.txt"], ["img", "x.svg"],
      ["img", "missing.jpg"], ["img", "examples"], ["img", "examples", "a.jpg%00.png"], ["img", "a\\b.jpg"], ["img", "", "a.jpg"], ["C:", "x.jpg"],
    ]) assert.equal(serveAsset(bad, root).status, 404, JSON.stringify(bad));
  });
});

describe("links and junctions cannot lead out of the root", () => {
  const link = (target: string, path: string, type: "file" | "junction"): boolean => {
    try {
      symlinkSync(target, path, type);
      return true;
    } catch {
      return false; // creating links can need a privilege on Windows
    }
  };

  it("a linked folder, a linked photo and a linked static file are all refused", (t) => {
    const outside = mkdtempSync(join(tmpdir(), "studio-lab-outside-"));
    writeFileSync(join(outside, "secret.jpg"), "secret");
    writeFileSync(join(outside, "site.js"), "secret js");
    const root = mkdtempSync(join(tmpdir(), "studio-lab-root-"));
    mkdirSync(join(root, "img"), { recursive: true });
    let tried = 0;
    if (link(outside, join(root, "img", "dir"), "junction")) {
      tried++;
      assert.equal(serveAsset(["img", "dir", "secret.jpg"], root).status, 404, "linked folder");
    }
    if (link(join(outside, "secret.jpg"), join(root, "img", "photo.jpg"), "file")) {
      tried++;
      assert.equal(serveAsset(["img", "photo.jpg"], root).status, 404, "linked photo");
    }
    const staticDir = mkdtempSync(join(tmpdir(), "studio-lab-static-"));
    if (link(join(outside, "site.js"), join(staticDir, "site.js"), "file")) {
      tried++;
      assert.equal(serveStatic("site.js", staticDir).status, 404, "linked static file");
    }
    if (tried < 3) t.diagnostic(tried + " of 3 link kinds could be created on this machine");
    assert.ok(tried > 0, "at least one kind of link could be made");
  });
});

describe("preview state", () => {
  it("only accepts values from fixed lists", () => {
    const s = parseState({ athlete: "../../etc/passwd", look: "<script>", device: "tablet", view: "x", opening: "yes", fonts: "evil" }, ATHLETE_SLUGS);
    assert.equal(s.athlete, ATHLETE_SLUGS[0]);
    assert.equal(s.look, "own");
    assert.equal(s.device, "desktop");
    assert.equal(s.view, "full");
    assert.equal(s.opening, false);
    assert.equal(s.fonts, "fallback");
  });

  it("round-trips through its own address", () => {
    const s = parseState({ athlete: ATHLETE_SLUGS[3], look: "portrait", device: "phone", view: "public", opening: "on", fonts: "google" }, ATHLETE_SLUGS);
    const q = Object.fromEntries(new URL("http://x" + hrefFor(s)).searchParams);
    assert.deepEqual(parseState(q, ATHLETE_SLUGS), s);
  });

  it("builds a document for every athlete, look, device-independent, in both views", () => {
    let n = 0;
    for (const athlete of ATHLETE_SLUGS) for (const look of LOOK_IDS) for (const view of ["full", "public"]) {
      const page = buildLabPage({ athlete, look, view }, "http://localhost:3000", examples);
      assert.ok(page.srcDoc!.includes('<body class="look-' + look));
      assert.deepEqual(page.changes, [], athlete + "/" + look + "/" + view);
      n++;
    }
    assert.equal(n, 150);
  });
});

describe("refused input", () => {
  it("a profile that is too large is refused by the page builder, with no document at all", () => {
    const huge = { x: { data: { slug: "x", junk: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ["k" + i, 1])) }, design: {} } };
    const page = buildLabPage({ athlete: "x" }, "http://localhost:3000", huge);
    assert.equal(page.rejected, true);
    assert.equal(page.srcDoc, null);
  });
});

describe("root boundary", () => {
  it("compares real paths exactly: no case folding, no sibling prefix, no root itself", () => {
    assert.equal(isInsideRoot("C:\\Root", "C:\\Root\\img\\a.jpg", "\\"), true);
    assert.equal(isInsideRoot("C:\\Root\\", "C:\\Root\\a.jpg", "\\"), true);
    assert.equal(isInsideRoot("C:\\Root", "C:\\root\\a.jpg", "\\"), false, "a differently-cased folder is a different folder");
    assert.equal(isInsideRoot("C:\\Root", "C:\\Root2\\a.jpg", "\\"), false, "a sibling that starts with the same text");
    assert.equal(isInsideRoot("C:\\Root", "C:\\Root", "\\"), false);
    assert.equal(isInsideRoot("C:\\Root", "C:\\Root\\", "\\"), false);
    assert.equal(isInsideRoot("/a/b", "/a/b/c", "/"), true);
    assert.equal(isInsideRoot("/a/b", "/a/bc/d", "/"), false);
    assert.equal(isInsideRoot("/", "/etc", "/"), true);
  });
});

describe("photo types", () => {
  it("a link to an in-root file with a disallowed or inherited extension is not served", (t) => {
    const root = mkdtempSync(join(tmpdir(), "studio-lab-ext-"));
    mkdirSync(join(root, "img"), { recursive: true });
    writeFileSync(join(root, "img", "target.constructor"), "x");
    writeFileSync(join(root, "img", "target.txt"), "x");
    const link = (to: string, name: string) => {
      try { symlinkSync(join(root, "img", to), join(root, "img", name), "file"); return true; } catch { return false; }
    };
    let made = 0;
    if (link("target.constructor", "alias1.jpg")) { made++; assert.equal(serveAsset(["img", "alias1.jpg"], root).status, 404); }
    if (link("target.txt", "alias2.jpg")) { made++; assert.equal(serveAsset(["img", "alias2.jpg"], root).status, 404); }
    if (made === 0) t.skip("file links cannot be created on this machine (they need a privilege on Windows); this runs on Linux CI");
  });
});
