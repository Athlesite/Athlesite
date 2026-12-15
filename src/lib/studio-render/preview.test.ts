import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { constrainProfile, cleanText, isAllowedImagePath, LIMITS } from "@/lib/studio-render/constrain";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import {
  LINK_GUARD,
  buildPolicy,
  isValidOrigin,
  scriptHash,
  toPreviewDocument,
} from "@/lib/studio-render/preview-document";
import {
  LOOK_IDS,
  normalizeStudioProfile,
  publicStudioView,
  renderStudioPage,
  withLook,
  type StudioPageProfile,
} from "@/lib/studio-render/index";

const ORIGIN = "http://localhost:3000";
const BASE = ORIGIN + "/studio-lab/";
const c = (n: number) => String.fromCharCode(n);
const RLO = c(0x202e); // right-to-left override
const ZWSP = c(0x200b);
const TAG_A = String.fromCodePoint(0xe0041);

function page(profile: StudioPageProfile, intro: "never" | "always" = "never", fonts: "fallback" | "google" = "fallback") {
  const { value } = constrainProfile(profile);
  return toPreviewDocument(renderStudioPage(normalizeStudioProfile(value), { base: BASE, intro }), { origin: ORIGIN, fonts });
}

const slugs = Object.keys(EXAMPLES);

/** Attribute names of every real tag, read the way a browser would (quoted values skipped). */
function attributeNames(doc: string): string[] {
  const names: string[] = [];
  const tag = /<([a-zA-Z][^\s/>]*)((?:\s+[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*\/?>/g;
  for (const t of doc.matchAll(tag)) for (const a of t[2].matchAll(/\s+([^\s=/>"']+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?/g)) names.push(a[1].toLowerCase());
  return names;
}

describe("preview document: containment for all 15 athletes x 5 looks", () => {
  it("every page has the policy first, only expected scripts, and no inline handlers", () => {
    let n = 0;
    for (const slug of slugs) {
      for (const look of LOOK_IDS) {
        for (const intro of ["never", "always"] as const) {
          const doc = page(withLook(EXAMPLES[slug], look), intro);
          n++;
          const label = slug + "/" + look + "/" + intro;
          assert.ok(
            doc.startsWith('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"'),
            label + ": policy is not the first thing in the page",
          );
          assert.ok(!attributeNames(doc).some((a) => a.startsWith("on")), label + ": inline event handler attribute");
          assert.ok(!/javascript:/i.test(doc), label + ": javascript: address");
          assert.ok(!/<(iframe|object|embed|form|meta http-equiv="refresh")/i.test(doc), label + ": embedding or form element");
          const scripts = [...doc.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
          const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(doc)![1].replace(/&quot;/g, '"');
          for (const [, attrs, body] of scripts) {
            if (attrs.trim()) {
              assert.equal(attrs.trim(), 'src="src/site/site.js"', label + ": unexpected script src");
            } else {
              assert.ok(policy.includes(scriptHash(body)), label + ": an inline script is not covered by its hash");
            }
          }
          assert.ok(scripts.filter(([, a]) => !a.trim()).length <= 2, label + ": more inline scripts than the guard and the opening");
          assert.ok(doc.includes(LINK_GUARD), label + ": link guard missing");
          assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(doc), label + ": a font host is referenced in fallback mode");
          assert.ok(!/fonts\.(googleapis|gstatic)\.com/.test(policy), label + ": a font host is allowed in fallback mode");
        }
      }
    }
    assert.equal(n, 150);
  });

  it("the page can load nothing from outside its own address, and cannot connect, frame or submit", () => {
    const policy = buildPolicy(ORIGIN, [], "fallback");
    for (const d of ["default-src 'none'", "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "form-action 'none'", "worker-src 'none'", "media-src 'none'"]) {
      assert.ok(policy.includes(d), d);
    }
    assert.ok(policy.includes("base-uri " + BASE));
    assert.ok(!/\*/.test(policy));
    assert.ok(!/https?:\/\/(?!localhost:3000)/.test(policy), "only the preview's own address appears");
  });

  it("fonts=google allows exactly the two Google hosts and keeps the font links", () => {
    const doc = page(EXAMPLES[slugs[0]], "never", "google");
    assert.ok(doc.includes("https://fonts.googleapis.com/css2"));
    const policy = buildPolicy(ORIGIN, [], "google");
    assert.ok(policy.includes("style-src 'unsafe-inline' " + BASE + " https://fonts.googleapis.com"));
    assert.ok(policy.includes("font-src " + BASE + " https://fonts.gstatic.com"));
  });

  it("only a plain http(s) origin is accepted", () => {
    assert.ok(isValidOrigin("http://localhost:3000"));
    assert.ok(isValidOrigin("https://example.test"));
    for (const bad of ["javascript:alert(1)", "http://a/b", 'http://x"onload=1', "http://a b", "//evil", "http://", "ftp://x", "http://a..b/x", ""]) {
      assert.equal(isValidOrigin(bad), false, bad);
      assert.throws(() => toPreviewDocument("<meta charset=\"utf-8\">", { origin: bad }));
    }
  });

  it("an inline script that is not the renderer's own opening script gets no hash", () => {
    const evil = '<!doctype html><html lang="en"><head><meta charset="utf-8"><script>alert(1)</script></head><body><script>alert(2)</script></body></html>';
    const doc = toPreviewDocument(evil, { origin: ORIGIN });
    const policy = /content="([^"]*)"/.exec(doc)![1];
    assert.ok(!policy.includes(scriptHash("alert(1)")));
    assert.ok(!policy.includes(scriptHash("alert(2)")));
  });

  it("the opening script is pinned whole: any change to its body, or markup ahead of the policy, gets nothing", () => {
    const base = renderStudioPage(normalizeStudioProfile(EXAMPLES[slugs[0]]), { base: BASE, intro: "always" });
    const intro = /<script>(\(function\(\)\{var m=[\s\S]*?)<\/script>/.exec(base)![1];
    const ok = toPreviewDocument(base, { origin: ORIGIN });
    assert.ok(/content="([^"]*)"/.exec(ok)![1].includes(scriptHash(intro)), "the real opening script is allowed");
    const changed = intro.replace("d.classList.add('intro-running')", "fetch('//evil.test');d.classList.add('intro-running')");
    assert.notEqual(changed, intro);
    const bad = toPreviewDocument(base.replace(intro, changed), { origin: ORIGIN });
    assert.ok(!/content="([^"]*)"/.exec(bad)![1].includes(scriptHash(changed)), "an edited opening script gets no hash");
    assert.throws(() => toPreviewDocument("<script>alert(1)</script>" + base, { origin: ORIGIN }));
    assert.throws(() => toPreviewDocument(base.replace('<meta charset="utf-8">', '<img src=x><meta charset="utf-8">'), { origin: ORIGIN }));
  });

  it("the opening script's key accepts only exact JSON string text, and a font link ahead of the prologue is refused", () => {
    const base = renderStudioPage(normalizeStudioProfile(EXAMPLES[slugs[0]]), { base: BASE, intro: "always" });
    const intro = /<script>(\(function\(\)\{var m=[\s\S]*?)<\/script>/.exec(base)![1];
    const policyOf = (html: string) => /content="([^"]*)"/.exec(toPreviewDocument(html, { origin: ORIGIN }))![1];
    const withKey = (key: string) => intro.replace(/k="athlesite-intro-[^"]*"/, "k=" + key);
    for (const good of ['"athlesite-intro-a\\u003cb"', '"athlesite-intro-a\\"b"', '"athlesite-intro-\\\\x"']) {
      const s = withKey(good);
      assert.ok(policyOf(base.replace(intro, s)).includes(scriptHash(s)), good);
    }
    for (const bad of ['"athlesite-intro-a\\xb"', '"athlesite-intro-a\\0"', '"athlesite-intro-a' + "\n" + 'b"']) {
      const s = withKey(bad);
      assert.ok(!policyOf(base.replace(intro, s)).includes(scriptHash(s)), bad);
    }
    const font = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">';
    assert.throws(() => toPreviewDocument(font + base, { origin: ORIGIN }));
  });

  it("the link guard text is fixed and hashed as written", () => {
    const hash = "sha256-" + createHash("sha256").update(LINK_GUARD, "utf8").digest("base64");
    assert.ok(buildPolicy(ORIGIN, [], "fallback").includes("'" + hash + "'"));
  });
});

describe("constrain: hostile and malformed input", () => {
  it("removes hidden direction and tag characters, keeps joiners used by real scripts", () => {
    assert.equal(cleanText("a" + RLO + "b" + ZWSP + "c" + TAG_A), "abc");
    assert.equal(cleanText("a" + c(0x200d) + "b" + c(0x200c) + "c"), "a" + c(0x200d) + "b" + c(0x200c) + "c");
    assert.equal(cleanText("line one\nline two\ttab"), "line one\nline two\ttab");
    assert.equal(cleanText("a" + c(0) + c(7) + c(0x85) + "b"), "ab");
  });

  it("approves only relative photo paths inside the page's own folder", () => {
    assert.ok(isAllowedImagePath("assets/img/examples/a-b_1.jpg"));
    for (const bad of [
      "data:image/svg+xml,<svg onload=alert(1)>", "https://evil.test/a.jpg", "//evil.test/a.jpg", "javascript:alert(1)",
      "assets/img/../../secret.jpg", "assets/img/a.svg", "/assets/img/a.jpg", "assets\\img\\a.jpg", "assets/img/a.jpg?x=1", "blob:abc", "assets/img/",
    ]) assert.equal(isAllowedImagePath(bad), false, bad);
  });

  it("an approved example passes through unchanged, so hardening changes nothing for the approved data", () => {
    for (const slug of slugs) {
      const { value, changes } = constrainProfile(EXAMPLES[slug]);
      assert.deepEqual(changes, [], slug);
      assert.deepEqual(value, EXAMPLES[slug], slug);
    }
  });

  it("does not mutate its input", () => {
    const input = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    input.data.bio = "x" + RLO + "y";
    const copy = JSON.parse(JSON.stringify(input));
    constrainProfile(input);
    assert.deepEqual(input, copy);
  });

  it("cuts long lists, deep nesting and long text, and reports each change", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.gallery = Array.from({ length: 100 }, (_, i) => ({ src: "assets/img/examples/x" + i + ".jpg", alt: "a", caption: "" }));
    p.data.bio = "z".repeat(20000);
    p.data.deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    const { value, changes } = constrainProfile(p);
    assert.equal(value.data.gallery.length, LIMITS.arrays.gallery);
    assert.equal(value.data.bio.length, LIMITS.string);
    assert.ok(changes.some((x) => x.path === "$.data.gallery"));
    assert.ok(changes.some((x) => x.path === "$.data.bio"));
    assert.ok(changes.some((x) => /deeply/.test(x.reason)));
  });

  it("drops prototype keys, functions, symbols and non-finite numbers", () => {
    const p = JSON.parse('{"data":{"__proto__":{"polluted":true},"constructor":{"x":1},"slug":"abc"},"design":{}}');
    p.data.fn = () => 1;
    p.data.sym = Symbol("s");
    p.data.nan = NaN;
    p.data.inf = Infinity;
    const { value } = constrainProfile(p);
    assert.equal(Object.prototype.hasOwnProperty.call(value.data, "__proto__"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(value.data, "constructor"), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(value.data.fn, undefined);
    assert.equal(value.data.sym, undefined);
    assert.equal(value.data.nan, null);
    assert.equal(value.data.inf, null);
  });

  it("removes unsafe links and images; keeps good ones", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.highlightLinks = [
      { label: "ok", url: "https://example.com/watch" },
      { label: "bad1", url: "javascript:alert(1)" },
      { label: "bad2", url: "data:text/html,<script>alert(1)</script>" },
      { label: "bad3", url: "http://example.com" },
      { label: "bad4", url: "https://example.com/a" + ZWSP + "b" },
      { label: "blank", url: "" },
    ];
    p.data.heroPhotoUrl = "https://evil.test/x.jpg";
    const { value, changes } = constrainProfile(p);
    assert.deepEqual(value.data.highlightLinks.map((l: { url: string }) => l.url), ["https://example.com/watch", "", "", "", "", ""]);
    assert.equal(value.data.heroPhotoUrl, "");
    assert.ok(changes.length >= 5);
  });
});

describe("hostile profile through the whole pipeline", () => {
  const hostile = (): StudioPageProfile => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    const xss = '<script>window.top.__pwned=1</script>"><img src=x onerror=alert(1)><svg onload=alert(1)>';
    for (const k of ["firstName", "lastName", "position", "schoolOrTeam", "tagline", "bio", "city", "heroPhotoAlt"]) p.data[k] = xss + RLO + k;
    p.data.stats = [{ label: xss, value: xss, context: xss }];
    p.data.milestones = [{ year: xss, title: xss, detail: xss }];
    p.data.gallery = [{ src: "data:image/svg+xml,<svg onload=alert(1)>", alt: xss, caption: xss }];
    p.data.highlightLinks = [{ label: xss, url: "javascript:alert(1)" }];
    p.data.custom = { title: xss, body: xss };
    p.data.slug = "x" + RLO + "<script>";
    p.design = { look: "highlight", palette: '"><script>alert(1)</script>', type: "</style><script>alert(1)</script>", layout: { cover: "number" } };
    return p;
  };

  for (const look of LOOK_IDS) {
    it("cannot make script, handler, or embedded markup in " + look, () => {
      const doc = page(withLook(hostile(), look), "always");
      assert.ok(!/<script>[^<]*(__pwned|alert)/.test(doc), "injected script text");
      assert.ok(!attributeNames(doc).some((a) => a.startsWith("on")), "an event handler attribute exists");
      assert.ok(!doc.includes(RLO));
      assert.ok(!/javascript:/i.test(doc));
      assert.ok(!/src="data:/i.test(doc));
      const scripts = [...doc.matchAll(/<script([^>]*)>/g)].map((m) => m[1].trim());
      assert.ok(scripts.every((a) => a === "" || a === 'src="src/site/site.js"'), JSON.stringify(scripts));
    });
  }

  it("a hostile palette, type and look name survive no further than the policy allows", () => {
    const p = hostile();
    p.design = { look: "constructor", palette: "toString", type: "__proto__", layout: { cover: "number" }, shade: "hasOwnProperty" };
    assert.doesNotThrow(() => page(p));
    const q = hostile();
    q.design = { look: "highlight", palette: '"><script>alert(1)</script>', type: "</style><script>alert(1)</script>", layout: { cover: "number" } };
    const doc = page(q, "always");
    assert.ok(!/<script>[^<]*alert/.test(doc));
    assert.ok(!doc.includes("</style><script>"));
  });

  it("film posters follow the same image rule as photos", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.highlightLinks = [
      { label: "a", url: "https://example.com/a", poster: "https://evil.test/p.jpg" },
      { label: "b", url: "https://example.com/b", poster: "data:image/png;base64,AAAA" },
      { label: "c", url: "https://example.com/c", poster: "assets/img/examples/ok.jpg" },
    ];
    const { value, changes } = constrainProfile(p);
    assert.deepEqual(value.data.highlightLinks.map((l: { poster: string }) => l.poster), ["", "", "assets/img/examples/ok.jpg"]);
    assert.equal(changes.length, 2);
  });

  it("a pair that straddles the length limit, and a wide deep tree, cannot make rendering throw or run long", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.firstName = "a".repeat(LIMITS.string - 1) + String.fromCodePoint(0x1f600) + "tail";
    const wide = (d: number): unknown => (d === 0 ? 1 : Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["k" + i, wide(d - 1)])));
    p.data.junk = wide(5);
    p.design.layoutish = wide(4);
    const started = Date.now();
    const { value, changes } = constrainProfile(p);
    assert.doesNotThrow(() => toPreviewDocument(renderStudioPage(normalizeStudioProfile(value), { base: BASE, intro: "never" }), { origin: ORIGIN }));
    assert.ok(Date.now() - started < 3000, "bounded work");
    assert.ok(changes.some((x) => /too large/.test(x.reason)));
  });

  it("design choices are plain values, only inside the design subtree", () => {
    const p = JSON.parse('{"data":{"slug":"x","designer":"constructor"},"design":{"look":{"toString":"x"},"palette":["a"],"type":"constructor","layout":{"cover":"toString"}},"designer":"constructor"}');
    const { value } = constrainProfile(p);
    assert.equal(value.design.look, undefined);
    assert.equal(value.design.palette, undefined);
    assert.equal(value.design.type, "");
    assert.equal(value.design.layout.cover, "");
    assert.equal(value.designer, "constructor", "a key that only starts with design is left alone");
    assert.doesNotThrow(() => page(p));
  });

  it("calm and off motion pages, which the renderer opens differently, are accepted for every athlete and look", () => {
    for (const motion of ["calm", "off", "full"]) {
      for (const slug of slugs) for (const look of LOOK_IDS) {
        const p = withLook(JSON.parse(JSON.stringify(EXAMPLES[slug])), look);
        p.design.motion = motion;
        const doc = page(p, "always");
        assert.ok(doc.includes("<meta http-equiv=\"Content-Security-Policy\""), slug + "/" + look + "/" + motion);
        if (motion !== "full") assert.ok(doc.startsWith('<!doctype html><html lang="en" data-motion="' + motion + '">'));
      }
    }
  });

  it("an object where a link, image or design name should be text is refused, not coerced", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.highlightLinks = [{ label: "a", url: { toString: "x" }, poster: { toString: "x" } }, { label: "b", url: ["https://example.com/"], poster: 5 }];
    p.data.heroPhotoUrl = { a: 1 };
    p.design.hidden = ["stats", { toString: "x" }, 7, ["film"]];
    p.design.order = [{ a: 1 }, "film"];
    const { value, changes } = constrainProfile(p);
    assert.deepEqual(value.data.highlightLinks.map((l: { url: string; poster: string }) => [l.url, l.poster]), [["", ""], ["", ""]]);
    assert.equal(value.data.heroPhotoUrl, "");
    assert.deepEqual(value.design.hidden, ["stats"]);
    assert.deepEqual(value.design.order, ["film"]);
    assert.ok(changes.length >= 8);
    assert.doesNotThrow(() => page(p));
  });

  it("the design subtree is found by position, so a key called design.label is not mistaken for it", () => {
    const p = JSON.parse('{"data":{"slug":"x"},"design":{},"design.label":"constructor","design.look":"toString"}');
    const { value } = constrainProfile(p);
    assert.equal(value["design.label"], "constructor");
    assert.equal(value["design.look"], "toString");
  });

  it("a very long link is refused whole, never cut and then accepted", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.highlightLinks = [{ label: "a", url: "https://example.com/" + "a".repeat(LIMITS.link) + c(0x200b) + "tail" }];
    const { value, changes } = constrainProfile(p);
    assert.equal(value.data.highlightLinks[0].url, "");
    assert.ok(changes.some((x) => /too long/.test(x.reason)));
  });

  it("text cut at the limit is always well-formed", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.bio = "a".repeat(LIMITS.string - 1) + String.fromCodePoint(0x1f600);
    const { value } = constrainProfile(p);
    assert.equal(value.data.bio.isWellFormed(), true);
    assert.ok(value.data.bio.length <= LIMITS.string);
  });

  it("a label that is not text cannot reach the renderer's string handling, including in the film reel", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.highlightLinks = [
      { label: { trim: 1 }, url: "https://example.com/a" },
      { label: ["x"], url: "https://example.com/b" },
      { label: 7, url: "https://example.com/c" },
    ];
    p.data.stats = [{ label: {}, value: 16.4, context: null }];
    p.design.layout = { ...p.design.layout, film: "reel" };
    const { value } = constrainProfile(p);
    assert.deepEqual(value.data.highlightLinks.map((l: { label: string }) => l.label), ["", "", "7"]);
    assert.equal(value.data.stats[0].value, "16.4");
    for (const look of LOOK_IDS) assert.doesNotThrow(() => page(withLook(p, look)), look);
  });

  it("a profile that spends the whole input budget is refused, never half-read", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    const wide = (d: number): unknown => (d === 0 ? 1 : Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["k" + i, wide(d - 1)])));
    const data = { junk: wide(5), ...p.data };
    const { value, rejected, changes } = constrainProfile({ data, design: { ...p.design, hidden: ["stats"] } });
    assert.equal(rejected, true);
    assert.deepEqual(value, { data: {}, design: {} });
    assert.ok(changes.some((x) => /too large/.test(x.reason)));
    assert.equal(constrainProfile(p).rejected, false);
  });

  it("an object with too many keys refuses the whole profile instead of keeping the first ones", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.design = { ...Object.fromEntries(Array.from({ length: LIMITS.keysPerObject + 5 }, (_, i) => ["extra" + i, "x"])), ...p.design, hidden: ["stats"] };
    const { rejected, value } = constrainProfile(p);
    assert.equal(rejected, true);
    assert.deepEqual(value, { data: {}, design: {} });
  });

  it("photo position and zoom must be numbers", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.heroPhotoPositionX = { toString: "x" };
    p.data.heroPhotoZoom = ["a"];
    p.data.heroPhotoPositionY = "0.4";
    const { value } = constrainProfile(p);
    assert.equal(value.data.heroPhotoPositionX, undefined);
    assert.equal(value.data.heroPhotoZoom, undefined);
    assert.equal(value.data.heroPhotoPositionY, "0.4");
    assert.doesNotThrow(() => page(p));
  });

  it("a lone surrogate or an oversized profile cannot make rendering throw or run long", () => {
    const p = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    p.data.firstName = "A" + String.fromCharCode(0xd800) + "B";
    p.data.bio = "x".repeat(5_000_000);
    p.data.stats = Array.from({ length: 50000 }, (_, i) => ({ label: "l" + i, value: "v", context: "" }));
    const started = Date.now();
    assert.doesNotThrow(() => page(p));
    assert.ok(Date.now() - started < 3000, "bounded work");
  });

  it("the public view of a hostile profile is also contained", () => {
    const doc = page(publicStudioView(normalizeStudioProfile(hostile()), "minor"));
    assert.ok(!/<script>[^<]*alert/.test(doc));
  });

  it("garbage input does not throw", () => {
    for (const bad of [null, undefined, 5, "text", [], {}, { data: 5 }, { data: [], design: "x" }]) {
      const { value } = constrainProfile(bad as never);
      assert.doesNotThrow(() => toPreviewDocument(renderStudioPage(normalizeStudioProfile(value), { base: BASE, intro: "never" }), { origin: ORIGIN }));
    }
  });
});
