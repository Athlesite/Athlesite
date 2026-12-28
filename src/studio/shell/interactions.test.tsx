import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection } from "@/dev/studio-lab/ConnectedLab";
import { initialState, reduce, type ShellState } from "@/studio/shell/model";
import { StudioShell } from "@/studio/shell/StudioShell";
import { acceptBridgeMessage, type RenderFn } from "@/studio/shell/preview";
import { movedIn, restoredNote, whatChanged } from "@/studio/shell/restored";
import { lookCatalog, normalizeStudioProfile, renderPublicStudioCard, type StudioPageProfile } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { toPreviewDocument } from "@/lib/studio-render/preview-document";
import { renderStudioPage } from "@/lib/studio-render/index";
import { moveSection } from "@/studio/shell/model";
import { render, click } from "@/test-support/render";
import { waitUntil } from "@/test-support/wait-until";

/** The design-v1.11/v1.12 editor interactions: the cover panel, what Undo and Redo show, and the footer correction. */
const catalog = lookCatalog();
const slugs = Object.keys(EXAMPLES);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const base = () => normalizeForEditing({});
const orderOf = (p: Profile) => catalog.find((l) => l.id === p.design.look)?.order ?? [];
const example = () => normalizeForEditing(structuredClone(EXAMPLES[slugs[0]]));

async function mount(design: Record<string, unknown> = {}) {
  let builds = 0;
  // Every page differs, so the frame "loads" again, as a real render of a real change does.
  const fakeRender: RenderFn = async () => ({ srcDoc: `<p>page ${++builds}</p>` });
  const a = example();
  Object.assign(a.design, design);
  const connection = openLabConnection({ accounts: { A: a, B: example() }, base: base(), autosave: { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] } });
  const shell = () => <StudioShell athletes={[]} athlete="mock" profile={base()} catalog={catalog} render={fakeRender} timing={{ pauseMs: 20, saveMs: 10, renderMs: 10 }} connection={{ adapter: connection.adapter }} />;
  let harness = await render(shell());
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  const until = (done: () => boolean, ms = 3000) => waitUntil(done, { what: done.toString(), ms, tick: () => settle(20) });
  const open = async (section: string) => {
    if (!q(`[data-key=${section}] .sec-open`)) await press(q("[aria-label='Back to all sections']"));
    await press(q(`[data-key=${section}] .sec-open`));
  };
  const type = async (selector: string, value: string) => {
    const node = q<HTMLInputElement>(selector)!;
    await harness.interact(() => {
      Object.getOwnPropertyDescriptor(node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, "value")!.set!.call(node, value);
      node.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  const saved = () => until(() => q("#save-state")?.getAttribute("data-kind") === "saved");
  /** Closes the Studio and opens it again on the same stored draft. */
  const reload = async () => { await saved(); await harness.unmount(); harness = await render(shell()); await until(() => q("main.work") !== null); };
  await until(() => q("main.work") !== null);
  return { q, press, until, settle, open, type, saved, reload, button: (name: string) => [...harness.container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent === name), done: async () => { connection.dispose(); await harness.unmount(); } };
}

describe("cover panel", () => {
  const cover = async (design: Record<string, unknown>) => {
    const t = await mount({ layout: {}, palette: "", type: "", ...design });
    await t.open("cover");
    const chosen = () => t.q("[role=radiogroup][aria-label='Cover layout'] [aria-checked=true]")?.textContent;
    const mirror = () => [...document.querySelectorAll<HTMLButtonElement>("[role=switch]")].find((b) => b.textContent === "Mirror: swap the sides")!;
    return { ...t, chosen, mirror, note: () => t.q("[data-testid=mirror-note]")!.textContent ?? "" };
  };

  for (const look of catalog) {
    it(`${look.id}: offers its own covers only, shows the first as chosen when none is, and says when Mirror does nothing`, async () => {
      const t = await cover({ look: look.id });
      const names = [...t.q("[role=radiogroup][aria-label='Cover layout']")!.querySelectorAll("[role=radio]")].map((r) => r.textContent);
      assert.deepEqual(names, look.covers.map((c) => c.label));
      assert.equal(t.chosen(), look.covers[0].label);
      for (const option of look.covers) {
        await t.press(t.button(option.label));
        assert.equal(t.chosen(), option.label);
        assert.equal(t.mirror().disabled, !option.mirror, option.id);
        assert.match(t.note(), option.mirror ? /Swaps the photo and text sides|only applies when you stand on the left/ : /no left and right sides/, option.id);
      }
      await t.done();
    });

    it(`${look.id}: each cover's card is that cover, mirrored only when asked`, () => {
      for (const option of look.covers) {
        for (const mirror of [false, true]) {
          const profile = example();
          profile.design = { ...profile.design, look: look.id, palette: "", type: "", layout: { cover: option.id, mirror } };
          const html = renderPublicStudioCard(normalizeStudioProfile(profile) as StudioPageProfile);
          assert.match(html, new RegExp(`ac-cv-${option.id}\\b`), option.id);
          const posX = Number(profile.data.heroPhotoPositionX), applies = option.mirror === "always" || (option.mirror === "subject-left" && (!profile.data.heroPhotoUrl || posX < 0.45));
          assert.equal(/\bis-mirror\b/.test(html), mirror && applies, `${option.id} mirror=${mirror}`);
        }
      }
    });
  }

  it("another look's cover id is shown as the first cover, without rewriting what is saved", async () => {
    const t = await cover({ look: "highlight", layout: { cover: "stacked" } });
    assert.equal(t.chosen(), "Sideline");
    assert.equal(t.q("#undo")!.hasAttribute("disabled"), true, "looking changes nothing");
    await t.done();
  });

  it("the choice and Mirror are still chosen after a reload", async () => {
    const t = await cover({ look: "editorial" });
    await t.press(t.button("Headline"));
    await t.press(t.mirror());
    await t.reload();
    await t.open("cover");
    assert.equal(t.q("[role=radiogroup][aria-label='Cover layout'] [aria-checked=true]")!.textContent, "Headline");
    assert.equal(t.button("Mirror: swap the sides")!.getAttribute("aria-checked"), "true");
    await t.done();
  });
});

describe("what Undo names", () => {
  const change = (mutate: (p: Profile) => void, moved?: string) => {
    const before = example();
    const after = structuredClone(before);
    mutate(after);
    return whatChanged(after, before, orderOf, moved);
  };
  it("a field, a list row, a photo, a hidden section, a layout, and a whole-page setting", () => {
    assert.deepEqual(change((p) => { p.data.bio = "x"; }), { name: "Bio", place: { section: "story", field: "bio", item: "" } });
    assert.equal(change((p) => { (p.data.stats as { value: string }[])[1].value = "999"; })!.place!.item, "stats:1");
    assert.equal(change((p) => { p.data.heroPhotoPositionX = 0.9; })!.name, "Cover photo");
    assert.equal(change((p) => { p.design.hidden = ["film"]; })!.name, "Film showing");
    assert.equal(change((p) => { p.design.layout = { mirror: true }; })!.name, "Cover layout");
    assert.deepEqual(change((p) => { p.design.look = "portrait"; }), { name: "Look", place: null });
    assert.equal(change((p) => { p.data.slug = "another"; }), null, "the link is never an undo step");
  });
  it("names the section that was moved, not the neighbor it changed places with", () => {
    const before = example();
    const after = structuredClone(before);
    const order = orderOf(before);
    const look = catalog.find((l) => l.id === before.design.look);
    moveSection(after, look, order[1], -1);
    assert.equal(movedIn(after), order[1]);
    assert.equal(whatChanged(after, before, orderOf, movedIn(after))!.place!.section, order[1]);
  });
  it("reads as a sentence, and NIL keeps its capitals", () => {
    assert.equal(restoredNote("undo", { name: "Stats", place: null }), "Undone: stats");
    assert.equal(restoredNote("redo", { name: "NIL", place: null }), "Redone: NIL");
    assert.equal(restoredNote("undo", null), "Undone: your last change");
  });
});

describe("Undo and Redo in the Studio", () => {
  const note = (t: Awaited<ReturnType<typeof mount>>) => t.q("[data-testid=restore-note]")!;

  it("announces what came back without covering the page, and asks the new page to show it", async () => {
    const t = await mount();
    await t.open("story");
    await t.type('[data-fieldkey="data.bio"] textarea', "A new story.");
    await t.until(() => /page/.test(t.q("iframe")?.getAttribute("srcdoc") ?? ""));
    await t.settle(150);
    const frame = () => t.q<HTMLIFrameElement>("iframe")!.contentWindow!;
    const sent: unknown[] = [];
    frame().postMessage = ((m: unknown) => void sent.push(m)) as Window["postMessage"];
    const before = t.q("iframe")!.getAttribute("srcdoc");
    await t.press(t.q("#undo"));
    assert.equal(note(t).textContent, "Undone: bio");
    assert.ok(note(t).classList.contains("sr-only"), "a computer shows it on the page, so the words are for screen readers");
    await t.until(() => t.q("iframe")!.getAttribute("srcdoc") !== before);
    frame().postMessage = ((m: unknown) => void sent.push(m)) as Window["postMessage"];
    const from = (data: unknown) => act(async () => { window.dispatchEvent(new window.MessageEvent("message", { data, source: frame() })); });
    await from({ studio: "ready" });
    const shows = () => sent.filter((m) => (m as { studio: string }).studio === "show");
    assert.deepEqual(shows(), [{ studio: "show", section: "story", field: "bio", item: "" }]);
    await from({ studio: "ready" });
    assert.equal(shows().length, 1, "asked once");
    await from({ studio: "restored", found: false });
    assert.ok(!note(t).classList.contains("sr-only"), "not on the page: say it where it can be seen");
    await t.press(t.q("#redo"));
    assert.equal(note(t).textContent, "Redone: bio");
    await t.done();
  });

  it("the note goes by itself", async () => {
    const t = await mount();
    await t.open("story");
    await t.type('[data-fieldkey="data.bio"] textarea', "A new story.");
    await t.press(t.q("#undo"));
    assert.equal(note(t).textContent, "Undone: bio");
    await t.settle(2800);
    assert.equal(note(t).textContent, "");
    await t.done();
  });

  it("what was undone is what is saved, and after a reload there is no older history to bring back", async () => {
    const t = await mount();
    await t.open("story");
    await t.type('[data-fieldkey="data.bio"] textarea', "First.");
    await t.saved();
    await sleep(950);
    await t.type('[data-fieldkey="data.bio"] textarea', "Second.");
    await t.saved();
    await t.press(t.q("#undo"));
    await t.reload();
    await t.open("story");
    assert.equal(t.q<HTMLTextAreaElement>('[data-fieldkey="data.bio"] textarea')!.value, "First.");
    assert.equal(t.q("#undo")!.hasAttribute("disabled"), true);
    assert.equal(t.q("#redo")!.hasAttribute("disabled"), true);
    await t.done();
  });

  it("never brings back an older link name, in either direction", () => {
    const step = (state: ShellState, mutate: (p: Profile) => void, now: number) => reduce(state, { type: "commit", change: mutate, key: null, now });
    let state = initialState(example());
    state = step(state, (p) => { p.data.slug = "old-link"; p.data.bio = "one"; }, 1);
    state = step(state, (p) => { p.data.slug = "new-link"; p.data.bio = "two"; }, 2000);
    state = reduce(state, { type: "undo" });
    assert.deepEqual([state.profile.data.slug, state.profile.data.bio], ["new-link", "one"]);
    state = reduce(reduce(state, { type: "undo" }), { type: "redo" });
    assert.equal(state.profile.data.slug, "new-link");
  });
});

describe("the bridge's new messages are taken only in their exact shape", () => {
  const frame = {};
  const take = (data: unknown, source: unknown = frame) => acceptBridgeMessage({ source, data }, frame);
  it("input and restored", () => {
    assert.deepEqual(take({ studio: "input" }), { kind: "input" });
    assert.deepEqual(take({ studio: "restored", found: true }), { kind: "restored", found: true });
    for (const bad of [{ studio: "input", y: 1 }, { studio: "restored" }, { studio: "restored", found: "yes" }, { studio: "restored", found: true, x: 1 }]) assert.equal(take(bad), null);
    assert.equal(take({ studio: "input" }, {}), null);
  });
});

describe("Editorial's footer name wraps (our correction to the approved sheet)", () => {
  it("is added to every preview page, after the added scripts, without touching the pinned sheets", () => {
    const profile = example();
    profile.design.look = "editorial";
    const doc = toPreviewDocument(renderStudioPage(normalizeStudioProfile(profile) as StudioPageProfile, { intro: "never" }), { origin: "http://localhost:3000" });
    assert.ok(doc.includes("<style>.look-editorial .foot-name{white-space:normal}</style>"));
    assert.ok(!doc.includes("</style><script>"));
    assert.ok(!readFileSync("public/app/page/src/site/base.css", "utf8").includes(".look-editorial .foot-name{white-space:normal}"));
  });
});
