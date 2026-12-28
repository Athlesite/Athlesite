import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { JSDOM } from "jsdom";

import { POST } from "@/app/(dev)/studio-lab/render/route";
import { handleRender, parseRenderQuery } from "@/studio/render-api";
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
  it("is validated and carries only a flag and the checked origin", () => {
    const text = studioBridge(ORIGIN, true);
    assert.ok(text.endsWith('("http://localhost:3000",true);'));
    assert.ok(studioBridge(ORIGIN, false).endsWith('("http://localhost:3000",false);'));
    for (const bad of ['http://x"onload=1', "javascript:alert(1)", "http://a/b", ""]) assert.throws(() => studioBridge(bad, true));
    assert.ok(text.includes("e.source===parent"), "the frame takes a scroll request only from its parent window");
    assert.ok(text.includes("typeof d.y==='number'"));
    assert.ok(!/eval|Function\(|innerHTML|document\.write|location|fetch|XMLHttp|localStorage|cookie/.test(text), "no sink or capability in the bridge");
  });

  it("is hashed into the policy; edit CSS appears only in edit mode; scripts stay accounted for", () => {
    const profile = normalizeStudioProfile(EXAMPLES[slugs[0]]);
    const html = renderStudioPage(profile, { base: ORIGIN + "/studio-lab/", intro: "always", prompts: true });
    for (const edit of [true, false]) {
      const doc = toPreviewDocument(html, { origin: ORIGIN, studio: { edit } });
      const policy = /content="([^"]*)"/.exec(doc)![1];
      assert.ok(policy.includes(scriptHash(studioBridge(ORIGIN, edit))), "bridge hashed");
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

describe("the bridge script, run", () => {
  /** A frame whose parent is a spy: the script is run in a real (scriptless-by-default) DOM, in the frame's own window. */
  function run(edit: boolean) {
    const dom = new JSDOM("<!doctype html><body><div data-section=\"film\"><section data-section=\"stats\"><div data-field=\"name\"><div data-field=\"bio\"><span id=\"inner\">x</span></div></div></section></div><div data-section=\"nav\"><a id=\"link\" href=\"#stats\">a link</a></div></body>", { runScripts: "outside-only", url: ORIGIN + "/" });
    const win = dom.window as unknown as Window & typeof globalThis & { eval(code: string): unknown };
    const sent: unknown[] = [];
    const scrolled: number[] = [];
    Object.defineProperty(win, "scrollY", { value: 300, configurable: true });
    (win as unknown as { scrollTo: (x: number, y: number) => void }).scrollTo = (_x, y) => void scrolled.push(y);
    // In a top-level window, parent is the window itself: the spy stands in for the shell.
    win.postMessage = ((message: unknown) => void sent.push(message)) as typeof win.postMessage;
    const untouched = dom.serialize();
    win.eval(studioBridge(ORIGIN, edit));
    const from = (source: unknown, data: unknown) => win.dispatchEvent(new win.MessageEvent("message", { data, source: source as MessageEventSource }));
    // Another window of the same page: a nested frame.
    const frame = win.document.createElement("iframe");
    win.document.body.appendChild(frame);
    // Values posted by the script come from another realm: compare them as JSON.
    const messages = () => JSON.parse(JSON.stringify(sent)) as unknown[];
    return { dom, win, sent, scrolled, from, other: frame.contentWindow as Window, messages, untouched, frame };
  }

  it("says it is ready when loaded, and reports the final position the moment the page goes away", () => {
    const t = run(false);
    t.sent.length = 0;
    t.win.dispatchEvent(new t.win.Event("load"));
    assert.deepEqual(t.messages(), [{ studio: "ready" }]);
    t.win.dispatchEvent(new t.win.Event("pagehide"));
    assert.deepEqual(t.messages().at(-1), { studio: "scroll", y: 300 }, "no 120 ms wait before the old page hands over its position");
  });

  it("scrolls only when its own parent asks, with a finite number, clamped", () => {
    const t = run(false);
    t.from(t.other, { studio: "scrollTo", y: 50 });
    assert.deepEqual(t.scrolled, [], "another window cannot scroll the page");
    t.from(t.win, { studio: "scrollTo", y: 50 });
    t.from(t.win, { studio: "scrollTo", y: -9 });
    t.from(t.win, { studio: "scrollTo", y: 9e12 });
    for (const bad of [{ studio: "scrollTo", y: "50" }, { studio: "scrollTo", y: NaN }, { studio: "scrollTo", y: Infinity }, { studio: "scrollTo" }, { studio: "other", y: 5 }, null, "x", 7]) t.from(t.win, bad);
    assert.deepEqual(t.scrolled, [50, 0, 1_000_000]);
  });

  it("reports a click only in edit mode, naming the NEAREST section and the nearest field", () => {
    for (const edit of [true, false]) {
      const t = run(edit);
      t.dom.window.document.getElementById("inner")!.dispatchEvent(new t.win.MouseEvent("click", { bubbles: true }));
      t.dom.window.document.getElementById("link")!.dispatchEvent(new t.win.MouseEvent("click", { bubbles: true }));
      const picks = t.messages().filter((m) => (m as { studio?: string }).studio === "pick");
      assert.deepEqual(picks, edit ? [{ studio: "pick", section: "stats", field: "bio" }, { studio: "pick", section: "nav", field: null }] : []);
    }
  });

  it("changes nothing in the page it is in, whatever happens, including at start-up and when its timer fires", async () => {
    for (const edit of [true, false]) {
      const t = run(edit);
      // The only difference from the page as it was before the script ran is the frame the test itself added.
      t.frame.remove();
      assert.equal(t.dom.serialize(), t.untouched, "start-up wrote nothing");
      const before = t.dom.serialize();
      t.win.dispatchEvent(new t.win.Event("load"));
      t.win.dispatchEvent(new t.win.Event("scroll"));
      t.win.dispatchEvent(new t.win.Event("pagehide"));
      t.dom.window.document.getElementById("inner")!.dispatchEvent(new t.win.MouseEvent("click", { bubbles: true }));
      t.from(t.win, { studio: "scrollTo", y: 10 });
      await new Promise((resolve) => setTimeout(resolve, 200)); // the throttled scroll report fires
      assert.equal(t.dom.serialize(), before, "the document is byte for byte the same (no DOM write of any kind)");
      // Everything it says is one of its five shapes.
      for (const m of t.messages() as { studio: string }[]) assert.ok(["ready", "scroll", "pick", "input", "restored"].includes(m.studio), JSON.stringify(m));
    }
  });

  it("says the athlete touched the page, once per burst, so the Studio knows a scroll is theirs", () => {
    const t = run(false);
    t.sent.length = 0;
    for (const type of ["pointerdown", "wheel", "touchmove", "keydown"]) t.win.dispatchEvent(new t.win.Event(type));
    assert.deepEqual(t.messages(), [{ studio: "input" }]);
  });

  it("shows what Undo names only for its own parent, and answers whether it could", () => {
    const t = run(false);
    const doc = t.dom.window.document;
    (t.win as unknown as { CSS: unknown }).CSS = { escape: (v: string) => v.replace(/["\\]/g, "\\$&") };
    (t.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
    const drawn: { el: string; frames: Keyframe[] }[] = [];
    t.win.Element.prototype.getClientRects = function () { return [{}] as unknown as DOMRectList; };
    t.win.Element.prototype.animate = function (frames) { drawn.push({ el: this.getAttribute("data-section") ?? this.getAttribute("data-field") ?? "", frames: frames as Keyframe[] }); return { cancel() {} } as Animation; };
    const ask = (source: unknown, section: string, field = "") => t.from(source, { studio: "show", section, field, item: "" });
    const before = doc.body.innerHTML;
    t.sent.length = 0;
    ask(t.other, "stats");
    assert.equal(t.messages().length, 0, "another window cannot");
    ask(t.win, "stats", "bio");
    ask(t.win, "gallery");
    ask(t.win, 'stats"],body,[x="');
    assert.deepEqual(t.messages(), [{ studio: "restored", found: true }, { studio: "restored", found: false }, { studio: "restored", found: false }]);
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0].el, "bio", "the field inside its section");
    assert.equal(drawn[0].frames.length, 3, "it fades out");
    (t.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true });
    ask(t.win, "stats");
    assert.equal(drawn[1].frames.length, 2, "with reduced motion it stands still, then goes");
    assert.deepEqual(drawn[1].frames[0], drawn[1].frames[1]);
    doc.documentElement.setAttribute("data-motion", "calm");
    (t.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
    ask(t.win, "stats");
    assert.equal(drawn[2].frames.length, 2, "and on a calm page");
    assert.equal(doc.body.innerHTML, before, "nothing is written into the page");
  });

  it("holds no sink or capability beyond posting a message and scrolling", () => {
    const text = studioBridge(ORIGIN, true);
    for (const banned of ["eval", "Function(", "innerHTML", "outerHTML", "document.write", "location", "fetch", "XMLHttpRequest", "localStorage", "sessionStorage", "cookie", "open(", "WebSocket", "importScripts", "preventDefault", "href"]) {
      assert.ok(!text.includes(banned), banned);
    }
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
    assert.deepEqual(parseRenderQuery(new URLSearchParams("view=visitor&opening=on&fonts=google")), { view: "visitor", opening: true, fonts: "google" });
    assert.deepEqual(parseRenderQuery(new URLSearchParams("view=<x>&opening=yes&fonts=evil&y=99")), { view: "edit", opening: false, fonts: "fallback" });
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

      // Parsed the way a browser would parse it (scripts are not run): no handler attribute anywhere,
      // no embedding or form element, nothing loaded from outside the page's own folders.
      const dom = new JSDOM(doc);
      const everything = [...dom.window.document.querySelectorAll("*")];
      for (const el of everything) {
        for (const attr of el.getAttributeNames()) assert.ok(!attr.toLowerCase().startsWith("on"), el.tagName + "[" + attr + "]");
        assert.ok(!["IFRAME", "OBJECT", "EMBED", "FORM", "FRAME", "FRAMESET", "APPLET", "AUDIO", "VIDEO", "SOURCE", "TRACK"].includes(el.tagName), el.tagName);
        // Every attribute that can make the browser fetch something, on anything but a link the visitor clicks.
        if (el.tagName !== "A") {
          for (const attr of ["src", "srcset", "poster", "data", "background", "ping", "action", "formaction", "href", "xlink:href"]) {
            if (!el.hasAttribute(attr)) continue;
            const value = el.getAttribute(attr)!;
            if (el.tagName === "LINK" || el.tagName === "SCRIPT" || el.tagName === "IMG") continue; // checked just below
            if (el.tagName === "BASE") continue;
            assert.fail("unexpected " + attr + " on " + el.tagName + ": " + value.slice(0, 60));
          }
        }
        assert.ok(!el.hasAttribute("srcset") && !el.hasAttribute("poster") && !el.hasAttribute("ping"), el.tagName);
      }
      assert.equal(dom.window.document.querySelectorAll("base").length, 1, "exactly one base");
      const metas = dom.window.document.querySelectorAll("meta[http-equiv]");
      assert.equal(metas.length, 1, "one http-equiv meta");
      assert.equal(metas[0].getAttribute("http-equiv"), "Content-Security-Policy", "and it is the policy");
      const head = [...dom.window.document.head.children];
      assert.equal(head[0].tagName + head[0].getAttribute("charset"), "METAutf-8", "the charset comes first");
      assert.equal(head[1], metas[0], "and the policy comes right after it, before anything else in the page");
      assert.ok(/default-src 'none'/.test(metas[0].getAttribute("content") ?? ""));
      // No attribute of anything but a visitor's link carries an address that leaves the page's own folders.
      for (const el of everything) {
        for (const attr of el.getAttributeNames()) {
          if ((el.tagName === "A" && attr === "href") || (el.tagName === "BASE" && attr === "href") || (el === metas[0] && attr === "content")) continue;
          const value = el.getAttribute(attr)!;
          // An XML namespace name (on the inline QR code) is an identifier, never fetched. Only the two exact ones.
          if (/^xmlns(:[a-z]+)?$/.test(attr) && ["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"].includes(value)) continue;
          assert.ok(!/(^|[\s,(])(https?:)?\/\/[a-z0-9]/i.test(value) || attr === "style", el.tagName + "[" + attr + "] holds an address: " + value.slice(0, 80));
        }
      }
      // Styles may only point at data: or the page's own photos.
      const styles = [...everything.filter((e) => e.hasAttribute("style")).map((e) => e.getAttribute("style")!), ...[...dom.window.document.querySelectorAll("style")].map((e) => e.textContent ?? "")];
      for (const css of styles) {
        assert.ok(!/image-set\(|(^|[^\w-])src\(|expression\(|behavior:/i.test(css), "no other way to fetch from CSS");
        for (const m of css.matchAll(/url\(\s*([^)]*)\)/gi)) assert.ok(/^["']?(data:|assets\/img\/[A-Za-z0-9._\-/]+["']?$)/.test(m[1].trim()) && !m[1].includes(".."), "style url: " + m[1].slice(0, 60));
        assert.ok(!/@import/i.test(css));
      }
      const injected = dom.window.document.querySelectorAll("img[src], script[src], link[href]");
      for (const el of injected) {
        const url = el.getAttribute("src") ?? el.getAttribute("href") ?? "";
        assert.ok(/^(assets\/img\/[A-Za-z0-9._\-/]+|src\/site\/[a-z]+\.(css|js)|data:image\/svg\+xml,[^"]*)$/.test(url), "unexpected load: " + url.slice(0, 80));
      }
      assert.equal(dom.window.document.querySelector("base")?.getAttribute("href"), ORIGIN + "/studio-lab/");
      for (const el of dom.window.document.querySelectorAll("script")) assert.ok(!(el.textContent ?? "").includes("__pwned"), "the injected script text is text, never a script element");
      assert.ok(dom.window.document.body.textContent!.includes("__pwned"), "and it is shown as text");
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
