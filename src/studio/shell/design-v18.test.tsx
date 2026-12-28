import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { StudioShell } from "@/studio/shell/StudioShell";
import { nextStep } from "@/studio/shell/panel";
import type { RenderFn } from "@/studio/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * design-v1.8 in the Studio shell (Astra's round 3, as Willy approved it): the one next step (A1), what a visitor can
 * see and what only the athlete sees (A2), and the phone sheet's tap controls (A4). A3 (the five covers with the
 * athlete's own photo) is not ported: see docs/proposals/studio-slice2-lab.md.
 */

const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fakeRender: RenderFn = async () => ({ srcDoc: "<p>page</p>" });
const person = (data: Record<string, unknown> = {}, design: Record<string, unknown> = {}): Profile =>
  normalizeForEditing({ data: { firstName: "Ada", lastName: "Fiction", slug: "ada", sport: "basketball", highlightLinks: [], bio: "", ...data }, design });
const GOOD = "https://www.hudl.com/video/3/1/abc";

describe("A1: one next step, from what a visitor would see", () => {
  it("goes through sport, a film link that works, an intro, and then the public page", () => {
    assert.deepEqual(nextStep(person({ sport: "" })).text, "Choose your sport");
    assert.equal(nextStep(person()).text, "Add a film link");
    assert.equal(nextStep(person({ highlightLinks: [{ label: "Only a title", url: "" }] })).text, "Add a film link", "a title alone does not count");
    assert.equal(nextStep(person({ highlightLinks: [{ label: "Wrong kind", url: "http://example.com/x" }] })).text, "Add a film link", "a link the rule refuses does not count");
    assert.equal(nextStep(person({ highlightLinks: [{ label: "Good", url: GOOD }] })).text, "Write your intro");
    assert.equal(nextStep(person({ highlightLinks: [{ label: "Good", url: GOOD }], bio: "Hello." })).text, "Check your public page");
  });

  it("skips a section the athlete hid on purpose", () => {
    assert.equal(nextStep(person({}, { hidden: ["film"] })).text, "Write your intro");
    assert.equal(nextStep(person({}, { hidden: ["film", "story"] })).text, "Check your public page");
  });
});

async function mount(profile: Profile) {
  const harness = await render(<StudioShell athletes={[{ slug: "ada", name: "Ada" }]} athlete="ada" profile={profile} catalog={catalog} render={fakeRender} timing={{ pauseMs: 25, saveMs: 10, renderMs: 10 }} />);
  const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  await settle();
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  return { harness, settle, q, all, press };
}

describe("A1 in the panel", () => {
  it("shows the suggestion on the home screen, opens the right section, and can be dismissed", async () => {
    const t = await mount(person());
    const next = t.q(".next-edit");
    assert.ok(next, "there is a next step");
    assert.equal(next?.getAttribute("aria-label"), "Next step");
    assert.match(t.q(".next-task")?.textContent ?? "", /Add a film link/);
    await t.press(t.q(".next-task"));
    assert.equal(t.q("#panel h2")?.textContent, "Film");
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".next-hide"));
    assert.equal(t.q(".next-edit"), null, "dismissed");
    await t.harness.unmount();
  });

  it("'Check your public page' opens the visitor view, and then the suggestion rests", async () => {
    const t = await mount(person({ highlightLinks: [{ label: "Good", url: GOOD }], bio: "Hello." }));
    assert.match(t.q(".next-task")?.textContent ?? "", /Check your public page/);
    await t.press(t.q(".next-task"));
    assert.equal(t.q("[data-testid=studio-shell]")?.className.includes("is-visitor"), true);
    await t.press(t.all("[role=radio]").find((n) => (n.textContent ?? "").trim() === "Edit"));
    assert.equal(t.q(".next-edit"), null);
    await t.harness.unmount();
  });
});

describe("A2: what a visitor can see, and what is only for the athlete", () => {
  it("rows say what is public: only accepted film links count, and Stats is hidden in Edit only", async () => {
    const t = await mount(person({ highlightLinks: [{ label: "Good", url: GOOD }, { label: "No link", url: "" }], stats: [{ label: "Points", value: "20" }] }, { hidden: ["stats"] }));
    assert.match(t.q('[data-key="film"] .sec-status')?.textContent ?? "", /^1 public link$/);
    assert.match(t.q('[data-key="cover"] .sec-status')?.textContent ?? "", /Public name and sport/);
    assert.equal(t.q('[data-key="stats"] .sec-status')?.textContent, "Hidden in Edit");
    assert.equal(t.q('[data-key="stats"] .eye')?.getAttribute("aria-label"), "Show Stats in Edit only");
    assert.match(t.q('[data-key="film"] .eye')?.getAttribute("aria-label") ?? "", /Hide .* from your page/);
    await t.harness.unmount();
  });

  it("a section screen says what visitors can see; a private one says it stays private and 'Show in Edit' changes nothing public", async () => {
    const t = await mount(person({ highlightLinks: [{ label: "Good", url: GOOD }] }));
    await t.press(t.q('[data-key="film"] .sec-open'));
    assert.match(t.q(".coach-scope")?.textContent ?? "", /What visitors can see1 link with its title\. Posters stay private\./);
    assert.match(t.q("[data-testid=film-row-note]")?.textContent ?? "", /Included in public preview\./);
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q('[data-key="stats"] .sec-open'));
    assert.equal(t.q(".coach-scope"), null, "a private section has no 'visitors can see' line");
    assert.ok(t.all("label, span").some((n) => n.textContent === "Show in Edit"));
    assert.match(t.q(".hint:last-of-type, .block .hint")?.textContent ?? "", /This changes your editing preview only\. This section stays private\./);
    await t.harness.unmount();
  });

  it("a video row with no link says it needs one to appear in public", async () => {
    const t = await mount(person({ highlightLinks: [{ label: "Only a title", url: "" }] }));
    await t.press(t.q('[data-key="film"] .sec-open'));
    assert.equal(t.q("[data-testid=film-row-note]")?.textContent, "Needs a link to appear in public.");
    await t.harness.unmount();
  });

  it("fields a published page never shows are tagged Private", async () => {
    const t = await mount(person());
    await t.press(t.q('[data-key="cover"] .sec-open'));
    for (const key of ["data.jerseyNumber", "data.schoolOrTeam"]) assert.ok(t.q(`[data-fieldkey="${key}"] .field-private`), key);
    assert.equal(t.q('[data-fieldkey="data.firstName"] .field-private'), null);
    await t.harness.unmount();
  });
});

describe("A4: the phone sheet has tap controls", () => {
  it("Peek, Split and Full set the height, and say which one is on", async () => {
    const t = await mount(person());
    const sheet = () => t.q("#panel")?.getAttribute("data-sheet");
    const buttons = t.all(".sheet-tools button[aria-pressed]");
    assert.deepEqual(buttons.map((b) => b.textContent), ["Peek", "Split", "Full"]);
    assert.deepEqual(buttons.map((b) => b.getAttribute("aria-label")), ["Lower tools", "Split preview and tools", "Expand tools"]);
    assert.equal(buttons[0].getAttribute("aria-pressed"), "true");
    await t.press(buttons[2]);
    assert.equal(sheet(), "full");
    assert.equal(t.all(".sheet-tools button[aria-pressed]")[2].getAttribute("aria-pressed"), "true");
    await t.press(t.all(".sheet-tools button[aria-pressed]")[1]);
    assert.equal(sheet(), "half");
    await t.harness.unmount();
  });

  it("the jump menu moves between tools, and is not there on the home screen", async () => {
    const t = await mount(person());
    const jump = () => t.q<HTMLSelectElement>(".tool-jump")!;
    assert.equal(jump().hidden, true);
    await t.press(t.q('[data-key="film"] .sec-open'));
    assert.equal(jump().hidden, false);
    await t.harness.interact(() => { jump().value = "design"; jump().dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(t.q("#panel h2")?.textContent, "Design");
    await t.harness.unmount();
  });

  it("Calm and Off give the tools the still style", async () => {
    const calm = await mount(person({}, { motion: "calm" }));
    assert.equal(calm.q("#panel")?.className.includes("still-tools"), true);
    await calm.harness.unmount();
    const full = await mount(person());
    assert.equal(full.q("#panel")?.className.includes("still-tools"), false);
    await full.harness.unmount();
  });
});
