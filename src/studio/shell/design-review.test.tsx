import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { Seg } from "@/studio/shell/controls";
import { StudioShell } from "@/studio/shell/StudioShell";
import type { RenderFn } from "@/studio/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * The shared Studio polish from Willy's review of the connected Studio: wording by state, an inline message only for a field the
 * editor names, no editing controls while nothing may be shown, a bio that grows, Film controls inside their cards, and a size
 * switch whose selected label is always readable. The real shell, adapter, editor and client over the lab's mock backend.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fakeRender: RenderFn = async () => ({ srcDoc: "<p>page</p>" });
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const NAME_A = String((EXAMPLES[slugs[0]].data as Record<string, unknown>).firstName);

async function mount(options: { startAs?: "A" | "B" | null; latencyMs?: number } = {}) {
  const connection: LabConnection = openLabConnection({
    accounts: { A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) },
    base: normalizeForEditing({}),
    startAs: options.startAs,
    latencyMs: options.latencyMs ?? 0,
    autosave: FAST,
  });
  const harness = await render(
    <StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={fakeRender} timing={{ pauseMs: 20, saveMs: 10, renderMs: 10 }} connection={{ adapter: connection.adapter }} />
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
  const kind = () => q("#save-state")!.getAttribute("data-kind");
  const shown = () => q("main.work") !== null;
  const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
  const done = async () => { connection.dispose(); await harness.unmount(); };
  return { connection, mock: connection.mock, harness, interact: harness.interact, settle, q, all, press, type, openSection, field, kind, shown, until, done };
}

/** Everything that edits, or shows a draft's page, while the Studio is open. */
const EDITING = ["#device-slot", "#mode-slot", "#play", "#undo", "#redo", ".btn-publish", "main.work", "#panel", "iframe", ".pv-size"];

describe("the top bar and the sentences under it", () => {
  it("a save the draft refuses as a whole is a general error: the status says so, and no field is blamed", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.interact(() => t.mock.nextSave("refuse"));
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Refused by the database.");
    await t.until(() => t.kind() !== "unsaved" && t.kind() !== "saving");
    assert.notEqual(t.kind(), "saved");
    assert.equal(t.q("#save-state")?.textContent, "Some changes didn’t save");
    assert.equal(t.q("#save-state")?.getAttribute("data-short"), "Didn’t save", "the compact form for a narrow bar");
    assert.equal(t.all("[data-testid=field-refused]").length, 0, "the database named no field, so none is blamed");
    assert.equal(t.field("data.bio")?.value, "Refused by the database.", "the text is still there");
    await t.done();
  });

  it("a field the draft's own checks refuse says so beside that field, keeps its text, and clears when it is fixed", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    const refused = "Longer than a draft can store. ".repeat(400);
    await t.type(t.field("data.bio"), refused);
    await t.until(() => t.kind() === "invalid");
    assert.equal(t.kind(), "invalid");
    const message = t.q("[data-fieldkey='data.bio'] [data-testid=field-refused]");
    assert.equal(message?.textContent, "This didn’t save. Your text is still here.");
    assert.equal(t.field("data.bio")?.getAttribute("aria-invalid"), "true");
    assert.equal(t.field("data.bio")?.getAttribute("aria-describedby"), message?.id, "announced with the field");
    assert.equal(t.field("data.bio")?.value, refused, "kept exactly as typed");
    assert.equal(t.q("#save-state")?.textContent, "Some changes didn’t save");
    assert.equal(t.all("[data-testid=field-refused]").length, 1, "one field, one message");
    // Nothing else on the page is blamed, and there is no per-field retry that could not work.
    assert.equal(t.all("[data-fieldkey] button").length, 0);
    await t.type(t.field("data.bio"), "A bio a draft can store.");
    await t.until(() => t.kind() === "saved");
    assert.equal(t.all("[data-testid=field-refused]").length, 0, "gone the moment it is fixed");
    assert.equal(t.field("data.bio")?.getAttribute("aria-invalid"), null);
    await t.done();
  });

  it("conflict, failed save and unknown outcome never read as success, in the bar or in the details", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.type(t.field("data.bio"), "Typed with no answer.");
    await t.until(() => t.kind() === "not-confirmed");
    assert.equal(t.q("#save-state")?.textContent, "Some changes didn’t save");
    assert.equal(t.q("#save-state")?.getAttribute("data-state"), "error");
    assert.doesNotMatch(t.q("#save-detail")?.textContent ?? "", /^Draft saved/);
    assert.ok(t.all("button").some((b) => b.textContent === "Save again"), "retry is offered, because retrying this really can work");
    await t.done();
  });
});

describe("narrow bars", () => {
  it("show the compact status for an error, keep the details link off Publish, and keep the status phrase monospace", async () => {
    const { readFileSync } = await import("node:fs");
    const studio = readFileSync(new URL("./studio.css", import.meta.url), "utf8");
    const bar = readFileSync(new URL("./bar.css", import.meta.url), "utf8");
    const connected = readFileSync(new URL("./connected.css", import.meta.url), "utf8");
    // design-v1.11: the status reads in the interface font, and at narrow widths an error shows `data-short`.
    assert.match(bar, /\.save-state\[data-state=error\]::after\{content:attr\(data-short\);font-size:12px\}/);
    assert.match(bar, /\.bar \.save-state\{[^}]*font:500 12px\/14px Geist,system-ui/);
    // The explanation is in the details, in the interface font: no rule makes it monospace.
    assert.doesNotMatch(connected + studio + bar, /#save-detail[^{}]*\{[^}]*Geist Mono/);
  });

  it("every state that shows in the narrow bar has a compact form that is short and honest", async () => {
    const t = await mount();
    await t.until(t.shown);
    assert.equal(t.q("#save-state")?.getAttribute("data-short"), "Saved (mock)", "a mock is never called saved plainly");
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Typed with no answer.");
    await t.until(() => t.kind() === "not-confirmed");
    const short = t.q("#save-state")?.getAttribute("data-short") ?? "";
    assert.equal(short, "Didn’t save");
    assert.ok(short.length <= 14, "fits beside Undo, Redo and Publish");
    await t.done();
  });
});

describe("while nothing may be shown, nothing of the editor is", () => {
  it("opening the draft: the cover and the status only", async () => {
    const t = await mount({ latencyMs: 200 });
    assert.equal(t.shown(), false);
    for (const gone of EDITING) assert.equal(t.q(gone), null, `${gone} is absent while the draft opens`);
    assert.ok(t.q("[data-testid=draft-cover]"));
    assert.ok(t.q("#save-state"));
    await t.done();
  });

  it("a first visit says to sign in, offers no editing control, and shows no draft", async () => {
    const t = await mount({ startAs: null });
    await t.until(() => t.q("[data-testid=draft-cover]") !== null);
    assert.equal(t.q("[data-testid=draft-cover] h1")?.textContent, "Sign in to edit your page");
    assert.equal(t.q("[data-testid=draft-cover] p")?.textContent, "Your Studio opens after you sign in.");
    assert.equal(t.q("#save-state")?.textContent, "Signed out");
    for (const gone of EDITING) assert.equal(t.q(gone), null, `${gone} is absent when signed out`);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A), false);
    await t.done();
  });

  it("a session that ends removes every control and every trace of the page at once, and returns them when the same account signs in", async () => {
    const t = await mount();
    await t.until(t.shown);
    for (const present of ["#device-slot", "#mode-slot", "#play", "#undo", "#redo", ".btn-publish", "main.work"]) assert.ok(t.q(present), `${present} is there while the Studio is open`);
    await t.openSection("story");
    await t.type(t.field("data.bio"), "Typed as the session ended.");
    await t.interact(() => t.mock.expireSession());
    await t.until(() => !t.shown());
    assert.equal(t.q("[data-testid=draft-cover] h1")?.textContent, "You’ve been signed out");
    assert.equal(t.q("#save-state")?.textContent, "Signed out");
    for (const gone of EDITING) assert.equal(t.q(gone), null, `${gone} is absent behind the signed-out cover`);
    const page = t.harness.container.innerHTML + [...t.all("input, textarea")].map((n) => (n as HTMLInputElement).value).join("|");
    assert.equal(page.includes(NAME_A), false, "no private draft behind the cover");
    assert.equal(page.includes("Typed as the session ended."), false, "kept in memory, not on the page");
    await t.interact(() => t.mock.signInAs("A"));
    await t.until(t.shown);
    for (const present of ["#device-slot", "#mode-slot", "#play", "#undo", "#redo", ".btn-publish"]) assert.ok(t.q(present), `${present} is back`);
    await t.done();
  });

  it("another account signed in: the same, and nothing of the first account's work is mentioned", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    await t.interact(() => t.mock.nextSave("no-answer"));
    await t.type(t.field("data.bio"), "A's words.");
    await t.until(() => t.kind() === "not-confirmed");
    await t.interact(() => t.mock.signInAs(null));
    await t.until(() => !t.shown());
    for (const gone of EDITING) assert.equal(t.q(gone), null, gone);
    assert.equal(t.harness.container.innerHTML.includes("A's words."), false);
    await t.done();
  });
});

describe("the bio grows with what is written", () => {
  it("is as tall as its text, and shrinks again", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("story");
    // jsdom has no layout (each render makes a fresh window), so the text's height is given here: 20px a line, no border.
    const win = t.harness.container.ownerDocument.defaultView as unknown as Window & typeof globalThis;
    Object.defineProperty(win.HTMLTextAreaElement.prototype, "scrollHeight", { configurable: true, get(this: HTMLTextAreaElement) { return 20 * Math.max(1, this.value.split("\n").length); } });
    const bio = () => t.field("data.bio") as HTMLTextAreaElement;
    await t.type(bio(), "one");
    assert.equal(bio().style.height, "20px");
    await t.type(bio(), Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"));
    assert.equal(bio().style.height, "240px", "twelve lines, twelve lines tall");
    await t.type(bio(), "one\ntwo");
    assert.equal(bio().style.height, "40px", "and back down when text is removed");
    assert.equal(bio().value, "one\ntwo", "the text is the athlete's, untouched");
    await t.done();
  });
});

describe("Film rows keep their controls inside their cards", () => {
  it("each card holds its fields, its note and its three controls, in reading order, with names, and moving works", async () => {
    const t = await mount();
    await t.until(t.shown);
    await t.openSection("film");
    await t.press(t.q(".add-row"));
    await t.press(t.q(".add-row"));
    await t.type(t.all<HTMLInputElement>(".list-row input")[0], "First");
    await t.type(t.all<HTMLInputElement>(".list-row input")[2], "Second");
    const rows = t.all(".list-row");
    assert.ok(rows.length >= 2);
    for (const [i, card] of rows.entries()) {
      assert.equal(card.getAttribute("role"), "group");
      assert.match(card.getAttribute("aria-label") ?? "", new RegExp(`${i + 1}$`));
      const order = [...card.children].map((child) => child.className.split(" ")[0]);
      assert.deepEqual(order, ["row-fields", "row-note", "row-tools"], "reading and tab order: fields, then the note, then the controls");
      const tools = [...card.querySelectorAll<HTMLButtonElement>(".row-tools button")];
      assert.deepEqual(tools.map((b) => b.getAttribute("aria-label")), ["Move up", "Move down", "Remove"], "named, so a screen reader can tell them apart");
      assert.equal(tools[0].disabled, i === 0, "the first card cannot move up");
      assert.equal(tools[1].disabled, i === rows.length - 1, "the last card cannot move down");
      assert.ok(tools.every((b) => card.contains(b)), "inside its own card");
    }
    // Moving a card down moves its words with it.
    const first = () => t.all<HTMLInputElement>(".list-row")[0].querySelector<HTMLInputElement>("input")!;
    assert.equal(first().value, "First");
    await t.press(t.all<HTMLButtonElement>(".list-row")[0].querySelector(".row-down"));
    assert.equal(first().value, "Second");
    await t.press(t.all<HTMLButtonElement>(".list-row")[0].querySelector(".row-remove"));
    assert.equal(t.all(".list-row").length, rows.length - 1);
    await t.done();
  });

  it("the stylesheet puts the controls on the card's last line, beside the note", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("./connected.css", import.meta.url), "utf8");
    assert.match(css, /\.list-row:has\(> \.row-note\) > \.row-tools \{[^}]*grid-column: 2; grid-row: 2;/);
    assert.match(css, /\.list-row:has\(> \.row-note\) > \.row-note \{[^}]*grid-column: 1; grid-row: 2;/);
  });
});

describe("a size switch that starts hidden is readable when it appears", () => {
  it("measures its pill when it first gets a size, not only when it mounts", async () => {
    // The switch above the page is hidden (no size) until a phone shows the visitor view. The selected label is white, so a pill
    // measured as nothing left it unreadable on the pale bar.
    let notify: (() => void) | null = null;
    const originalObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { constructor(callback: () => void) { notify = callback; } observe() {} disconnect() {} };
    const harness = await render(<Seg label="Preview size" value="desktop" items={[{ id: "desktop", label: "Desktop" }, { id: "phone", label: "Phone" }]} onPick={() => {}} />);
    try {
      const pill = () => harness.container.querySelector<HTMLElement>(".pill")!;
      assert.equal(pill().style.display, "none", "no size yet, so nothing is drawn under the label");
      // Now it has a size (jsdom has no layout, so it is given).
      const win = harness.container.ownerDocument.defaultView as unknown as Window & typeof globalThis;
      Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 80 });
      Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 30 });
      await harness.interact(() => notify?.());
      assert.equal(pill().style.display, "", "it is drawn once the switch has a size");
      assert.equal(pill().style.width, "80px");
      assert.equal(pill().style.height, "30px");
    } finally {
      await harness.unmount();
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = originalObserver;
    }
  });
});
