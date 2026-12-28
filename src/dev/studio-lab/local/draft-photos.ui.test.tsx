import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { act } from "react";

import { handleRender } from "@/studio/render-api";
import { LocalLab } from "@/dev/studio-lab/local/LocalLab";
import type { RenderFn } from "@/studio/shell/preview";
import type { PreviewMaker } from "@/lib/draft-media";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { startLocalBackend } from "../../../../scripts/studio-lab/local-backend.mjs";
import { render, click } from "@/test-support/render";

/**
 * Draft photos in the connected Studio, against the local backend's model of the draft bucket: the real shell, adapter,
 * editor, autosave and revision checks, and real SQL. Previews are made by a stand-in that keeps the bytes visible.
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
const png = (n: number, size = 8) => new File([new Uint8Array(size).map((_, i) => (i < 4 ? [0x89, 0x50, 0x4e, 0x47][i] : n))], `p${n}.png`, { type: "image/png" });
type Role = "A" | "B";

describe("draft photos in the connected Studio", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const draftRow = async (role: Role) => (await backend.db.query("select hero_photo_path, revision from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities[role].id])).rows[0] as { hero_photo_path: string | null; revision: number };
  const storageCalls = () => backend.seen.filter((s: { path: string }) => s.path.startsWith("/storage/v1/")).length;

  async function mount(options: { storage?: ReturnType<typeof memory>; fetcher?: typeof fetch; renders?: string[] } = {}) {
    const storage = options.storage ?? memory();
    const renderFn: RenderFn = async (profile, query, signal) => {
      options.renders?.push(JSON.stringify(profile));
      const response = await handleRender(new Request("http://localhost:3000/studio-lab/render?" + query, { method: "POST", body: JSON.stringify(profile), headers: { host: "localhost:3000" } }), "http://localhost:3000");
      void signal;
      const body = (await response.json()) as { srcDoc?: string; error?: string };
      return response.ok && typeof body.srcDoc === "string" ? { srcDoc: body.srcDoc } : { error: body.error ?? "render" };
    };
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} fetcher={options.fetcher} autosave={FAST} preview={preview} render={renderFn} />);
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
    const done = async () => { await harness.unmount(); };
    return { harness, settle, q, all, press, until, set, signIn, signOut, openCover, choose, kind, saved, notice, previewSrc, frameDoc, storage, done };
  }

  it("uploads, saves the path with the draft's revision, previews privately, and a reload shows the same photo from the owner's own download", async () => {
    const renders: string[] = [];
    const storage = memory();
    const t = await mount({ storage, renders });
    await t.signIn("A");
    const before = (await draftRow("A")).revision;
    await t.openCover();
    assert.match(t.q("[data-testid=photo-control]")?.textContent ?? "", /Private: only you can see this photo\. Nothing is published\./);
    assert.equal(t.previewSrc(), null);
    const file = png(21);
    await t.choose(file);
    await t.until(async () => (await draftRow("A")).hero_photo_path !== null);
    await t.saved();
    const row = (await draftRow("A")) as { hero_photo_path: string; revision: number };
    assert.match(row.hero_photo_path ?? "", new RegExp(`^${backend.identities.A.id}/hero/[0-9a-f-]{36}\\.png$`));
    assert.ok(row.revision > before, "saved with the revision check");
    assert.equal(backend.objects.has(row.hero_photo_path), true);
    assert.equal(t.previewSrc()?.startsWith("data:image/jpeg;base64,"), true, "the photo is previewed");
    // The page builder got neither the photo nor its path: a stand-in picture, swapped for the preview copy here.
    await t.until(() => t.frameDoc().includes("data:image/jpeg;base64,"));
    assert.equal(t.frameDoc().includes("assets/img/draft-hero.jpg"), false, "the stand-in is swapped out");
    const sent = renders.join("\n");
    assert.equal(sent.includes("data:image"), false, "no photo data went to the page builder");
    assert.equal(sent.includes(row.hero_photo_path), false, "nor the photo's path");
    assert.match(t.notice(), /^Saved to your draft\. Only you can see it; nothing is published\.$/, "told as saved only once the draft is confirmed saved, and never as published");
    await t.done();

    // A reload: the same stored session, a fresh page. The draft names the photo; the owner's own download brings it back.
    const again = await mount({ storage });
    await again.until(() => again.q("main.work") !== null);
    await again.openCover();
    await again.until(() => again.previewSrc() !== null);
    assert.equal(again.previewSrc()?.startsWith("data:image/jpeg;base64,"), true);
    assert.ok(backend.seen.some((s: { method: string; path: string }) => s.method === "GET" && s.path.includes(`/storage/v1/object/authenticated/athlete-media-drafts/${row.hero_photo_path}`)), "read by the authenticated download");
    assert.equal(backend.seen.some((s: { path: string }) => /\/(sign|public|list|info)\//.test(s.path)), false, "no signing, public, listing or details request was ever made");
    await again.done();
  });

  it("the athlete's own covers (the five looks) draw the private photo, and nothing says it is published", async () => {
    const storage = memory();
    const t = await mount({ storage });
    await t.signIn("A");
    await t.openCover();
    await t.until(() => t.previewSrc() !== null);
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".design-open"));
    await t.until(() => t.all(".own-cover img").length >= 5);
    for (const img of t.all(".own-cover img")) assert.equal((img.getAttribute("src") ?? "").startsWith("data:image/jpeg;base64,"), true);
    assert.doesNotMatch(t.harness.container.textContent ?? "", /\bpublished (on|at)|\bLive\b|goes live/i);
    await t.done();
  });

  it("replace, remove, Undo and Redo: every step is saved, and no photo file is ever deleted", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.openCover();
    const first = (await draftRow("A")).hero_photo_path!;
    assert.ok(first, "A starts with the photo from the earlier test");
    await t.until(() => t.previewSrc() !== null);
    const firstPreview = t.previewSrc();
    const named = async (path: string | null, what: string) => {
      await t.until(async () => (await draftRow("A")).hero_photo_path === path);
      await t.saved();
      assert.equal((await draftRow("A")).hero_photo_path, path, what);
    };
    await t.choose(png(22));
    await t.until(async () => (await draftRow("A")).hero_photo_path !== first);
    await t.saved();
    const second = (await draftRow("A")).hero_photo_path!;
    const secondPreview = t.previewSrc();
    assert.notEqual(second, first);
    await t.press(t.all(".photo-buttons button").find((b) => (b.textContent ?? "").trim() === "Remove photo"));
    await named(null, "removed");
    assert.equal(t.previewSrc(), null, "no preview once the draft names no photo");
    assert.match(t.notice(), /Photo removed from your draft\. The file stays private to you, so Undo can bring it back\./, "the words say what happens to the file");
    // Long after the save that removed it, Undo brings back a photo that is really there; then the one before it; then Redo.
    await t.settle(200);
    await t.press(t.q("#undo"));
    await named(second, "Undo names the second photo again");
    assert.equal(t.previewSrc(), secondPreview);
    await t.press(t.q("#undo"));
    await named(first, "and then the first");
    assert.equal(t.previewSrc(), firstPreview);
    await t.press(t.q("#redo"));
    await named(second, "Redo");
    assert.deepEqual([backend.objects.has(first), backend.objects.has(second)], [true, true], "both files are still stored");
    assert.equal(backend.seen.some((s: { method: string; path: string }) => s.method === "DELETE" && s.path.startsWith("/storage/v1/")), false, "and no deletion was ever asked for");
    await t.press(t.all(".photo-buttons button").find((b) => (b.textContent ?? "").trim() === "Remove photo"));
    await named(null, "removed again");
    await t.done();
  });

  it("a file that is not JPEG, PNG or WebP, or is over 5 MB, is refused in words before anything is sent", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.openCover();
    const before = storageCalls();
    await t.choose(new File([new Uint8Array(8)], "p.gif", { type: "image/gif" }));
    await t.until(() => /JPG, PNG, or WebP/.test(t.notice()));
    await t.choose(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
    await t.until(() => /over 5MB/.test(t.notice()));
    assert.equal(storageCalls(), before, "nothing was sent");
    assert.equal((await draftRow("A")).hero_photo_path, null);
    await t.done();
  });

  it("an uploaded photo whose draft change is dropped (the athlete took the other tab's version) is kept: this page had named it", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.openCover();
    await t.until(() => t.q("[data-fieldkey='data.firstName'] input") !== null);
    // Another tab changes the draft; this tab has an unsaved edit, so saving stops and asks.
    await fetch(`${backend.url}/__lab/other-tab?email=${encodeURIComponent(backend.identities.A.email)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bio: "Changed elsewhere." }) });
    await t.set(t.q("[data-fieldkey='data.firstName'] input"), "Avery B");
    await t.until(() => t.kind() === "conflict");
    const before = new Set(backend.objects.keys());
    await t.choose(png(23));
    // Stored, answered and on the page (an answer still out when the draft is reloaded is a different case: a stray).
    await t.until(() => t.previewSrc() !== null);
    assert.equal(backend.objects.size, before.size + 1);
    assert.equal((await draftRow("A")).hero_photo_path, null, "nothing was saved while the choice is open");
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Use the other version"));
    await t.until(() => t.kind() === "saved");
    await t.settle(200);
    assert.equal(backend.objects.size, before.size + 1, "a file the page had named is not this tab's to delete");
    assert.equal((await draftRow("A")).hero_photo_path, null);
    await t.done();
  });

  it("a photo that lands while a review is open ends that review: it was about the page without it", async () => {
    let hold: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { hold = resolve; });
    const fetcher: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === "POST" && url.includes("/storage/v1/object/")) await held;
      return fetch(input, init);
    };
    const t = await mount({ fetcher });
    await t.signIn("A");
    await t.openCover();
    await t.saved();
    await t.choose(png(26));
    await t.press(t.q(".btn-publish"));
    const dialog = () => t.q("[data-testid=publish-review]")!;
    const reviewed = (await draftRow("A")).revision;
    assert.equal(dialog().getAttribute("data-reviewed-revision"), String(reviewed), "tied to the stored revision that holds the page");
    hold();
    await t.until(() => t.q("[data-testid=review-stale]") !== null);
    assert.equal(dialog().getAttribute("data-reviewed-revision"), null, "nothing reviewed may be published now");
    assert.equal(dialog().querySelector(".pub-list"), null, "and the old facts are gone");
    await t.saved();
    assert.ok(t.q("[data-testid=review-stale]"), "saving the change does not make the old review good again");
    await t.press(t.q("[data-testid=review-stale] button"));
    assert.equal(t.q("[data-testid=review-stale]"), null);
    assert.equal(dialog().getAttribute("data-reviewed-revision"), String((await draftRow("A")).revision), "a fresh review, of the page with the photo");
    await t.press(dialog().querySelector(".pub-cancel"));
    await t.press(t.all(".photo-buttons button").find((b) => (b.textContent ?? "").trim() === "Remove photo"));
    await t.until(async () => (await draftRow("A")).hero_photo_path === null);
    await t.done();
  });

  it("an upload still in flight when the account changes is ignored: B sees no photo, B's draft names none, and nothing of A is on B's page", async () => {
    let hold: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { hold = resolve; });
    let armed = false;
    const fetcher: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (armed && init?.method === "POST" && url.includes("/storage/v1/object/")) await held;
      return fetch(input, init);
    };
    const t = await mount({ fetcher });
    await t.signIn("A");
    await t.openCover();
    armed = true;
    await t.choose(png(24));
    await t.settle(150);
    await t.signOut();
    await t.signIn("B");
    hold();
    await t.settle(400);
    assert.equal((await draftRow("B")).hero_photo_path, null, "B's draft names no photo");
    assert.equal((await draftRow("A")).hero_photo_path, null, "and A's was never changed by the late answer");
    const page = t.harness.container.innerHTML;
    assert.equal(page.includes("data:image/jpeg"), false, "no photo of A anywhere on B's page");
    assert.equal(t.previewSrc(), null);
    await t.openCover();
    assert.equal(t.previewSrc(), null);
    assert.match(t.notice(), /^$|Working on your photo/, "no notice of A's upload");
    await t.done();
  });

  it("signing out while a photo is being read leaves nothing of it for the next sign-in", async () => {
    // A has a photo saved.
    const first = await mount();
    await first.signIn("A");
    await first.openCover();
    await first.choose(png(25));
    await first.until(async () => (await draftRow("A")).hero_photo_path !== null);
    await first.saved();
    await first.done();
    let hold: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { hold = resolve; });
    const fetcher: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/storage/v1/object/authenticated/")) await held;
      return fetch(input, init);
    };
    const t = await mount({ fetcher });
    await t.signIn("A");
    await t.openCover();
    assert.equal(t.previewSrc(), null, "the read is still out");
    await t.signOut();
    await t.signIn("B");
    hold();
    await t.settle(300);
    assert.equal(t.harness.container.innerHTML.includes("data:image/jpeg"), false);
    assert.equal(t.previewSrc(), null);
    await t.done();
  });

  it("the visitor preview shows the photo as the athlete's own private draft, and another account's visitor preview never has it", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.until(() => t.frameDoc().length > 0);
    await t.press(t.all("#mode-slot [role=radio]").find((n) => /^(preview)$/i.test((n.textContent ?? "").trim())));
    await t.until(() => t.frameDoc().includes("data:image/jpeg;base64,"));
    assert.equal(t.frameDoc().includes(backend.identities.A.id), false, "no storage path in the page");
    await t.signOut();
    await t.signIn("B");
    await t.press(t.all("#mode-slot [role=radio]").find((n) => /^(preview)$/i.test((n.textContent ?? "").trim())));
    await t.settle(300);
    assert.equal(t.frameDoc().includes("data:image/jpeg"), false, "B's visitor preview has none of A's photo");
    assert.equal(t.harness.container.innerHTML.includes("data:image/jpeg"), false);
    await t.done();
  });
});

