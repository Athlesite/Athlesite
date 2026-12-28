import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { act } from "react";

import { handleRender } from "@/studio/render-api";
import { publicPage, visitorReader } from "@/studio/public-page";
import { LocalLab } from "@/dev/studio-lab/local/LocalLab";
import type { RenderFn } from "@/studio/shell/preview";
import type { PreviewMaker } from "@/lib/draft-media";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { startLocalBackend } from "../../../../scripts/studio-lab/local-backend.mjs";
import { render, click } from "@/test-support/render";

/**
 * The whole local journey in the real Studio: draft, autosave, review, publish through the real publisher program, and the page a
 * visitor then gets. Real shell, adapter, editor and client, real SQL of M1 and the M3 candidate. No browser layout here.
 */

Reflect.deleteProperty(globalThis, "BroadcastChannel");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const catalog = lookCatalog();
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const memory = () => {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) };
};
const preview: PreviewMaker = async (bytes) => `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
const png = (n: number) => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n])], `p${n}.png`, { type: "image/png" });
type Role = "A" | "B";

describe("publishing from the connected Studio", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const draftRow = async (role: Role) => (await backend.db.query("select hero_photo_path, revision from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities[role].id])).rows[0] as { hero_photo_path: string | null; revision: number };

  async function mount(options: { storage?: ReturnType<typeof memory>; fetcher?: typeof fetch; renders?: string[]; recheck?: number[] } = {}) {
    const storage = options.storage ?? memory();
    const renderFn: RenderFn = async (profile, query, signal) => {
      options.renders?.push(JSON.stringify(profile));
      const response = await handleRender(new Request("http://localhost:3000/studio-lab/render?" + query, { method: "POST", body: JSON.stringify(profile), headers: { host: "localhost:3000" } }), "http://localhost:3000");
      void signal;
      const body = (await response.json()) as { srcDoc?: string; error?: string };
      return response.ok && typeof body.srcDoc === "string" ? { srcDoc: body.srcDoc } : { error: body.error ?? "render" };
    };
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} fetcher={options.fetcher} autosave={FAST} preview={preview} render={renderFn} publishRecheckMs={options.recheck ?? []} />);
    const settle = async (ms = 100) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
    const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
    const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
    const until = async (done: () => boolean | Promise<boolean>, ms = 6000) => { for (let left = ms; left > 0 && !(await done()); left -= 20) await settle(20); };
    const set = async (node: Element | null, value: string) => {
      await harness.interact(() => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    const signIn = async (role: Role) => {
      await until(() => q("[data-testid=lab-signin]") !== null);
      await set(q("input[type=email]"), backend.identities[role].email);
      await set(q("input[type=password]"), backend.identities[role].password);
      await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
      await until(() => q("main.work") !== null);
    };
    const signOut = async () => { await press(q("[data-testid=lab-signout]")); await until(() => q("[data-testid=lab-signin]") !== null); };
    const openCover = async () => {
      if (!q("[data-testid=photo-control]")) {
        if (!q("[data-key=cover] .sec-open")) await press(q("[aria-label='Back to all sections']"));
        await press(q("[data-key=cover] .sec-open"));
      }
      await until(() => q("[data-testid=photo-control]") !== null);
    };
    const choose = async (file: File) => {
      const input = q<HTMLInputElement>("[data-testid=photo-input]")!;
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      await harness.interact(() => { input.dispatchEvent(new window.Event("change", { bubbles: true })); });
    };
    const kind = () => q("#save-state")?.getAttribute("data-kind");
    const saved = async () => { await until(() => kind() === "saved" && q("#save-state")?.getAttribute("data-unsaved") === "0"); await settle(100); };
    const notice = () => q("[data-testid=photo-notice]")?.textContent ?? "";
    const previewSrc = () => q<HTMLImageElement>("[data-testid=photo-preview] img")?.getAttribute("src") ?? null;
    const frameDoc = () => q<HTMLIFrameElement>("iframe")?.getAttribute("srcdoc") ?? "";
    const outcome = () => q("[data-testid=publish-state]")?.getAttribute("data-kind") ?? null;
    const go = () => q<HTMLButtonElement>(".pub-go");
    /** Opens the review and waits until it may be published. */
    const openReview = async () => { await press(q(".btn-publish")); await until(() => go()?.disabled === false); };
    const publish = async () => { await openReview(); await press(go()); await until(() => !["sending", null].includes(outcome())); };
    const close = async () => { await press(q(".pub-cancel")); };
    const writeBio = async (text: string) => {
      if (!q('[data-fieldkey="data.bio"] textarea')) { if (!q("[data-key=story] .sec-open")) await press(q("[aria-label='Back to all sections']")); await press(q("[data-key=story] .sec-open")); }
      const node = q('[data-fieldkey="data.bio"] textarea')!;
      await harness.interact(() => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(node, text); node.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    const done = async () => { await harness.unmount(); };
    return { harness, settle, q, all, press, until, set, signIn, signOut, openCover, choose, kind, saved, notice, previewSrc, frameDoc, storage, done, outcome, go, openReview, publish, close, writeBio };
  }


  const visitor = async (slug: string) => { const r = await publicPage(slug, "http://localhost:3000", visitorReader(backend.url, backend.key)); return { status: r.status, html: await r.text(), version: r.headers.get("x-published-version") }; };
  const control = (role: Role, path: string, body: unknown) => fetch(`${backend.url}/__lab/${path}?email=${encodeURIComponent(backend.identities[role].email)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const attempts = async (role: Role) => (await backend.db.query("select state, draft_revision, live_revision_at_begin from public.published_media where owner_user_id = $1 order by created_at", [backend.identities[role].id])).rows as { state: string; draft_revision: number; live_revision_at_begin: number }[];
  const publishes = () => backend.seen.filter((s: { path: string }) => s.path === "/__publisher/publish").length;

  it("from a typed bio and a new photo to the visitor's page: the exact revisions of the review, the chosen design, a separate public photo", async () => {
    const t = await mount();
    await t.signIn("A");
    assert.equal((await visitor("lab-avery")).status, 404);
    await t.openCover();
    await t.choose(png(1));
    await t.until(async () => (await draftRow("A")).hero_photo_path !== null);
    await t.writeBio("Reviewed and published.");
    await t.saved();
    await t.openReview();
    const reviewed = Number(t.q("[data-testid=publish-review]")?.getAttribute("data-reviewed-revision"));
    assert.equal(reviewed, (await draftRow("A")).revision);
    await t.press(t.go());
    await t.until(() => t.outcome() === "published");
    assert.equal(t.outcome(), "published");
    const [attempt] = await attempts("A");
    assert.deepEqual([attempt.state, attempt.draft_revision, attempt.live_revision_at_begin], ["live", reviewed, 1]);
    const page = await visitor("lab-avery");
    assert.equal(page.status, 200);
    assert.ok(page.html.includes("Reviewed and published.") && page.html.includes("look-cinematic"));
    assert.ok(page.html.includes("/storage/v1/object/sign/athlete-media-published/"), "the published copy");
    assert.ok(!page.html.includes((await draftRow("A")).hero_photo_path!) && !page.html.includes("athlete-media-drafts"));
    assert.equal(t.go(), null, "the same review is not offered again");
    await t.until(() => t.q("[data-testid=live-now]") !== null);

    // Edits after publishing stay private until the next publish.
    await t.close();
    await t.writeBio("A private next version.");
    await t.saved();
    assert.ok(!(await visitor("lab-avery")).html.includes("A private next version."));
    await t.done();
  });

  it("a change made in another tab after the review opened: refused, said so, and the newest version can be loaded", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    const before = await visitor("lab-avery");
    await t.openReview();
    await control("A", "other-tab", { bio: "From another tab." });
    await t.press(t.go());
    await t.until(() => t.outcome() === "refused");
    assert.equal(t.q("[data-testid=publish-state]")?.getAttribute("data-why"), "draft-changed");
    assert.match(t.q("[data-testid=publish-state]")?.textContent ?? "", /Nothing was published/);
    assert.ok(before.version);
    assert.equal((await visitor("lab-avery")).version, before.version);
    await t.press(t.all("[data-testid=publish-state] button").find((n) => n.textContent === "Load the newest version"));
    await t.until(() => t.q("main.work") !== null && t.kind() === "saved");
    await t.settle(150);
    await t.publish();
    assert.equal(t.outcome(), "published");
    assert.ok((await visitor("lab-avery")).html.includes("From another tab."));
    await t.done();
  });

  it("taken down elsewhere after the review opened: refused, and checking again takes the new state", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    await t.openReview();
    await backend.db.query("update public.athlete_profiles set is_published = false where owner_user_id = $1", [backend.identities.A.id]);
    await t.press(t.go());
    await t.until(() => t.outcome() === "refused");
    assert.equal(t.q("[data-testid=publish-state]")?.getAttribute("data-why"), "page-changed");
    assert.equal((await visitor("lab-avery")).status, 404, "it was not put back up");
    await t.press(t.all("[data-testid=publish-state] button").find((n) => n.textContent === "Check it again"));
    await t.until(() => t.go()?.disabled === false);
    await t.press(t.go());
    await t.until(() => t.outcome() === "published");
    assert.equal((await visitor("lab-avery")).status, 200);
    await t.done();
  });

  it("the answer is lost: never called published, nothing is sent again, also after closing and opening the review, and the check settles it", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.writeBio("Published, but nobody heard.");
    await t.saved();
    const count = (await attempts("A")).length;
    const sent = publishes();
    await control("A", "publishing", { next: "lose-answer" });
    await t.publish();
    assert.equal(t.outcome(), "uncertain");
    assert.doesNotMatch(t.q("[data-testid=publish-review]")?.textContent ?? "", /Published\. Visitors/);
    assert.equal(t.go()?.disabled, true);
    await t.close();
    await t.press(t.q(".btn-publish"));
    await t.settle(200);
    assert.deepEqual([t.outcome(), t.go()?.disabled, publishes()], ["uncertain", true, sent + 1]);
    await t.press(t.all("[data-testid=publish-state] button").find((n) => n.textContent === "Check now"));
    await t.until(() => t.outcome() === "published");
    assert.equal(t.outcome(), "published");
    assert.deepEqual([(await attempts("A")).length, publishes()], [count + 1, sent + 1], "one attempt in all");
    assert.ok((await visitor("lab-avery")).html.includes("Published, but nobody heard."));
    await t.done();
  });

  it("no trace of the request: it stays unsure and sends nothing new, until a saved change settles it", async () => {
    const t = await mount({ recheck: [30] });
    await t.signIn("A");
    await t.writeBio("Second press.");
    await t.saved();
    const count = (await attempts("A")).length;
    await control("A", "publishing", { next: "lose-request" });
    await t.publish();
    await t.settle(300);
    assert.deepEqual([t.outcome(), t.go()?.disabled], ["uncertain", true], "it may still be on its way");
    assert.equal((await attempts("A")).length, count);
    assert.ok(!(await visitor("lab-avery")).html.includes("Second press."));
    // The reviewed draft is no more: whatever arrives now is refused, and the check can say so.
    await control("A", "other-tab", { bio: "Settled." });
    await t.press(t.all("[data-testid=publish-state] button").find((n) => n.textContent === "Check now"));
    await t.until(() => t.outcome() === "refused");
    assert.equal((await attempts("A")).length, count);
    await t.done();
  });

  it("something stood in the way after it was sent: said to be open, not refused, nothing new is sent, and the same try is published later", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.writeBio("Held up for a moment.");
    await t.saved();
    const [count, sent] = [(await attempts("A")).length, publishes()];
    const path = (await draftRow("A")).hero_photo_path!;
    const photo = backend.objects.get(path);
    backend.hooks.afterBegin = () => void backend.objects.delete(path);
    try { await t.publish(); } finally { delete backend.hooks.afterBegin; }
    const said = () => t.q("[data-testid=publish-state]");
    assert.deepEqual([t.outcome(), said()?.getAttribute("data-why"), t.go()?.disabled], ["uncertain", "photo", true]);
    assert.match(said()?.textContent ?? "", /isn’t published yet/);
    assert.doesNotMatch(said()?.textContent ?? "", /Nothing was published/);
    backend.objects.set(path, photo);
    await t.press(t.all("[data-testid=publish-state] button").find((n) => n.textContent === "Check now"));
    await t.until(() => t.outcome() === "published");
    assert.deepEqual([t.outcome(), (await attempts("A")).length, publishes()], ["published", count + 1, sent + 1]);
    assert.ok((await visitor("lab-avery")).html.includes("Held up for a moment."));
    await t.done();
  });

  it("after that it is published on the next press, once", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    const count = (await attempts("A")).length;
    await t.publish();
    await t.until(() => t.outcome() === "published");
    assert.equal((await attempts("A")).length, count + 1);
    await t.done();
  });

  it("the page can be taken down from the review, after asking once, and the visitor finds nothing", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    await t.press(t.q(".btn-publish"));
    await t.until(() => t.q("[data-testid=take-down]") !== null);
    await t.press(t.q("[data-testid=take-down]"));
    assert.equal((await visitor("lab-avery")).status, 200, "not before the second press");
    await t.press(t.q("[data-testid=take-down-yes]"));
    await t.until(() => t.q("[data-testid=live-now]") === null);
    assert.equal((await visitor("lab-avery")).status, 404);
    assert.equal((await visitor("lab-avery")).html, (await visitor("nobody-here")).html, "the same as a name nobody has");
    assert.notEqual((await draftRow("A")).hero_photo_path, null, "the draft stays");
    await t.done();
  });

  it("an athlete whose invitation is withdrawn: the page is already down, publishing is refused, and it does not come back", async () => {
    const t = await mount();
    await t.signIn("B");
    await t.saved();
    await t.publish();
    assert.equal(t.outcome(), "published");
    assert.equal((await visitor("lab-blake")).status, 200);
    await t.close();
    await backend.db.query("select private.revoke_pilot_invite($1)", [backend.identities.B.email]);
    assert.equal((await visitor("lab-blake")).status, 404, "withdrawing takes the page down by itself");
    await t.publish();
    assert.equal(t.q("[data-testid=publish-state]")?.getAttribute("data-why"), "not-eligible");
    assert.equal((await visitor("lab-blake")).status, 404);
    await t.done();
  });

  it("without a draft there is no editor, and the page can still be taken down", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    await t.publish();
    assert.equal(t.outcome(), "published");
    const { storage } = t;
    await t.done();
    const draft = (await backend.db.query("delete from public.athlete_profile_drafts where owner_user_id = $1 returning *", [backend.identities.A.id])).rows[0] as Record<string, unknown>;
    try {
      const again = await mount({ storage });
      await again.until(() => again.q("[data-testid=take-down]") !== null);
      assert.equal(again.q("main.work") !== null, false, "no editor");
      await again.press(again.q("[data-testid=take-down]"));
      await again.press(again.q("[data-testid=take-down-yes]"));
      await again.until(async () => (await visitor("lab-avery")).status === 404);
      assert.equal((await visitor("lab-avery")).status, 404);
      await again.done();
    } finally {
      await backend.db.query("insert into public.athlete_profile_drafts select * from jsonb_populate_record(null::public.athlete_profile_drafts, $1::jsonb)", [JSON.stringify(draft)]);
    }
  });

  it("publishing switched off is said plainly, and nothing changes", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.saved();
    await control("A", "publishing", { on: false });
    try {
      await t.publish();
      assert.equal(t.q("[data-testid=publish-state]")?.getAttribute("data-why"), "off");
      assert.equal((await visitor("lab-avery")).status, 404);
    } finally { await control("A", "publishing", { on: true }); }
    await t.done();
  });
});
