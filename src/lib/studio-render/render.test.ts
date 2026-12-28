/** The renderer port against the approved reference renderer, by hash, for every example and look. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  LOOK_IDS,
  lookName,
  normalizeStudioProfile,
  publicStudioView,
  renderStudioPage,
  withLook,
  isLookId,
  type StudioPageProfile,
} from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

type Golden = {
  snapshot: string;
  previewOptions: { base: string; intro: "never" };
  looks: string[];
  counts: Record<string, number>;
  cases: Record<"look" | "saved" | "public" | "preview", Record<string, string>>;
};

const golden: Golden = JSON.parse(readFileSync("src/lib/studio-render/golden/reference-hashes.json", "utf8"));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const slugs = Object.keys(EXAMPLES).sort();
const saved = (slug: string): StudioPageProfile => normalizeStudioProfile(EXAMPLES[slug]);

describe("the golden set", () => {
  test("covers 18 examples x 5 looks in each of four ways (90 + 18 + 90 + 90)", () => {
    assert.equal(slugs.length, 18);
    assert.deepEqual(golden.looks, [...LOOK_IDS].sort());
    assert.deepEqual(golden.counts, { look: 90, saved: 18, public: 90, preview: 90 });
    assert.equal(golden.snapshot, "design-v1.13 (610e049)");
  });

  test("the example data in the repository is exactly the approved design's fictional athletes", () => {
    assert.deepEqual(Object.keys(golden.cases.saved).sort(), slugs);
  });
});

describe("the port equals the approved reference renderer", () => {
  test("every example in every look: 90 of 90 identical", () => {
    let matched = 0;
    for (const slug of slugs) {
      for (const look of LOOK_IDS) {
        const html = renderStudioPage(normalizeStudioProfile(withLook(saved(slug), look)));
        assert.equal(sha(html), golden.cases.look[`${slug}/${look}`], `${slug} / ${look}`);
        matched += 1;
      }
    }
    assert.equal(matched, 90);
  });

  test("every example exactly as the design saves it: 18 of 18 identical", () => {
    for (const slug of slugs) assert.equal(sha(renderStudioPage(saved(slug))), golden.cases.saved[slug], slug);
  });

  test("through the approved public view: 90 of 90 identical", () => {
    for (const slug of slugs) {
      for (const look of LOOK_IDS) {
        const profile = normalizeStudioProfile(withLook(saved(slug), look));
        assert.equal(sha(renderStudioPage(publicStudioView(profile, "adult"))), golden.cases.public[`${slug}/${look}`], `${slug} / ${look}`);
      }
    }
  });

  test("with the options the preview uses: 90 of 90 identical", () => {
    for (const slug of slugs) {
      for (const look of LOOK_IDS) {
        const profile = normalizeStudioProfile(withLook(saved(slug), look));
        assert.equal(sha(renderStudioPage(profile, golden.previewOptions)), golden.cases.preview[`${slug}/${look}`], `${slug} / ${look}`);
      }
    }
  });
});

describe("what the renderer is", () => {
  test("the same input gives the same output, and the input is not changed", () => {
    for (const look of LOOK_IDS) {
      const profile = normalizeStudioProfile(withLook(saved("aaliyah-grant"), look));
      const before = JSON.stringify(profile);
      const first = renderStudioPage(profile);
      assert.equal(renderStudioPage(profile), first);
      assert.equal(JSON.stringify(profile), before, look);
    }
  });

  test("importing and using it puts nothing on the global object", () => {
    renderStudioPage(saved("aaliyah-grant"));
    for (const name of ["Athlesite", "A", "window", "document"]) {
      assert.equal(name in globalThis, false, name);
    }
  });

  test("every page is one complete HTML document with its look's class", () => {
    for (const look of LOOK_IDS) {
      const html = renderStudioPage(normalizeStudioProfile(withLook(saved("aaliyah-grant"), look)));
      assert.match(html, /^<!doctype html><html lang="en"/);
      assert.match(html, new RegExp(`<body class="look-${look}[ "]`));
      assert.ok(html.trimEnd().endsWith("</html>"));
    }
  });

  test("the five looks have their names, and nothing else is a look", () => {
    assert.deepEqual(LOOK_IDS.map(lookName), ["Cinematic", "Editorial", "Highlight", "Portrait", "Prospect"]);
    assert.equal(isLookId("cinematic"), true);
    for (const bad of ["Cinematic", "", "x", null, undefined, 5, "__proto__"]) assert.equal(isLookId(bad), false);
  });

  test("the v1.2 settings are honoured: shade off and calm or off motion change the page", () => {
    const base = saved("jordan-bell");
    const off = structuredClone(base);
    (off.design.layout as Record<string, unknown>).shade = false;
    assert.notEqual(renderStudioPage(off), renderStudioPage(base));
    for (const motion of ["calm", "off"]) {
      const quiet = structuredClone(base);
      quiet.design.motion = motion;
      assert.match(renderStudioPage(quiet), new RegExp(`data-motion="${motion}"`));
    }
    assert.doesNotMatch(renderStudioPage(base), /data-motion=/);
  });
});

describe("provenance", () => {
  const root = process.env.DESIGN_ROOT ?? "../athlesite-design-ref-v1.13/design-reference";
  const present = existsSync(`${root}/studio-v1/src/render.js`);

  test("the committed port is exactly what the converter makes from the snapshot", { skip: !present && "the design snapshot is not beside this repository" }, () => {
    execFileSync(process.execPath, ["scripts/studio-lab/port-from-snapshot.mjs", "--check"], { env: { ...process.env, DESIGN_ROOT: root } });
  });

  test("the committed hashes are exactly what the reference renderer makes", { skip: !present && "the design snapshot is not beside this repository" }, () => {
    execFileSync(process.execPath, ["scripts/studio-lab/golden.mjs", "--check"], { env: { ...process.env, DESIGN_ROOT: root } });
  });

  test("every ported file names its source, the approved commit and a SHA-256", () => {
    for (const file of ["sports", "profile", "color", "render", "look-cinematic", "look-editorial", "look-highlight", "look-portrait", "look-prospect", "public-view", "mock-athletes"]) {
      const text = readFileSync(`src/lib/studio-render/ported/${file}.ts`, "utf8");
      assert.match(text, /design-v1\.13, commit 610e049/, file);
      assert.match(text, /sha256 : [0-9a-f]{64}/, file);
      assert.match(text, /DO NOT EDIT BY HAND/, file);
    }
  });
});
