import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { LabControls } from "@/dev/studio-lab/shell/LabControls";
import { StudioShell } from "@/studio/shell/StudioShell";
import type { RenderFn } from "@/studio/shell/preview";
import { createStudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";
import { waitUntil } from "@/test-support/wait-until";

/**
 * The Studio shell connected to the draft adapter over the lab's mock backend: the real shell, the real adapter, the
 * real draft editor and client, and a stand-in database. These are the browser-facing behaviors of slice 2.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fakeRender: RenderFn = async () => ({ srcDoc: "<p>page</p>" });
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const accounts = () => ({ A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) });
const base = () => normalizeForEditing({});
const NAME_A = String((EXAMPLES[slugs[0]].data as Record<string, unknown>).firstName);
const NAME_B = String((EXAMPLES[slugs[1]].data as Record<string, unknown>).firstName);

async function mount(options: { startAs?: "A" | "B" | null; latencyMs?: number; controls?: boolean; photo?: string } = {}) {
  const start = base();
  if (options.photo) start.data.heroPhotoUrl = options.photo;
  const connection: LabConnection = openLabConnection({ accounts: accounts(), base: start, startAs: options.startAs, latencyMs: options.latencyMs ?? 0, autosave: FAST });
  const harness = await render(
    <>
      <StudioShell athletes={[]} athlete="mock" profile={base()} catalog={catalog} render={fakeRender} timing={{ pauseMs: 20, saveMs: 10, renderMs: 10 }} connection={{ adapter: connection.adapter }} />
      {options.controls ? <LabControls mock={connection.mock} /> : null}
    </>
  );
  const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const type = async (node: Element | null, value: string) => {
    const proto = node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    await harness.interact(() => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node!.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  const openSection = async (key: string) => {
    if (!q(`[data-key=${key}] .sec-open`)) await press(q("[aria-label='Back to all sections']"));
    await press(q(`[data-key=${key}] .sec-open`));
  };
  const field = (key: string) => q<HTMLInputElement | HTMLTextAreaElement>(`[data-fieldkey="${key}"] :is(input,textarea)`);
  const status = () => q("#save-state")!.textContent ?? "";
  const kind = () => q("#save-state")!.getAttribute("data-kind");
  const shown = () => q("main.work") !== null;
  const cover = () => q("[data-testid=draft-cover]");
  const until = (done: () => boolean, ms?: number) => waitUntil(done, { what: done.toString(), ms, tick: () => settle(20), observe: () => `save state ${q("#save-state")?.getAttribute("data-kind") ?? "absent"}` });
  const done = async () => { connection.dispose(); await harness.unmount(); };
  const interact = (fn: () => void) => harness.interact(fn);
  return { connection, mock: connection.mock, harness, interact, settle, q, all, press, type, openSection, field, status, kind, shown, cover, until, done };
}

const row = (t: Awaited<ReturnType<typeof mount>>, account: "A" | "B" = "A") => t.mock.row(account)!;

/**
 * Another tab changes the draft, then the athlete types here, so this tab's save is made against a revision that is
 * already old. In that order on purpose: typed first, the autosave (20 ms) could land before the other tab's change on a
 * busy machine, and then there is rightly no conflict.
 */
async function typeAgainstAnotherTab(t: Awaited<ReturnType<typeof mount>>, changes: Parameters<LabConnection["mock"]["otherTabEdit"]>[1]) {
  await t.interact(() => t.mock.otherTabEdit("A", changes));
  await t.type(t.field("data.bio"), "Typed here.");
  await t.until(() => t.kind() === "conflict");
}

describe("the connected Studio: opening", () => {
  it("shows an opening cover first, then the signed-in athlete's own draft, and says it is a mock", async () => {
    const t = await mount();
    await t.until(t.shown);
    assert.equal(t.shown(), true);
    assert.equal(t.cover(), null);
    assert.equal(t.kind(), "saved");
    assert.match(t.status(), /Draft saved \(mock/);
    await t.openSection("cover");
    assert.equal(t.field("data.firstName")?.value, NAME_A, "A's own draft is in the fields");
    assert.equal(t.harness.container.innerHTML.includes(NAME_B), false, "and nothing of B is on the page");
    assert.equal(t.mock.state().saved.A, 0, "opening saved nothing");
    await t.done();
  });

  it("with nobody signed in, shows the cover and no Studio at all", async () => {
    const t = await mount({ startAs: null });
    await t.settle(200);
    assert.equal(t.shown(), false);
    assert.equal(t.q("[data-testid=draft-cover]")?.getAttribute("data-kind"), "signed-out");
    assert.equal(t.harness.container.querySelector("input, textarea, select, iframe"), null, "no field, no page");
    assert.equal(t.harness.container.innerHTML.includes(NAME_A) || t.harness.container.innerHTML.includes(NAME_B), false);
    await t.done();
  });
});

const unload = () => {
  const event = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("the connected Studio: defaults are not the athlete's work (browser finding 1)", () => {
  it("a draft just opened, or just saved, has no exceptions, no unsaved count, and does not stop the athlete leaving", async () => {
    const t = await mount();
    await t.until(t.shown);
    assert.equal(t.kind(), "saved");
    assert.doesNotMatch(t.status(), /exceptions/);
    assert.equal(t.q("#save-state")?.getAttribute("data-unsaved"), "0");
    assert.equal(unload(), false, "nothing was typed, so leaving loses nothing");
    await t.openSection("story");
    await t.type(t.field("data.bio"), "A saved change.");
    await t.until(() => t.kind() === "saved" && t.mock.state().saved.A === 1);
    assert.doesNotMatch(t.status(), /exceptions/);
    assert.equal(t.q("#save-state")?.getAttribute("data-unsaved"), "0");
    assert.equal(unload(), false, "and a successful save leaves nothing unsaved");
    await t.done();
  });

  it("a field the athlete does change that a draft cannot hold is still named, counted, and protected", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("cover");
    await t.type(t.field("data.jerseyNumber"), "88");
    await t.until(() => t.kind() === "saved");
    assert.match(t.status(), /with exceptions/);
    assert.notEqual(t.q("#save-state")?.getAttribute("data-unsaved"), "0");
    assert.equal(unload(), true, "leaving would lose the number");
    await t.press(t.q("[aria-controls=save-detail]"));
    assert.match(t.q("#save-detail")?.textContent ?? "", /jerseyNumber/);
    // Typed back to what it was: nothing of the athlete's is at risk any more.
    await t.type(t.field("data.jerseyNumber"), "");
    await t.settle(120);
    assert.doesNotMatch(t.status(), /exceptions/);
    assert.equal(unload(), false);
    await t.done();
  });
});

describe("the connected Studio: an account switch starts from the home screen (browser finding 5)", () => {
  it("B does not land on the screen A was on", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    assert.equal(t.q("#panel h2")?.textContent, "Story");
    await t.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.shown() && t.mock.state().who === "B");
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("#panel h2")?.textContent, "Your page", "the default screen");
    await t.done();
  });

  it("the screen is not remembered across a hidden spell either: nothing names where the last account was", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    assert.equal(t.harness.container.innerHTML.includes("Story"), false, "no section name of the last account while hidden");
    await t.interact(() => t.mock.signInAs("A"));
    await t.until(t.shown);
    assert.equal(t.q("#panel h2")?.textContent, "Your page");
    await t.done();
  });

  it("a conflict choice keeps the screen the athlete is on", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await typeAgainstAnotherTab(t, { bio: "Elsewhere." });
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Use the other version"));
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("#panel h2")?.textContent, "Story");
    await t.done();
  });
});

describe("the connected Studio: a conflict reload never carries a screen to the next account (review finding 1)", () => {
  it("conflict choice, then the session ends before the newer draft arrives, then another account signs in: home, not A's screen", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await typeAgainstAnotherTab(t, { bio: "Elsewhere." });
    // The newer draft cannot be read (the reload is in flight and failing), and then the session is gone.
    await t.interact(() => t.mock.setOffline(true));
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Use the other version"));
    await t.settle(200);
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    await t.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.shown() && t.mock.state().who === "B");
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("#panel h2")?.textContent, "Your page", "B starts at home, whatever screen A had open");
    await t.done();
  });

  it("the same draft after a conflict choice, with no identity change, still resumes the screen it was on", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await typeAgainstAnotherTab(t, { bio: "Elsewhere." });
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Use the other version"));
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("#panel h2")?.textContent, "Story");
    await t.done();
  });
});

describe("the connected Studio: work kept after a session ends is protected from leaving (review finding 3)", () => {
  /** A refused value: it is held, so it is unsaved work that the session ending leaves in this tab. */
  const hold = async (t: Awaited<ReturnType<typeof mount>>) => {
    await t.openSection("film");
    await t.press(t.q(".add-row"));
    await t.type(t.all<HTMLInputElement>(".list-row input")[1], "http://example.com/not-https");
    await t.until(() => t.kind() === "invalid");
  };

  it("the session ends with unsaved work: leaving warns, cancelling keeps it, and the same account gets it back", async () => {
    const t = await mount();
    await t.until(t.shown);
    await hold(t);
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    assert.match(t.q("[data-testid=draft-cover]")?.textContent ?? "", /as long as you don’t close or reload this page/, "it says the work lasts only while this page stays open");
    assert.equal(unload(), true, "navigation or a reload warns while the work is only in this tab's memory");
    // Cancelling the navigation is simply not leaving: the work is still held.
    assert.equal(unload(), true);
    await t.interact(() => t.mock.signInAs("A"));
    await t.until(t.shown);
    await t.openSection("film");
    assert.equal(t.all<HTMLInputElement>(".list-row input")[1]?.value, "http://example.com/not-https", "the same account gets its retained work back");
    await t.done();
  });

  it("nothing waiting, nothing to protect; a different account inherits neither the work nor the warning", async () => {
    const clean = await mount();
    await clean.until(clean.shown);
    await clean.interact(() => clean.mock.expireSession());
    await clean.until(() => !clean.shown());
    assert.equal(unload(), false);
    await clean.done();

    const t = await mount();
    await t.until(t.shown);
    await hold(t);
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    await t.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.shown() && t.mock.state().who === "B");
    await t.until(() => t.kind() === "saved");
    assert.equal(unload(), false, "B has nothing unsaved");
    await t.done();
  });

  it("a page reload really does lose it: a new connection holds nothing, and the old words are not promised again", async () => {
    const t = await mount();
    await t.until(t.shown);
    await hold(t);
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    t.connection.dispose();
    await t.done();
    const again = await mount({ startAs: null });
    await again.settle(200);
    assert.equal(unload(), false, "a reload starts with nothing held");
    assert.doesNotMatch(again.q("[data-testid=draft-cover]")?.textContent ?? "", /kept in this tab/);
    await again.done();
  });
});

describe("the connected Studio: the mock controls stay out of the way (browser finding 3)", () => {
  it("are folded away until asked for, and say so to assistive technology", async () => {
    const t = await mount({ controls: true });
    await t.until(t.shown);
    const toggle = t.q("[data-testid=lab-controls-toggle]");
    assert.ok(toggle);
    assert.equal(toggle?.getAttribute("aria-expanded"), "false");
    assert.equal(t.q("[data-testid=lab-controls-body]")?.hasAttribute("hidden"), true);
    await t.press(toggle);
    assert.equal(toggle?.getAttribute("aria-expanded"), "true");
    assert.equal(t.q("[data-testid=lab-controls-body]")?.hasAttribute("hidden"), false);
    await t.done();
  });
});

describe("the connected Studio: editing and saving", () => {
  it("saves a typed change after the pause, shows the progress honestly, and the database holds it", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.type(t.field("data.bio"), "A new story, typed here.");
    assert.equal(t.kind(), "unsaved", "typing is not saved");
    assert.equal(row(t).bio === "A new story, typed here.", false, "and the database does not have it yet");
    await t.until(() => t.kind() === "saved");
    assert.equal(t.kind(), "saved");
    assert.equal(row(t).bio, "A new story, typed here.");
    assert.equal(row(t).revision, 2);
    await t.done();
  });

  it("keeps a field a draft cannot hold on the page, and says it is not saved, even when everything else is", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("cover");
    await t.type(t.field("data.jerseyNumber"), "77");
    await t.until(() => t.kind() === "saved");
    assert.equal(t.field("data.jerseyNumber")?.value, "77", "still on the page");
    assert.match(t.status(), /with exceptions/);
    assert.equal(t.q("#save-state")?.getAttribute("data-unsaved") !== "0", true, "leaving would lose it");
    assert.equal(JSON.stringify(row(t)).includes("77"), false, "and the database has no such field");
    await t.press(t.q("[aria-controls=save-detail]"));
    assert.match(t.q("#save-detail")?.textContent ?? "", /jerseyNumber/);
    await t.done();
  });

  it("a save that got no answer is not found stored, kept as typed, and offered again; it is not retried by itself", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Typed while the connection is down.");
    await t.until(() => t.kind() === "not-confirmed");
    assert.equal(t.kind(), "not-confirmed");
    assert.equal(row(t).bio === "Typed while the connection is down.", false);
    assert.equal(t.field("data.bio")?.value, "Typed while the connection is down.");
    const again = t.all("button.link-btn").find((b) => b.textContent === "Save again");
    assert.ok(again, "the athlete can try again");
    await t.settle(200);
    assert.equal(t.kind(), "not-confirmed", "nothing was sent again by itself");
    await t.press(again);
    await t.until(() => t.kind() === "saved");
    assert.equal(row(t).bio, "Typed while the connection is down.");
    await t.done();
  });

  it("a save whose answer is lost is not called saved until it is read back", async () => {
    const t = await mount();
    await t.until(t.shown);
    const kinds: string[] = [];
    t.connection.adapter.onChange((view) => { if (kinds.at(-1) !== view.status.kind) kinds.push(view.status.kind); });
    await t.interact(() => t.mock.nextSave("lose-answer"));
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Stored, but nobody heard.");
    await t.until(() => t.kind() === "saved" && t.mock.state().saved.A === 1);
    const first = kinds.indexOf("unsaved");
    const last = kinds.lastIndexOf("saved");
    assert.ok(first >= 0 && last > first, kinds.join(" > "));
    assert.equal(kinds.slice(first, last).includes("saved"), false, "never 'saved' before the read-back: " + kinds.join(" > "));
    assert.ok(kinds.slice(first, last).includes("checking"), "it said it was checking: " + kinds.join(" > "));
    assert.equal(row(t).bio, "Stored, but nobody heard.");
    assert.equal(t.mock.state().saved.A, 1, "and it was sent once, not again");
    await t.done();
  });

  it("a field the database refuses stays on the page, is not saved, and is not 'saved'", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.interact(() => t.mock.nextSave("refuse"));
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Refused by the database.");
    await t.until(() => t.kind() !== "unsaved" && t.kind() !== "saving");
    assert.notEqual(t.kind(), "saved");
    assert.equal(t.field("data.bio")?.value, "Refused by the database.");
    assert.equal(row(t).bio === "Refused by the database.", false);
    await t.done();
  });
});

describe("the connected Studio: identity and sessions", () => {
  it("a session that ends hides the draft at once and keeps what was typed for the same account", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.type(t.field("data.bio"), "Typed before the session ended.");
    await t.until(() => t.kind() === "not-confirmed");
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    assert.equal(t.shown(), false, "the Studio is gone from the page");
    assert.equal(t.harness.container.innerHTML.includes("Typed before the session ended."), false, "and so is what was typed");
    assert.equal(t.harness.container.innerHTML.includes(NAME_A), false);
    assert.ok(t.cover(), "a cover says why");
    assert.equal(row(t).bio === "Typed before the session ended.", false, "nothing was sent while signed out");

    await t.interact(() => t.mock.signInAs("A"));
    await t.until(t.shown);
    assert.equal(t.shown(), true);
    await t.openSection("story");
    assert.equal(t.field("data.bio")?.value, "Typed before the session ended.", "the same account gets its words back");
    assert.equal(t.kind(), "not-confirmed", "and the save that got no answer is still not sent by itself");
    await t.press(t.all("button.link-btn").find((b) => b.textContent === "Save again"));
    await t.until(() => t.kind() === "saved", 3000);
    assert.equal(row(t).bio, "Typed before the session ended.");
    await t.done();
  });

  it("another account never sees the first one's draft, or what it had typed", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.type(t.field("data.bio"), "A's private words.");
    await t.until(() => t.kind() === "not-confirmed");
    await t.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.shown() && t.mock.state().who === "B");
    await t.until(() => t.kind() === "saved");
    await t.openSection("cover");
    assert.equal(t.field("data.firstName")?.value, NAME_B, "B's own draft");
    const page = t.harness.container.innerHTML + [...t.all("input, textarea")].map((n) => (n as HTMLInputElement).value).join("|");
    assert.equal(page.includes("A's private words."), false, "nothing A typed is on the page");
    assert.equal(page.includes(NAME_A), false, "nor anything of A's draft");
    await t.openSection("story");
    assert.notEqual(t.field("data.bio")?.value, "A's private words.");
    await t.settle(200);
    assert.equal(row(t, "B").bio === "A's private words.", false, "nothing of A is written to B");
    assert.equal(row(t, "A").bio === "A's private words.", false, "and it was never saved for A either");
    await t.done();
  });

  it("a confirmed sign-out would clear the page: the Studio is withheld while nobody is signed in", async () => {
    const t = await mount({ controls: true });
    await t.until(t.shown);
    await t.press(t.all("[data-testid=lab-controls] button").find((b) => b.textContent === "Session expires"));
    await t.until(() => !t.shown());
    assert.equal(t.q("[data-testid=lab-who]")?.textContent?.includes("nobody"), true);
    assert.equal(t.cover()?.getAttribute("role"), "alert");
    assert.ok(t.all("button").some((b) => b.textContent === "Check who is signed in"));
    await t.done();
  });
});

describe("the connected Studio: a draft changed somewhere else", () => {
  async function conflicted() {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await typeAgainstAnotherTab(t, { bio: "Typed elsewhere.", first_name: "Elsewhere" });
    assert.equal(t.kind(), "conflict");
    return t;
  }

  it("asks, in words, which version to keep, and sends nothing more until it is answered", async () => {
    const t = await conflicted();
    const banner = t.q("[data-testid=conflict]");
    assert.equal(banner?.getAttribute("role"), "alertdialog");
    assert.ok(banner?.getAttribute("aria-labelledby") && banner.getAttribute("aria-describedby"));
    const buttons = t.all("[data-testid=conflict] button").map((b) => (b.firstChild?.textContent ?? "").trim());
    assert.deepEqual(buttons, ["Keep what I typed here", "Use the other version"]);
    // Willy's wording, verbatim, for the two choices and what each does.
    assert.equal(t.q("#conflict-title")?.textContent, "Your page changed in another tab");
    assert.equal(t.q("#conflict-body")?.textContent?.trim(), "Saving is paused here so nothing gets overwritten. Pick the version to keep.");
    assert.deepEqual(t.all("[data-testid=conflict] button small").map((s) => s.textContent), ["Your changes go on top. Anything you didn’t touch keeps the other tab’s edits.", "What you typed in this tab is dropped."]);
    assert.equal(t.q("#save-state")?.textContent, "Changed in another tab", "the top bar says it in its own short words");
    const before = t.mock.state().saved.A;
    await t.settle(250);
    assert.equal(t.mock.state().saved.A, before);
    assert.equal(t.field("data.bio")?.value, "Typed here.", "what was typed is kept");
    await t.done();
  });

  it("'Use the other version' loads the newer draft, drops what was typed, and starts the history afresh", async () => {
    const t = await conflicted();
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Use the other version"));
    await t.until(() => t.kind() === "saved");
    assert.equal(t.q("[data-testid=conflict]"), null);
    await t.openSection("story");
    assert.equal(t.field("data.bio")?.value, "Typed elsewhere.");
    assert.equal(t.q<HTMLButtonElement>("#undo")?.disabled, true, "history belonged to the profile before");
    assert.equal(row(t).bio, "Typed elsewhere.");
    await t.done();
  });

  it("'Keep my changes' sends what was typed over the newer draft and brings in the rest of theirs", async () => {
    const t = await conflicted();
    await t.press(t.all("[data-testid=conflict] button").find((b) => (b.firstChild?.textContent ?? "").trim() === "Keep what I typed here"));
    await t.until(() => t.kind() === "saved" && row(t).bio === "Typed here.", 3000);
    assert.equal(row(t).bio, "Typed here.");
    assert.equal(row(t).first_name, "Elsewhere", "their other change was kept");
    await t.done();
  });
});

describe("the connected Studio: the Sideline cover", () => {
  const radio = (t: Awaited<ReturnType<typeof mount>>, label: string) => t.all("[role=radio]").find((n) => (n.querySelector(".look-name")?.textContent ?? n.textContent ?? "").trim().startsWith(label));

  it("chosen in the Studio, it is stored by its own name and is Sideline again when the draft is opened afresh", async () => {
    const t = await mount();
    await t.until(t.shown);
    if (!t.q(".design-open")) await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".design-open"));
    await t.press(radio(t, "Highlight"));
    await t.openSection("cover");
    const sideline = radio(t, "Sideline");
    assert.ok(sideline, "the Highlight look offers Sideline (design-v1.6)");
    await t.press(sideline);
    await t.until(() => t.mock.state().saved.A > 0 && (t.mock.row("A")!.design_settings as unknown as { look: string }).look === "highlight" && t.kind() === "saved", 3000);
    const stored = t.mock.row("A")!.design_settings as unknown as { look: string; layout: { cover: string } };
    assert.equal(stored.look, "highlight");
    assert.equal(stored.layout.cover, "sideline");

    // Opened afresh: the Studio reads the draft back and the Sideline choice is selected again.
    t.connection.adapter.reload();
    await t.until(() => t.shown() && t.kind() === "saved");
    await t.settle(120);
    await t.openSection("cover");
    assert.equal(radio(t, "Sideline")?.getAttribute("aria-checked"), "true", "Sideline is selected after a reload");
    await t.done();
  });

  it("darkening the photo and Motion are stored, and are still as chosen when the draft is opened afresh", async () => {
    const t = await mount({ photo: "assets/img/jordan-bell.webp" });
    await t.until(t.shown);
    const stored = () => t.mock.row("A")!.design_settings as unknown as { look: string; motion: string; layout: { cover: string; shade: boolean } };
    const darken = () => t.all("[role=switch]").find((n) => /^Darken the photo/.test(n.textContent ?? "")) as HTMLButtonElement;
    const design = async () => { if (!t.q(".design-open")) await t.press(t.q("[aria-label='Back to all sections']")); await t.press(t.q(".design-open")); };
    await design();
    await t.press(radio(t, "Cinematic"));
    await t.press(radio(t, "Off"));
    await t.openSection("cover");
    assert.equal(darken().disabled, false);
    assert.equal(darken().getAttribute("aria-checked"), "true", "on until turned off");
    await t.press(darken());
    await t.until(() => stored().layout.shade === false && stored().motion === "off" && t.kind() === "saved", 3000);
    assert.match(t.q("[data-testid=shade-note]")!.textContent ?? "", /as shot/);

    t.connection.adapter.reload();
    await t.until(() => t.shown() && t.kind() === "saved");
    await t.settle(120);
    await t.openSection("cover");
    assert.equal(darken().getAttribute("aria-checked"), "false", "still off after a reload");
    await design();
    assert.equal(radio(t, "Off")?.getAttribute("aria-checked"), "true", "Motion is still Off");
    assert.ok(!t.connection.adapter.view().status.notStored.some((name) => /motion|shade/.test(name)));

    // A cover that keeps the words off the photo has nothing to darken.
    await t.press(radio(t, "Highlight"));
    await t.openSection("cover");
    assert.equal(darken().disabled, true);
    assert.match(t.q("[data-testid=shade-note]")!.textContent ?? "", /nothing to darken/);
    await t.done();
  });

  it("a second session reading the same draft gets the Studio's own word for it, and sends nothing for reading", async () => {
    const t = await mount();
    await t.until(t.shown);
    const before = t.mock.sent.length;
    const second = createStudioDraftAdapter({ deps: { backend: t.mock.backend, auth: t.mock.auth, creations: t.mock.creations, autosave: FAST }, base: base() as unknown as StudioProfile, mock: true });
    for (let i = 0; i < 60 && !second.view().studio; i += 1) await sleep(10);
    assert.ok(second.view().studio);
    second.dispose();
    assert.equal(t.mock.sent.length, before, "reading sent nothing");
    await t.done();
  });
});

describe("the connected Studio: layouts and accessibility", () => {
  it("the save line is a polite live region, and a phone keeps the connection", async () => {
    const t = await mount();
    await t.until(t.shown);
    assert.equal(t.q("#save-state")?.getAttribute("aria-live"), "polite");
    await t.press(t.all("[role=radio]").find((n) => (n.textContent ?? "").trim() === "Phone"));
    assert.equal(t.q("[data-testid=studio-shell]")?.getAttribute("data-device"), "phone");
    assert.equal(t.kind(), "saved");
    assert.ok(t.q("#save-state")?.getAttribute("data-short"), "a short form is there for narrow screens");
    await t.done();
  });

  it("the cover for a hidden draft is announced and holds no draft text", async () => {
    const t = await mount({ startAs: null });
    await t.settle(200);
    const cover = t.cover();
    assert.ok(cover);
    assert.equal(cover?.getAttribute("role"), "alert");
    assert.equal((cover?.textContent ?? "").includes(NAME_A), false);
    assert.equal(cover?.querySelector("h1") !== null, true, "it has a heading");
    assert.equal(t.all("button.link-btn").some((b) => b.textContent === "Check sign-in"), false, "the cover offers the action; the narrow top bar does not repeat it");
    await t.done();
  });
});

describe("the connected Studio: a review is of one stored revision (design-v1.11 section 4)", () => {
  const dialog = (t: Awaited<ReturnType<typeof mount>>) => t.q("[data-testid=publish-review]");
  const target = (t: Awaited<ReturnType<typeof mount>>) => dialog(t)?.getAttribute("data-reviewed-revision") ?? null;

  it("it keeps the revision from when it opened, never a later one another tab stored", async () => {
    const t = await mount();
    await t.until(() => t.shown() && t.kind() === "saved");
    const opened = row(t).revision;
    await t.press(t.q(".btn-publish"));
    assert.equal(target(t), String(opened));
    await t.interact(() => t.mock.otherTabEdit("A", { bio: "Typed elsewhere." }));
    await t.interact(() => { document.dispatchEvent(new window.Event("visibilitychange")); });
    await t.settle(200);
    assert.ok(row(t).revision > opened);
    assert.equal(target(t), String(opened), "the database would refuse this one, which is the point: it is not what is stored now");
    await t.done();
  });

  it("opened on a page still being saved, it names nothing until that same page is stored", async () => {
    const t = await mount();
    await t.until(() => t.shown() && t.kind() === "saved");
    await t.openSection("story");
    const before = row(t).revision;
    // Offline, so the save cannot land before the review opens however slow the machine is.
    await t.interact(() => t.mock.setOffline(true));
    await t.type(t.field("data.bio"), "Typed just now.");
    await t.press(t.q(".btn-publish"));
    assert.equal(target(t), null);
    assert.ok(t.q("[data-testid=review-unsaved]"), "and it says why");
    await t.interact(() => t.mock.setOffline(false));
    await act(async () => { await t.connection.adapter.retry(); });
    await t.until(() => target(t) !== null);
    assert.equal(row(t).bio, "Typed just now.");
    assert.equal(target(t), String(row(t).revision));
    assert.ok(row(t).revision > before);
    assert.equal(t.q("[data-testid=review-unsaved]"), null);
    assert.equal(t.q("[data-testid=review-stale]"), null, "the page is the one reviewed");
    await t.done();
  });

  it("the session ending, or another account, drops it for good", async () => {
    const t = await mount();
    await t.until(() => t.shown() && t.kind() === "saved");
    await t.press(t.q(".btn-publish"));
    assert.ok(dialog(t));
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    assert.equal(dialog(t), null, "nothing of the page stays over the cover");
    await t.interact(() => t.mock.signInAs("A"));
    await t.until(t.shown);
    assert.equal(dialog(t), null, "and it does not come back with the same account");
    await t.press(t.q(".btn-publish"));
    await t.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.shown() && t.mock.state().who === "B");
    assert.equal(dialog(t), null, "nor over another account's page");
    await t.done();
  });
});

describe("opening an example or another page never costs the athlete their draft (design-v1.11 section 4)", () => {
  it("connected, there is no way to put an example in the draft's place, and an example opened beside it is never sent", async () => {
    const t = await mount();
    await t.until(() => t.shown() && t.kind() === "saved");
    const before = structuredClone(row(t));
    assert.equal(t.q(".test-pick"), null, "no athlete or example picker over a real draft");
    const example = await render(
      <StudioShell athletes={slugs.map((slug) => ({ slug, name: slug }))} athlete={slugs[1]} profile={accounts().B} catalog={catalog} render={fakeRender} timing={{ pauseMs: 20, saveMs: 10, renderMs: 10 }} />
    );
    const bio = async () => {
      await example.interact(() => click(example.container.querySelector("[data-key=story] .sec-open") ?? undefined));
      return example.container.querySelector<HTMLTextAreaElement>('[data-fieldkey="data.bio"] textarea');
    };
    const box = await bio();
    assert.ok(box);
    await t.type(box, "Written on the example.");
    await t.settle(250);
    await example.unmount();
    await t.settle(100);
    assert.deepEqual(row(t), before, "the stored draft is untouched");
    assert.equal(t.mock.state().saved.A, 0, "nothing was sent");
    await t.done();
  });
});
