import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { POST } from "@/app/(dev)/studio-lab/render/route";
import { handleRender, parseRenderQuery } from "@/dev/studio-lab/render-api";
import { RAW_LIMITS } from "@/lib/studio-render/raw-input";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { STUDIO_EDIT_CSS, scriptHash, studioBridge, toPreviewDocument } from "@/lib/studio-render/preview-document";
import { normalizeStudioProfile, renderStudioPage } from "@/lib/studio-render/index";

const ORIGIN = "http://localhost:3000";
const slugs = Object.keys(EXAMPLES);
const post = (body: string, query = "", headers: Record<string, string> = {}) =>
  new Request(ORIGIN + "/studio-lab/render" + query, { method: "POST", body, headers: { host: "localhost:3000", ...headers } });
const json = async (response: Response) => (await response.json()) as { srcDoc?: string; changes?: number; error?: string };

const original = process.env.NODE_ENV;
const setEnv = (v: string | undefined) => {
  if (v === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
  else (process.env as Record<string, string | undefined>).NODE_ENV = v;
};
afterEach(() => setEnv(original));

describe("the Studio bridge in the preview document", () => {
  it("is validated and carries only numbers, a flag and the checked origin", () => {
    const text = studioBridge(ORIGIN, true, 123.6);
    assert.ok(text.endsWith('("http://localhost:3000",124,true);'));
    assert.ok(studioBridge(ORIGIN, false, -5).endsWith(',0,false);'));
    assert.ok(studioBridge(ORIGIN, false, Infinity).endsWith(',0,false);'));
    assert.ok(studioBridge(ORIGIN, false, 9e15).endsWith(",1000000,false);"));
    for (const bad of ['http://x"onload=1', "javascript:alert(1)", "http://a/b", ""]) assert.throws(() => studioBridge(bad, true, 0));
    assert.ok(!/eval|Function\(|innerHTML|document\.write|location|fetch|XMLHttp|localStorage|cookie/.test(text), "no sink or capability in the bridge");
  });

  it("is hashed into the policy; edit CSS appears only in edit mode; scripts stay accounted for", () => {
    const profile = normalizeStudioProfile(EXAMPLES[slugs[0]]);
    const html = renderStudioPage(profile, { base: ORIGIN + "/studio-lab/", intro: "always", prompts: true });
    for (const edit of [true, false]) {
      const doc = toPreviewDocument(html, { origin: ORIGIN, studio: { edit, scrollY: 40 } });
      const policy = /content="([^"]*)"/.exec(doc)![1];
      assert.ok(policy.includes(scriptHash(studioBridge(ORIGIN, edit, 40))), "bridge hashed");
      assert.equal(doc.includes(STUDIO_EDIT_CSS), edit);
      const scripts = [...doc.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
      for (const [, attrs, body] of scripts) {
        if (attrs.trim()) assert.equal(attrs.trim(), 'src="src/site/site.js"');
        else assert.ok(policy.includes(scriptHash(body)), "an inline script without a hash");
      }
      assert.equal(scripts.filter(([, a]) => !a.trim()).length, 3, "opening, link guard, bridge");
      assert.ok(!/connect-src (?!'none')/.test(policy));
    }
  });

  it("without the option nothing is added (the U1 preview is unchanged)", () => {
    const html = renderStudioPage(normalizeStudioProfile(EXAMPLES[slugs[0]]), { base: ORIGIN + "/studio-lab/", intro: "never" });
    assert.ok(!toPreviewDocument(html, { origin: ORIGIN }).includes("postMessage"));
  });
});

describe("the render request", () => {
  it("renders every approved example, edit and visitor, within the limits", async () => {
    for (const slug of slugs) {
      for (const view of ["edit", "visitor"]) {
        const text = JSON.stringify(EXAMPLES[slug]);
        const body = await json(await handleRender(post(text, "?view=" + view), ORIGIN));
        assert.ok(typeof body.srcDoc === "string" && body.srcDoc.length > 2000, slug + "/" + view);
        assert.equal(body.changes, 0, "approved data passes the constraint untouched");
        if (view === "visitor") assert.ok(!body.srcDoc!.includes("studio-empty"), "no editor prompts for a visitor");
        assert.equal(body.srcDoc!.includes("[data-section]:not([data-section=nav]){cursor:pointer}"), view === "edit");
      }
    }
  });

  it("the opening, fonts and scroll options are read from fixed lists", () => {
    assert.deepEqual(parseRenderQuery(new URLSearchParams("view=visitor&opening=on&fonts=google&y=55.7")), { view: "visitor", opening: true, fonts: "google", scrollY: 56 });
    assert.deepEqual(parseRenderQuery(new URLSearchParams("view=<x>&opening=yes&fonts=evil&y=abc")), { view: "edit", opening: false, fonts: "fallback", scrollY: 0 });
    assert.equal(parseRenderQuery(new URLSearchParams("y=-9")).scrollY, 0);
    assert.equal(parseRenderQuery(new URLSearchParams("y=1e99")).scrollY, 1_000_000);
  });

  it("refuses the wrong method, a bad origin, and every malformed or oversized body with a fixed reason", async () => {
    assert.equal((await handleRender(new Request(ORIGIN + "/x", { method: "GET" }), ORIGIN)).status, 405);
    assert.equal((await handleRender(post("{}"), 'http://x"y')).status, 400);
    const cases: [string, number, string][] = [
      ["", 400, "not-json"], ["{", 400, "not-json"], ["[]", 400, "wrong-shape"], ['{"data":{}}', 400, "wrong-shape"],
      ["[".repeat(100), 413, "too-deep"], [" ".repeat(RAW_LIMITS.chars + 1), 413, "too-large"],
    ];
    for (const [body, status, error] of cases) {
      const response = await handleRender(post(body), ORIGIN);
      assert.equal(response.status, status, error);
      assert.deepEqual(await json(response), { error });
    }
    const huge = await handleRender(post("x".repeat(RAW_LIMITS.bytes + 10)), ORIGIN);
    assert.equal(huge.status, 413);
    const declared = await handleRender(post("{}", "", { "content-length": String(RAW_LIMITS.bytes + 1) }), ORIGIN);
    assert.equal(declared.status, 413);
  });

  it("a refusal never echoes the input", async () => {
    const secret = "SECRET-MARKER-12345";
    for (const body of [secret, `{"data":"${secret}","design":{}}`, "[" + secret]) {
      const response = await handleRender(post(body), ORIGIN);
      assert.ok(!JSON.stringify(await json(response)).includes(secret));
    }
  });

  it("hostile profile data cannot become script, a handler, an off-origin load or a message to the parent", async () => {
    const xss = '<script>top.__pwned=1</script>"><img src=x onerror=alert(1)>‮';
    const profile = JSON.parse(JSON.stringify(EXAMPLES[slugs[0]]));
    for (const k of ["firstName", "lastName", "tagline", "bio", "schoolOrTeam"]) profile.data[k] = xss;
    profile.data.stats = [{ label: xss, value: xss, context: xss }];
    profile.data.highlightLinks = [{ label: xss, url: "javascript:alert(1)", poster: "https://evil.test/p.jpg" }];
    profile.data.heroPhotoUrl = "data:image/svg+xml,<svg onload=alert(1)>";
    for (const view of ["edit", "visitor"]) {
      const body = await json(await handleRender(post(JSON.stringify(profile), "?view=" + view), ORIGIN));
      const doc = body.srcDoc!;
      assert.ok(!doc.includes("‮"));
      assert.ok(!/<script>[^<]*(__pwned|alert)/.test(doc));
      assert.ok(!/javascript:/i.test(doc));
      assert.ok(!/src="data:/i.test(doc));
      assert.ok(!doc.includes("evil.test"));
      assert.ok((body.changes ?? 0) >= 4);
      const inline = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      assert.equal(inline.filter((t) => t.includes("postMessage")).length, 1, "only the bridge posts messages");
    }
  });

  it("the page is not changed by a render: deterministic for the same input", async () => {
    const text = JSON.stringify(EXAMPLES[slugs[1]]);
    const a = await json(await handleRender(post(text), ORIGIN));
    const b = await json(await handleRender(post(text), ORIGIN));
    assert.equal(a.srcDoc, b.srcDoc);
  });
});

describe("the render route is development only and local only", () => {
  const ask = (host: string | null, origin: string | null = null, body = JSON.stringify(EXAMPLES[slugs[0]])) => {
    const headers: Record<string, string> = {};
    if (host !== null) headers.host = host;
    if (origin !== null) headers.origin = origin;
    return POST(new Request(ORIGIN + "/studio-lab/render", { method: "POST", body, headers }));
  };

  it("answers 404 (a thrown notFound) in production and in test, before reading anything", async () => {
    for (const env of ["production", "test", undefined]) {
      setEnv(env);
      await assert.rejects(() => ask("localhost:3000"), /notFound/);
    }
  });

  it("in development it answers a local page's own request and nothing else", async () => {
    setEnv("development");
    assert.equal((await ask("localhost:3000", "http://localhost:3000")).status, 200);
    assert.equal((await ask("127.0.0.1:3000")).status, 200, "no Origin header (same-site fetch from a tool)");
    for (const [host, origin] of [["evil.example", null], ["192.168.1.5:3000", null], [null, null], ["localhost:3000", "http://evil.example"], ["localhost:3000", "null"]] as const) {
      assert.equal((await ask(host, origin)).status, 404, String(host) + " " + String(origin));
    }
  });
});
