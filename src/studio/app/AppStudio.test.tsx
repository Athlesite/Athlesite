import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { act } from "react";

import { openLocalLab } from "@/dev/studio-lab/local/lab-client";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { AccountMenu } from "@/studio/app/AccountMenu";
import { AppStudio } from "@/studio/app/AppStudio";
import { PUBLISHING_CLOSED } from "@/studio/app/publish-port";
import { OTP_KEY, StudioSignIn } from "@/studio/app/StudioSignIn";
import { writeOtpMarker } from "@/components/auth/otp-marker";
import { startLocalBackend } from "../../../scripts/studio-lab/local-backend.mjs";
import { click, render } from "@/test-support/render";

/** The app's own Studio on the local backend (real SQL behind a stand-in Auth): what the app shows and does differently from the lab. */

Reflect.deleteProperty(globalThis, "BroadcastChannel"); // it would keep this process alive

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const BASE = normalizeForEditing({});
const CATALOG = lookCatalog();
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const DRAWN = async () => ({ srcDoc: "<!doctype html><title>drawn</title>" });
const memory = () => {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) };
};
const tools = (harness: Awaited<ReturnType<typeof render>>) => {
  const settle = async (ms = 60) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(20); }); };
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const until = async (done: () => boolean) => { for (let left = 8000; left > 0 && !done(); left -= 20) await settle(20); assert.ok(done(), harness.container.textContent?.slice(0, 400)); };
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const text = () => harness.container.textContent ?? "";
  return { settle, q, until, press, text };
};

describe("the app's Studio", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  async function mount() {
    const storage = memory();
    const make = () => openLocalLab({ url: backend.url, key: backend.key, storage });
    const first = make();
    assert.deepEqual(await first.signIn(backend.identities.A.email, backend.identities.A.password), { ok: true });
    await first.dispose();
    const harness = await render(<AppStudio base={BASE} catalog={CATALOG} open={make} render={DRAWN} autosave={FAST} />);
    const t = tools(harness);
    await t.until(() => t.q("main.work") !== null);
    return { ...t, done: () => harness.unmount(), harness };
  }

  it("shows the athlete's own draft, and none of the lab's words", async () => {
    const t = await mount();
    await t.press(t.q("[data-key=cover] .sec-open"));
    assert.equal(t.q<HTMLInputElement>('[data-fieldkey="data.firstName"] input')!.value, "Avery");
    assert.equal(t.q('[data-fieldkey="data.jerseyNumber"]'), null);
    for (const words of [/\bmock\b/i, /\blab account\b/i, /test athlete/i, /this computer only/i, /development only/i]) assert.doesNotMatch(t.harness.container.innerHTML, words);
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q("[data-key=stats] .sec-open"));
    assert.match(t.q("[data-testid=section-later]")!.textContent!, /isn’t part of the pilot yet/);
    await t.done();
  });

  it("reviews the page but cannot publish it, and asks no publisher", async () => {
    const t = await mount();
    const seen = backend.seen.length;
    await t.press(t.q(".btn-publish"));
    await t.until(() => (document.querySelector("dialog.pub")?.textContent ?? "").includes(PUBLISHING_CLOSED));
    const button = [...document.querySelectorAll<HTMLButtonElement>("dialog.pub button")].find((b) => b.textContent === "Publish")!;
    assert.equal(button.disabled, true);
    await t.press(button);
    await t.settle();
    assert.ok(!backend.seen.slice(seen).some((s: { path: string }) => /publication|publisher/.test(s.path)));
    await t.done();
  });

  it("signs out from the account menu, and then shows nothing of the draft", async () => {
    const t = await mount();
    await t.press(t.q("[data-testid=account-open]"));
    assert.equal(document.activeElement?.getAttribute("data-testid"), "sign-out");
    await t.press(t.q("[data-testid=sign-out]"));
    await t.until(() => t.q("[data-testid=studio-signin]") !== null);
    assert.ok(!t.text().includes("Avery"));
    assert.equal(t.q("[data-testid=account-open]"), null);
    await t.done();
  });

  it("says so when it cannot open", async () => {
    const harness = await render(<AppStudio base={BASE} catalog={CATALOG} open={() => { throw new Error("no settings"); }} render={DRAWN} />);
    assert.match(harness.container.querySelector("[role=alert]")!.textContent!, /couldn’t open right now/);
    await harness.unmount();
  });
});

describe("signing in to the Studio", () => {
  beforeEach(() => { Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: memory() }); });
  const show = async (startNew: boolean) => { const harness = await render(<StudioSignIn startNew={startNew} onSignedIn={() => undefined} />); const t = tools(harness); await t.settle(); return { ...t, done: () => harness.unmount() }; };

  it("a returning athlete gets the email box; someone new answers the age question first", async () => {
    const back = await show(false);
    assert.ok(back.q("input[type=email]"));
    await back.press(back.q("[data-testid=start-new]"));
    assert.equal(back.q("input[type=email]"), null);
    assert.ok(back.q("select"));
    await back.done();
    const fresh = await show(true);
    assert.deepEqual([fresh.q("input[type=email]"), fresh.q("select") !== null], [null, true]);
    await fresh.done();
  });

  it("after a reload the code box is back, with an empty email box beside it", async () => {
    writeOtpMarker(OTP_KEY, { at: Date.now() - 1000, newAccount: false });
    const t = await show(false);
    assert.ok(t.q("input[autocomplete=one-time-code]"));
    assert.equal(t.q<HTMLInputElement>("input[type=email]")!.value, "");
    await t.done();
  });
});

describe("the account menu", () => {
  const state = { signedIn: true, leaving: false, signOutProblem: "", refusal: "", signOut: () => undefined };
  it("opens on Sign out, and Escape closes it and gives the focus back", async () => {
    const focusRef = { current: null as HTMLButtonElement | null };
    const harness = await render(<AccountMenu state={state as never} focusRef={focusRef} />);
    const t = tools(harness);
    await t.press(focusRef.current);
    assert.ok(t.q("[data-testid=sign-out]"));
    await harness.interact(() => { document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(t.q("[data-testid=sign-out]"), null);
    assert.equal(document.activeElement, focusRef.current);
    await harness.unmount();
  });
  it("says what became of a sign-out that failed", async () => {
    const harness = await render(<AccountMenu state={{ ...state, signOutProblem: "Couldn’t sign out." } as never} focusRef={{ current: null }} />);
    assert.equal(harness.container.querySelector("[role=alert]")!.textContent, "Couldn’t sign out.");
    await harness.unmount();
  });
});
