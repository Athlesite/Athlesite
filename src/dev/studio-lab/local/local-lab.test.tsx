import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { act } from "react";

import { LocalLab } from "@/dev/studio-lab/local/LocalLab";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { startLocalBackend } from "../../../../scripts/studio-lab/local-backend.mjs";
import { render, click } from "@/test-support/render";

/**
 * The Studio signed in with a password to the LOCAL backend: the real shell, adapter, draft editor, client and boundary, the
 * real library for sign-in, and real SQL (PGlite) behind a stand-in Auth. These are the browser-facing behaviors of slice 3a.
 */

// Node's BroadcastChannel (which the sign-in library opens, to tell other tabs) would keep this process alive after the
// tests: there are no other tabs here.
Reflect.deleteProperty(globalThis, "BroadcastChannel");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const catalog = lookCatalog();
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const memory = () => {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k), held };
};

describe("the local authenticated Studio", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const lab = (email: string) => encodeURIComponent(email);
  const control = (path: string, role: "A" | "B", body?: unknown) =>
    fetch(`${backend.url}/__lab/${path}?email=${lab(backend.identities[role].email)}`, { method: body ? "POST" : "GET", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());

  async function mount(storage = memory(), fetcher?: typeof fetch) {
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} fetcher={fetcher} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
    const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
    const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
    const until = async (done: () => boolean, ms = 4000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const set = async (node: Element | null, value: string) => {
      if (!node) throw new Error("set(): the element is not on the page: " + harness.container.innerHTML.slice(0, 300));
      const proto = node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      await harness.interact(() => {
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
        node!.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    };
    const signIn = async (email: string, password: string) => {
      await set(q("input[type=email]"), email);
      await set(q("input[type=password]"), password);
      await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    };
    const shown = () => q("main.work") !== null;
    const kind = () => q("#save-state")?.getAttribute("data-kind");
    const openSection = async (key: string) => {
      if (!q(`[data-key=${key}] .sec-open`)) await press(q("[aria-label='Back to all sections']"));
      await press(q(`[data-key=${key}] .sec-open`));
    };
    const field = (key: string) => q<HTMLInputElement | HTMLTextAreaElement>(`[data-fieldkey="${key}"] :is(input,textarea)`);
    const done = async () => { await harness.unmount(); };
    return { harness, settle, q, all, press, until, set, signIn, shown, kind, openSection, field, storage, done };
  }
  type T = Awaited<ReturnType<typeof mount>>;

  const asA = async (t: T) => { await t.until(() => t.q("[data-testid=lab-signin]") !== null); await t.signIn(backend.identities.A.email, backend.identities.A.password); await t.until(t.shown); };

  it("starts signed out: a sign-in form, the cover, and no Studio and no draft", async () => {
    const t = await mount();
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    assert.ok(t.q("[data-testid=lab-signin]"));
    assert.equal(t.shown(), false);
    assert.equal(t.q("[data-testid=draft-cover]")?.getAttribute("data-kind"), "signed-out");
    assert.equal(t.q("input[type=password]")?.getAttribute("autocomplete"), "off");
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false);
    await t.done();
  });

  it("a wrong password, and an address that is not a lab athlete's, are refused with one sentence, and the field is emptied", async () => {
    const t = await mount();
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    const before = backend.seen.filter((s: { path: string }) => s.path === "/auth/v1/token").length;
    await t.signIn("someone@gmail.com", "hunter2-not-a-secret");
    await t.until(() => (t.q(".studio-card-message")?.textContent ?? "") !== "");
    assert.match(t.q(".studio-card-message")?.textContent ?? "", /Couldn’t sign in with those details/);
    assert.equal(t.q<HTMLInputElement>("input[type=password]")?.value, "", "emptied at once");
    assert.equal(backend.seen.filter((s: { path: string }) => s.path === "/auth/v1/token").length, before, "a stranger's address never left the page");
    await t.signIn(backend.identities.A.email, "wrong password");
    await t.until(() => (t.q(".studio-card-message")?.textContent ?? "").includes("Couldn’t"));
    assert.equal(t.q<HTMLInputElement>("input[type=password]")?.value, "");
    assert.equal(t.harness.container.innerHTML.includes("wrong password"), false, "nothing typed is repeated");
    assert.equal(t.shown(), false);
    await t.done();
  });

  it("signs in as A, loads A's draft, edits it, saves it in the database, and a reload restores what was saved", async () => {
    const storage = memory();
    const t = await mount(storage);
    await asA(t);
    assert.equal(t.q("[data-testid=lab-signin]"), null, "the form is gone");
    assert.equal(t.q<HTMLInputElement>("input[type=password]"), null);
    assert.equal(t.kind(), "saved");
    await t.openSection("cover");
    assert.equal(t.field("data.firstName")?.value, "Avery");
    await t.openSection("story");
    assert.equal(t.field("data.bio")?.value, "Avery's private draft bio, in the local lab.");
    const before = (await control("state", "A")).revision;
    await t.set(t.field("data.bio"), "Edited in the real browser flow.");
    assert.equal(t.kind(), "unsaved");
    await t.until(() => t.kind() === "saved");
    const after = await control("state", "A");
    assert.equal(after.bio, "Edited in the real browser flow.");
    assert.equal(after.revision, before + 1);
    assert.equal(JSON.stringify([...storage.held.values()]).includes(backend.identities.A.password), false, "the password is nowhere in the session");

    // A reload: a new page, the same session store.
    await t.done();
    const again = await mount(storage);
    await again.until(again.shown);
    assert.equal(again.q("[data-testid=lab-signin]"), null, "the session was restored without asking again");
    await again.openSection("story");
    assert.equal(again.field("data.bio")?.value, "Edited in the real browser flow.", "the saved change came back");
    await again.done();
  });

  it("Sideline and Calm motion are stored in the database, and are still chosen after a reload", async () => {
    const storage = memory();
    const t = await mount(storage);
    await asA(t);
    if (!t.q(".design-open")) await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".design-open"));
    const radio = (label: string) => t.all("[role=radio]").find((n) => (n.querySelector(".look-name")?.textContent ?? n.textContent ?? "").trim().startsWith(label));
    await t.press(radio("Highlight"));
    await t.press(radio("Calm"));
    await t.openSection("cover");
    await t.press(radio("Sideline"));
    await t.settle(600);
    await t.until(() => t.kind() === "saved");
    const stored = (await control("state", "A")).design_settings;
    assert.equal(stored.look, "highlight");
    assert.equal(stored.layout.cover, "sideline");
    assert.equal(stored.motion, "calm");
    await t.done();
    const again = await mount(storage);
    await again.until(again.shown);
    await again.openSection("cover");
    const sideline = again.all("[role=radio]").find((n) => (n.textContent ?? "").trim().startsWith("Sideline"));
    assert.equal(sideline?.getAttribute("aria-checked"), "true");
    await again.press(again.q("[aria-label='Back to all sections']"));
    await again.press(again.q(".design-open"));
    assert.equal(again.all("[role=radio]").find((n) => (n.textContent ?? "").trim() === "Calm")?.getAttribute("aria-checked"), "true");
    await again.done();
  });

  it("a draft changed from another tab is a conflict, and both choices work against the real revision check", async () => {
    const t = await mount();
    await asA(t);
    await t.openSection("story");
    await t.set(t.field("data.bio"), "Typed in this tab.");
    await control("other-tab", "A", { bio: "Typed in the other tab." });
    await t.until(() => t.kind() === "conflict");
    assert.ok(t.q("[data-testid=conflict]"));
    const choose = (name: string) => t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === name);
    await t.press(choose("Use the other version"));
    await t.until(() => t.kind() === "saved");
    assert.equal(t.field("data.bio")?.value, "Typed in the other tab.");

    await t.set(t.field("data.bio"), "Mine, again.");
    await control("other-tab", "A", { bio: "Theirs, again." });
    await t.until(() => t.kind() === "conflict");
    await t.press(choose("Keep what I typed here"));
    await t.settle(300);
    await t.until(() => t.kind() === "saved" && (t.field("data.bio")?.value ?? "") === "Mine, again.");
    assert.equal((await control("state", "A")).bio, "Mine, again.");
    await t.done();
  });

  it("a session ended on the server hides the draft, keeps what was typed, and does not store it until signed in again", async () => {
    const t = await mount();
    await asA(t);
    await t.openSection("story");
    await control("revoke", "A");
    await t.set(t.field("data.bio"), "Typed after the session ended.");
    await t.until(() => !t.shown());
    assert.equal(t.shown(), false, "the Studio is gone");
    assert.equal(t.harness.container.innerHTML.includes("Typed after the session ended."), false, "and so is what was typed");
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false);
    assert.notEqual((await control("state", "A")).bio, "Typed after the session ended.", "nothing was stored while the session was dead");
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    assert.ok(t.q("[data-testid=lab-signin]"), "it asks to sign in again");
    await t.done();
  });

  it("signs out, then signs in as B: B's draft only, and nothing of A anywhere on the page or in the session", async () => {
    const storage = memory();
    const t = await mount(storage);
    await asA(t);
    await t.openSection("story");
    assert.ok((t.field("data.bio")?.value ?? "").length > 0);
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => !t.shown());
    assert.equal(t.shown(), false);
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    await t.until(() => ![...storage.held.values()].some((v) => v.includes("access_token")));
    assert.equal([...storage.held.values()].some((v) => v.includes("access_token")), false, "the session is gone");
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false);

    await t.signIn(backend.identities.B.email, backend.identities.B.password);
    await t.until(t.shown);
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("#panel h2")?.textContent, "Your page", "the home screen, not where A was");
    await t.openSection("cover");
    assert.equal(t.field("data.firstName")?.value, "Blake");
    const page = t.harness.container.innerHTML + [...t.all("input, textarea")].map((n) => (n as HTMLInputElement).value).join("|");
    for (const ofA of ["Avery", "lab-avery", backend.identities.A.email, "Mine, again", "Edited in the real browser flow", "Other tab"]) assert.equal(page.includes(ofA), false, `nothing of A: ${ofA}`);
    await t.done();
  });

  it("signing out with work that cannot be saved asks first, naming it; Keep editing changes nothing; Discard clears everything", async () => {
    const storage = memory();
    const t = await mount(storage);
    await asA(t);
    await t.openSection("story");
    const stored = (await control("state", "A")).bio;
    // A film link a draft refuses (http, not https): it stays as typed, can never be saved, and so is "unsaved" to the check.
    await t.openSection("film");
    await t.press(t.q(".add-row"));
    const url = () => t.all<HTMLInputElement>(".list-row input")[1];
    const badLink = "http://example.com/not-https";
    await t.set(url(), badLink);
    await t.until(() => t.kind() === "invalid");
    assert.equal(t.kind(), "invalid");
    await t.settle(200);
    const revisionBefore = (await control("state", "A")).revision;

    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => t.q("[data-testid=studio-confirm]") !== null);
    assert.ok(t.q("[data-testid=studio-confirm]"), "a warning, not a silent sign-out");
    assert.equal(t.q("[data-testid=studio-confirm]")?.getAttribute("role"), "alertdialog");
    // The question, its two answers in order (the safe one first and primary), and where the cursor starts.
    assert.equal(t.q("#studio-confirm-title")?.textContent, "Sign out without saving?");
    assert.deepEqual(t.all("[data-testid=studio-confirm] button").map((b) => b.textContent), ["Keep editing", "Discard and sign out"]);
    assert.equal(t.q("[data-testid=studio-keep]")?.className, "studio-keep", "the safe choice is the primary one");
    assert.equal(t.q("[data-testid=studio-discard]")?.className, "studio-discard", "the destructive one is the quiet one");
    assert.equal(t.harness.container.ownerDocument.activeElement, t.q("[data-testid=studio-keep]"), "focus starts on the safe choice");
    assert.equal(t.q("[data-testid=studio-confirm]")?.getAttribute("aria-describedby"), "studio-confirm-detail");
    assert.match(t.q("[data-testid=studio-confirm-detail]")?.textContent ?? "", /^You have unsaved changes to your video 1\. If you sign out now, they’ll be discarded\.$/);
    assert.doesNotMatch(t.q("[data-testid=studio-confirm-detail]")?.textContent ?? "", /highlightLinks/, "the Studio's words, not a field name");

    // C: cancel, with the mouse or with Escape: the same, and focus goes back to where it was.
    await t.press(t.all("[data-testid=studio-confirm] button").find((b) => b.textContent === "Keep editing"));
    assert.equal(t.q("[data-testid=studio-confirm]"), null);
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => t.q("[data-testid=studio-confirm]") !== null);
    await t.harness.interact(() => { t.q("[data-testid=studio-confirm]")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(t.q("[data-testid=studio-confirm]"), null, "Escape is Keep editing, never Discard");
    assert.equal(t.shown(), true);
    await t.settle(60);
    assert.equal(t.harness.container.ownerDocument.activeElement, t.q("[data-testid=lab-signout]"), "focus is back on the button that asked");
    assert.equal(t.shown(), true, "still the same Studio");
    assert.equal(url()?.value, badLink, "the unsaved work is still there");
    assert.ok([...storage.held.values()].some((v) => v.includes("access_token")), "still signed in");
    const after = await control("state", "A");
    assert.equal(after.bio, stored, "nothing was saved by asking");
    assert.equal(after.revision, revisionBefore);

    // D: confirm.
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => t.q("[data-testid=studio-confirm]") !== null);
    await t.press(t.q("[data-testid=studio-discard]"));
    await t.until(() => !t.shown());
    await t.until(() => ![...storage.held.values()].some((v) => v.includes("access_token")));
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false);
    assert.equal(t.harness.container.innerHTML.includes(badLink), false);
    assert.match(t.q("[data-testid=draft-cover]")?.textContent ?? "", /^You’re signed outYour unsaved changes were discarded\. Nothing of your draft is kept in this tab\./);
    assert.equal(t.q("[data-testid=lab-signin] button[type=submit]")?.textContent, "Sign in", "a completed sign-out starts a new sign-in");
    assert.equal(t.q("[data-testid=draft-cover]")?.getAttribute("role"), "alert", "announced");
    assert.equal((await control("state", "A")).bio, stored, "the discarded work was never stored");

    // And it does not come back.
    await t.signIn(backend.identities.A.email, backend.identities.A.password);
    await t.until(t.shown);
    await t.openSection("story");
    assert.equal(t.field("data.bio")?.value, stored, "the draft is the stored one");
    assert.equal(t.q<HTMLButtonElement>("#undo")?.disabled, true, "no undo history survived");
    await t.done();
  });

  it("a deliberate sign-out with nothing waiting says so plainly, and a session that ends says its own, different, thing", async () => {
    const t = await mount();
    await asA(t);
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => !t.shown());
    await t.until(() => /You’re signed out/.test(t.q("[data-testid=draft-cover]")?.textContent ?? ""));
    assert.doesNotMatch(t.q("[data-testid=draft-cover]")?.textContent ?? "", /discarded|session ended/);

    await t.signIn(backend.identities.A.email, backend.identities.A.password);
    await t.until(t.shown);
    await t.openSection("story");
    await control("revoke", "A");
    await t.set(t.field("data.bio"), "Typed as the session ended.");
    await t.until(() => !t.shown());
    const words = t.q("[data-testid=draft-cover]")?.textContent ?? "";
    assert.match(words, /You’ve been signed out/);
    assert.match(words, /same account.*still here, as long as you don’t close or reload this page/);
    assert.doesNotMatch(words, /You’re signed out/);
    assert.equal(t.q("[data-testid=lab-signin] button[type=submit]")?.textContent, "Sign in again", "a session that ended asks to sign in again");
    // Nothing of the editor is on the page, and not one editing control: not disabled, absent.
    for (const gone of ["#device-slot", "#mode-slot", "#play", "#undo", "#redo", ".btn-publish", "main.work", "#panel", "iframe"]) assert.equal(t.q(gone), null, `${gone} is not rendered while nothing may be shown`);
    assert.equal(t.q("#save-state")?.textContent, "Signed out", "the top bar still says what is true");
    assert.equal(t.harness.container.innerHTML.includes("Typed as the session ended."), false, "kept in memory, not on the page");
    await t.done();
  });


  it("when the server's logout fails, the session is still cleared here, and the sign-out is reported as done only because it is", async () => {
    const storage = memory();
    const down = ((input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("/auth/v1/logout") ? Promise.reject(new TypeError("down")) : fetch(input, init))) as typeof fetch;
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} fetcher={down} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const until = async (done: () => boolean, ms = 4000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const q = (sel: string) => harness.container.querySelector<HTMLElement>(sel);
    await until(() => q("[data-testid=lab-signin]") !== null);
    const set = async (node: HTMLElement | null, value: string) => {
      await harness.interact(() => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    await set(q("input[type=email]"), backend.identities.A.email);
    await set(q("input[type=password]"), backend.identities.A.password);
    await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await until(() => q("main.work") !== null);
    await harness.interact(() => click(q("[data-testid=lab-signout]") ?? undefined));
    await until(() => q("main.work") === null && q("[data-testid=lab-signin]") !== null);
    assert.equal([...storage.held.values()].some((v) => v.includes("access_token")), false, "gone from this tab even though the server was down");
    assert.match(q("[data-testid=draft-cover]")?.textContent ?? "", /You’re signed out/);
    assert.equal(q("[data-testid=lab-signout-problem]"), null);
    assert.equal(harness.container.innerHTML.includes("Avery"), false);
    await harness.unmount();
  });

  it("when the session cannot be cleared at all, it says so, and never claims a sign-out that did not happen", async () => {
    const storage = memory();
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const until = async (done: () => boolean, ms = 4000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const q = (sel: string) => harness.container.querySelector<HTMLElement>(sel);
    await until(() => q("[data-testid=lab-signin]") !== null);
    const set = async (node: HTMLElement | null, value: string) => {
      await harness.interact(() => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    await set(q("input[type=email]"), backend.identities.B.email);
    await set(q("input[type=password]"), backend.identities.B.password);
    await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await until(() => q("main.work") !== null);
    storage.removeItem = () => { throw new Error("the store refuses"); };
    await harness.interact(() => click(q("[data-testid=lab-signout]") ?? undefined));
    await until(() => q("[data-testid=lab-signout-problem]") !== null);
    assert.equal(q("[data-testid=lab-signout-problem]")?.getAttribute("role"), "alert");
    assert.match(q("[data-testid=lab-signout-problem]")?.textContent ?? "", /You may still be signed in/);
    assert.doesNotMatch(harness.container.textContent ?? "", /You’re signed out|You’ve been signed out|Signed out|Nothing of your draft is kept/, "no false success anywhere on the page");
    assert.equal(q("[data-testid=draft-cover] h1")?.textContent, "The session was not ended");
    assert.equal(q("[data-testid=lab-signin]"), null, "no sign-in form for someone who is still signed in");
    assert.match(q("[data-testid=lab-account]")?.textContent ?? "", /session not ended/);
    assert.equal([...storage.held.values()].some((v) => v.includes("access_token")), true, "the session really is still held");
    assert.equal(q("main.work"), null, "nothing private is shown meanwhile");
    assert.match(q("[data-testid=lab-signout-problem]")?.textContent ?? "", /Reload the page/);
    await harness.unmount();
  });

  it("while the logout is still resolving there is no sign-in form, only a busy cover; it appears when the logout has finished", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => { if (String(input).includes("/auth/v1/logout")) await held; return fetch(input, init); }) as typeof fetch;
    const t = await mount(memory(), slow);
    await asA(t);
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => !t.shown());
    await t.settle(300);
    assert.equal(t.q("[data-testid=draft-cover] h1")?.textContent, "Signing out…");
    assert.equal(t.q("[data-testid=lab-signin]"), null, "nobody can sign in as another account meanwhile");
    assert.equal(t.q("[data-testid=lab-signout]"), null, "and nothing to press twice");
    assert.match(t.q("[data-testid=lab-account]")?.textContent ?? "", /signing out/);
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false);
    release();
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    assert.ok(t.q("[data-testid=lab-signin]"), "after the logout, the form");
    assert.match(t.q("[data-testid=draft-cover]")?.textContent ?? "", /You’re signed out/);
    await t.done();
  });

  it("when the editor refuses the sign-out, nothing is discarded, no sign-out is claimed, and the refusal is said", async () => {
    const storage = memory();
    const t = await mount(storage);
    await asA(t);
    await t.openSection("film");
    await t.press(t.q(".add-row"));
    await t.set(t.all<HTMLInputElement>(".list-row input")[1], "http://example.com/not-https");
    await t.until(() => t.kind() === "invalid");
    await t.press(t.q("[data-testid=lab-signout]"));
    await t.until(() => t.q("[data-testid=studio-confirm]") !== null);
    const revisionBefore = (await control("state", "A")).revision;
    // The athlete asks again while the first warning is still up, then answers the FIRST warning: the editor does not
    // confirm a check it has since been asked to redo (B2: one use, and refused if asked again).
    await t.harness.interact(() => {
      click(t.q("[data-testid=lab-signout]") ?? undefined);
      click(t.q("[data-testid=studio-discard]") ?? undefined);
    });
    await t.until(() => t.q("[data-testid=lab-signout-refused]") !== null);
    const refused = t.q("[data-testid=lab-signout-refused]");
    assert.equal(refused?.getAttribute("role"), "alert");
    assert.match(refused?.textContent ?? "", /did not go ahead, and nothing was discarded/);
    assert.equal(t.shown(), true, "the account and the Studio are as they were");
    assert.equal(t.all<HTMLInputElement>(".list-row input")[1]?.value, "http://example.com/not-https", "the unsaved work is still there");
    assert.ok([...storage.held.values()].some((v) => v.includes("access_token")), "still signed in");
    assert.equal((await control("state", "A")).revision, revisionBefore, "nothing was saved");
    assert.doesNotMatch(t.q("[data-testid=draft-cover]")?.textContent ?? "", /You’re signed out/, "a refusal is never reported as a sign-out");
    await t.done();
  });
});
