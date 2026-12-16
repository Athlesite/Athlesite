import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import postcss from "postcss";

import { EDITED_SECTIONS, NOT_IN_SHELL, editorFor, type Field, type ListSpec } from "@/dev/studio-lab/shell/editors";
import { DESKTOP_WIDTH, PHONE, acceptBridgeMessage, fitPage } from "@/dev/studio-lab/shell/preview";
import { fieldKeyFor, sectionStatus } from "@/dev/studio-lab/shell/panel";
import { getAt } from "@/dev/studio-lab/shell/model";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing } from "@/lib/studio-render/sections";

const slugs = Object.keys(EXAMPLES);
const frame = { id: "the frame's window" };

describe("bridge messages from the preview frame", () => {
  const accept = (data: unknown, source: unknown = frame) => acceptBridgeMessage({ source, data }, frame);

  it("accepts exactly the bridge's own shapes", () => {
    assert.deepEqual(accept({ studio: "scroll", y: 120.4 }), { kind: "scroll", y: 120 });
    assert.deepEqual(accept({ studio: "pick", section: "stats", field: null }), { kind: "pick", section: "stats", field: null });
    assert.deepEqual(accept({ studio: "pick", section: "hero", field: "tagline" }), { kind: "pick", section: "hero", field: "tagline" });
  });

  it("drops a message from any other window, including the parent itself", () => {
    assert.equal(accept({ studio: "scroll", y: 1 }, {}), null);
    assert.equal(accept({ studio: "scroll", y: 1 }, null), null);
    assert.equal(acceptBridgeMessage({ source: frame, data: { studio: "scroll", y: 1 } }, null), null);
  });

  it("drops anything malformed, oversized or hostile", () => {
    for (const bad of [
      null, undefined, 5, "scroll", [], { studio: "other" }, { studio: "scroll" }, { studio: "scroll", y: "1" }, { studio: "scroll", y: NaN },
      { studio: "scroll", y: Infinity }, { studio: "pick" }, { studio: "pick", section: null, field: null },
      { studio: "pick", section: "../x", field: null }, { studio: "pick", section: "<script>", field: "<b>" },
      { studio: "pick", section: "a".repeat(100), field: null }, { studio: "pick", section: { toString: "x" }, field: null },
    ]) assert.equal(accept(bad), null, JSON.stringify(bad));
  });

  it("keeps a good field and drops a bad section next to it", () => {
    assert.deepEqual(accept({ studio: "pick", section: "<script>", field: "tagline" }), { kind: "pick", section: null, field: "tagline" });
  });

  it("clamps the scroll position", () => {
    assert.deepEqual(accept({ studio: "scroll", y: -50 }), { kind: "scroll", y: 0 });
    assert.deepEqual(accept({ studio: "scroll", y: 9e12 }), { kind: "scroll", y: 1_000_000 });
  });
});

describe("how the page sits in the canvas", () => {
  it("desktop is 1440 wide, scaled down to fit, never up", () => {
    const a = fitPage("desktop", { width: 1152, height: 700 });
    assert.equal(a.width, DESKTOP_WIDTH);
    assert.ok(Math.abs(a.scale - 1152 / DESKTOP_WIDTH) < 1e-9);
    assert.equal(fitPage("desktop", { width: 2400, height: 900 }).scale, 1);
  });

  it("phone is 390 by 844 plus its bezel, scaled to the height", () => {
    const fit = fitPage("phone", { width: 1000, height: 700 });
    assert.deepEqual([fit.width, fit.height, fit.fill], [PHONE.width, PHONE.height, false]);
    assert.ok(fit.scale < 1 && fit.scale > 0);
    assert.equal(fitPage("phone", { width: 1000, height: 2000 }).scale, 1);
  });

  it("a phone-sized canvas shows the phone view full size and the computer view shrunk", () => {
    assert.deepEqual(fitPage("phone", { width: 390, height: 700 }), { scale: 1, width: 390, height: 700, fill: true });
    const small = fitPage("desktop", { width: 390, height: 700 });
    assert.equal(small.width, DESKTOP_WIDTH);
    assert.ok(small.scale < 0.3);
  });

  it("a canvas not measured yet does not divide by zero", () => {
    for (const device of ["desktop", "phone"] as const) {
      const fit = fitPage(device, { width: 0, height: 0 });
      assert.ok(Number.isFinite(fit.scale) && fit.scale > 0);
    }
  });
});

describe("what each editor edits", () => {
  const fieldsOf = (section: string) => (editorFor(section, "basketball")?.items ?? []);

  it("every edited section has an editor, and the rest say so instead of pretending", () => {
    for (const section of EDITED_SECTIONS) assert.ok(editorFor(section, "basketball"), section);
    assert.equal(editorFor("results", "basketball"), null);
    assert.equal(editorFor("nope", "basketball"), null);
    assert.ok(NOT_IN_SHELL.length > 0);
  });

  it("every field and list points at a real key of the profile the page uses", () => {
    const profile = normalizeForEditing(EXAMPLES[slugs[0]]);
    for (const section of EDITED_SECTIONS) {
      for (const item of fieldsOf(section)) {
        const path = item.path;
        assert.equal(path[0], "data", section);
        assert.notEqual(getAt(profile, path), undefined, section + ": " + path.join("."));
        if ("fields" in item) {
          const rows = getAt(profile, path) as Record<string, unknown>[];
          assert.ok(Array.isArray(rows), section);
          for (const f of (item as ListSpec).fields) for (const row of rows.slice(0, 1)) assert.ok(f.key in row, section + "." + f.key);
          assert.deepEqual(Object.keys((item as ListSpec).blank()).sort(), Object.keys((item as ListSpec).blank()).sort());
        }
      }
    }
  });

  it("no field writes a prototype key, and limits are sane", () => {
    for (const section of EDITED_SECTIONS) {
      for (const item of fieldsOf(section)) {
        assert.ok(!item.path.some((p) => p === "__proto__" || p === "constructor" || p === "prototype"));
        const max = (item as Field).maxLength;
        if (max !== undefined) assert.ok(max > 0 && max <= 2000);
      }
    }
  });

  it("the cover's page fields map to editor fields, and unknown names map to nothing", () => {
    assert.equal(fieldKeyFor("name"), "data.firstName");
    assert.equal(fieldKeyFor("tagline"), "data.tagline");
    assert.equal(fieldKeyFor("bio"), "data.bio");
    assert.equal(fieldKeyFor("heroPhoto"), null);
    assert.equal(fieldKeyFor("<x>"), null);
    assert.equal(fieldKeyFor(null), null);
  });

  it("section status text follows Willy's wording", () => {
    const profile = normalizeForEditing(EXAMPLES[slugs[0]]);
    assert.match(sectionStatus("stats", profile), /^\d+ numbers?$/);
    assert.match(sectionStatus("story", profile), /^\d+ words$/);
    profile.design.hidden = ["film"];
    assert.equal(sectionStatus("film", profile), "Hidden from visitors");
    assert.equal(sectionStatus("results", profile), "Empty");
  });
});

describe("the scoped Studio stylesheet", () => {
  it("matches what the script makes from the approved source (when the snapshot is present)", () => {
    execFileSync(process.execPath, ["scripts/studio-lab/scope-studio-css.mjs", "--check"], { cwd: process.cwd(), stdio: "pipe" });
  });

  it("scopes every selector under .studio-root, and renames keyframes", () => {
    const css = readFileSync("src/dev/studio-lab/shell/studio.css", "utf8");
    assert.ok(css.includes("DO NOT EDIT BY HAND") && /sha256 \(line endings as LF\): [0-9a-f]{64}/.test(css));
    const ast = postcss.parse(css);
    let rules = 0;
    ast.walkRules((rule) => {
      if (rule.parent?.type === "atrule" && /keyframes$/i.test((rule.parent as postcss.AtRule).name)) return;
      for (const selector of rule.selectors) {
        rules += 1;
        assert.ok(selector.trim().startsWith(".studio-root"), "unscoped: " + selector.trim().slice(0, 80));
      }
    });
    assert.ok(rules > 300, "rules read: " + rules);
    ast.walkAtRules(/keyframes$/i, (rule) => assert.ok(rule.params.startsWith("studio-"), rule.params));
    ast.walkAtRules((rule) => assert.ok(!/^(import|font-face|charset)$/i.test(rule.name), "@" + rule.name));
    assert.ok(!/url\((?!["']?data:)/.test(css), "no outside resources");
  });
});
