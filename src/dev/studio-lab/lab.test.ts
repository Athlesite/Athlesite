import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { GET as getAsset } from "@/app/(dev)/studio-lab/assets/[...path]/route";
import { GET as getStatic } from "@/app/(dev)/studio-lab/src/site/[file]/route";
import StudioLabPage from "@/app/(dev)/studio-lab/page";
import { assertDevelopment, isDevelopment } from "@/dev/studio-lab/dev-guard";
import { serveAsset, serveStatic } from "@/dev/studio-lab/handlers";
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

  it("in development the static route serves the approved files", async () => {
    setEnv("development");
    const res = await getStatic(new Request("http://localhost/x"), { params: Promise.resolve({ file: "site.js" }) });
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
      assert.ok(page.srcDoc.includes('<body class="look-' + look));
      assert.deepEqual(page.changes, [], athlete + "/" + look + "/" + view);
      n++;
    }
    assert.equal(n, 150);
  });
});
