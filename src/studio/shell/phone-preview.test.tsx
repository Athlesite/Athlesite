import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import type { MediaSource } from "@/studio/shell/dock-hooks";
import { PHONE_QUERY, SMALL_VIEWS, previewDevice } from "@/studio/shell/dock-logic";
import { DESKTOP_WIDTH, PHONE, fitPage, type RenderFn } from "@/studio/shell/preview";
import { StudioShell } from "@/studio/shell/StudioShell";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * design-v1.10, on a phone: Preview shows the page the way a phone shows it, filling the screen, not the 1440px computer page
 * shrunk to a quarter. Computer is a choice the athlete can make for the visitor view. Computers are unchanged.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 5 };
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const nameOf = (p: Profile) => String((p.data as Record<string, unknown>).firstName);
const pageRender: RenderFn = async (profile, query) => ({ srcDoc: `<p>${new URLSearchParams(query).get("view")}:${nameOf(profile)}</p>` });

function stubMedia(phone: boolean) {
  const state = { phone };
  const listeners = new Set<() => void>();
  const source: MediaSource = (query) => ({ matches: () => (query === PHONE_QUERY ? state.phone : false), subscribe: (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; } });
  return { source, set: (value: boolean) => { state.phone = value; [...listeners].forEach((fn) => fn()); } };
}
function tools(harness: Awaited<ReturnType<typeof render>>, media: ReturnType<typeof stubMedia>) {
  const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const device = () => q("[data-testid=studio-shell]")?.getAttribute("data-device");
  const strip = () => all(".pv-size [role=radio]").map((n) => `${(n.textContent ?? "").trim()}:${n.getAttribute("aria-checked")}`);
  const choose = (label: string) => press(all(".pv-size [role=radio]").find((n) => (n.textContent ?? "").trim() === label));
  return { harness, media, settle, q, all, press, device, strip, choose };
}
async function mount(phone = true) {
  const media = stubMedia(phone);
  const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing(EXAMPLES[slugs[0]])} catalog={catalog} render={pageRender} timing={TIMING} media={media.source} />);
  return tools(harness, media);
}

describe("the size a phone previews at (pure)", () => {
  it("with the dock it is the phone view unless Computer was chosen for the visitor view; without it, the Studio's own setting", () => {
    assert.equal(previewDevice({ dock: true, view: "visitor", small: "phone", device: "desktop" }), "phone", "the default, whatever the computer setting says");
    assert.equal(previewDevice({ dock: true, view: "visitor", small: "computer", device: "phone" }), "desktop");
    assert.equal(previewDevice({ dock: true, view: "edit", small: "computer", device: "desktop" }), "phone", "editing is always the phone view");
    assert.equal(previewDevice({ dock: false, view: "visitor", small: "computer", device: "desktop" }), "desktop", "computers: untouched");
    assert.equal(previewDevice({ dock: false, view: "edit", small: "phone", device: "phone" }), "phone");
    assert.deepEqual(SMALL_VIEWS.map((v) => v.label), ["Phone", "Computer"]);
  });

  it("the phone view fills the screen at its natural size at every phone width, and Computer is the page shrunk to fit", () => {
    for (const width of [375, 640, 768, 799]) {
      assert.deepEqual(fitPage("phone", { width, height: 680 }, { fillNarrow: true }), { scale: 1, width, height: 680, fill: true }, `${width}px: natural size`);
    }
    const shrunk = fitPage("desktop", { width: 375, height: 680 }, { fillNarrow: true });
    assert.equal(shrunk.fill, false);
    assert.equal(shrunk.width, DESKTOP_WIDTH);
    assert.ok(Math.abs(shrunk.scale - (375 - 24) / DESKTOP_WIDTH) < 1e-9, "about a quarter size, as in Willy's preview.js");
  });

  it("computers are unchanged: without the dock a phone-sized frame is still the bezelled 390x844 phone, and fill only on a narrow canvas", () => {
    const fit = fitPage("phone", { width: 640, height: 900 });
    assert.equal(fit.fill, false);
    assert.equal(fit.width, PHONE.width);
    assert.equal(fitPage("phone", { width: 390, height: 700 }).fill, true);
  });
});

describe("Preview on a phone", () => {
  it("opens in the Phone view, the strip says Phone and Computer, and the page is requested for the visitor", async () => {
    const t = await mount();
    await t.press(t.q(".dock [data-tab=preview]"));
    assert.equal(t.device(), "phone");
    assert.deepEqual(t.strip(), ["Phone:true", "Computer:false"]);
    await t.settle();
    assert.match(t.q("iframe")?.getAttribute("srcdoc") ?? "", /^<p>visitor:/);
    await t.harness.unmount();
  });

  it("Phone, then Computer, then Phone again", async () => {
    const t = await mount();
    await t.press(t.q(".dock [data-tab=preview]"));
    await t.choose("Computer");
    assert.equal(t.device(), "desktop");
    assert.deepEqual(t.strip(), ["Phone:false", "Computer:true"]);
    await t.choose("Phone");
    assert.equal(t.device(), "phone");
    assert.deepEqual(t.strip(), ["Phone:true", "Computer:false"]);
    await t.harness.unmount();
  });

  it("a choice of Computer is kept while the athlete moves around, but editing is always the phone view", async () => {
    const t = await mount();
    await t.press(t.q(".dock [data-tab=preview]"));
    await t.choose("Computer");
    await t.press(t.q(".dock [data-tab=design]"));
    assert.equal(t.device(), "phone", "editing: always the phone view");
    await t.press(t.q(".dock [data-tab=preview]"));
    assert.equal(t.device(), "desktop", "the choice is still there");
    assert.deepEqual(t.strip(), ["Phone:false", "Computer:true"]);
    await t.harness.unmount();
  });

  it("on a computer nothing changes: the Desktop and Phone switch in the bar, the Studio's own default, and no Computer strip", async () => {
    const t = await mount(false);
    assert.equal(t.device(), "desktop");
    assert.deepEqual(t.all("#device-slot [role=radio]").map((n) => (n.textContent ?? "").trim()), ["Desktop", "Phone"]);
    await t.press(t.all("#device-slot [role=radio]").find((n) => (n.textContent ?? "").trim() === "Phone"));
    assert.equal(t.device(), "phone");
    assert.equal(t.all(".pv-size [role=radio]").some((n) => (n.textContent ?? "").trim() === "Computer"), false);
    await t.harness.interact(() => t.media.set(true));
    assert.equal(t.device(), "phone", "going to a phone, the visitor view's size is the phone view");
    await t.harness.unmount();
  });
});

describe("the connected Studio: no preview choice or frame leaks to another account", () => {
  const accounts = () => ({ A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) });
  const NAME_A = nameOf(accounts().A);

  it("A chose Computer; B starts on Phone, and nothing of A's page or choice is on screen", async () => {
    const media = stubMedia(true);
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: "A", latencyMs: 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={pageRender} timing={TIMING} connection={{ adapter: connection.adapter }} media={media.source} />);
    const t = tools(harness, media);
    const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await t.settle(20); };
    await until(() => t.q(".dock") !== null);
    await t.press(t.q(".dock [data-tab=preview]"));
    await t.choose("Computer");
    assert.equal(t.device(), "desktop");
    await t.settle(60);
    await harness.interact(() => connection.mock.signInAs("B"));
    await until(() => connection.mock.state().who === "B" && t.q(".dock") !== null);
    await t.settle(100);
    assert.equal(t.device(), "phone", "B inherits neither A's Computer choice nor A's preview");
    assert.equal(harness.container.innerHTML.includes(NAME_A), false, "nothing of A anywhere");
    await t.press(t.q(".dock [data-tab=preview]"));
    assert.deepEqual(t.strip(), ["Phone:true", "Computer:false"]);
    connection.dispose();
    await harness.unmount();
  });

  it("signed out: no dock, no preview strip, no frame", async () => {
    const media = stubMedia(true);
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: null, latencyMs: 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={pageRender} timing={TIMING} connection={{ adapter: connection.adapter }} media={media.source} />);
    const t = tools(harness, media);
    await t.settle(200);
    assert.equal(t.q(".dock"), null);
    assert.equal(t.q(".pv-size"), null);
    assert.equal(t.q("iframe"), null);
    connection.dispose();
    await harness.unmount();
  });
});

describe("touch targets and forced colors are in the stylesheet", () => {
  const css = readFileSync("src/studio/shell/connected.css", "utf8");
  const mine = css.slice(css.indexOf("design-v1.10 touch targets and forced colors"));
  it("palette chips, Motion Calm and Off and Remix are 44px tall on touch screens", () => {
    assert.match(mine, /@media \(pointer: coarse\) \{\s*\.studio-root :is\(\.swatch-list \[role=radio\], \.panel \.seg \[role=radio\], \.btn-remix\) \{ min-height: 44px; \}/);
  });
  it("the selected look, font, color and choice stay visible in forced colors", () => {
    assert.match(mine, /@media \(forced-colors: active\) \{[\s\S]*\[role=radio\]\[aria-checked=true\] \{ outline: 3px solid Highlight; outline-offset: -3px; \}/);
    for (const group of [".look-cards", ".font-cards", ".swatch-list", ".seg"]) assert.ok(mine.includes(group), group);
  });
  it("does not touch reduced motion, and ports no button-system rules", () => {
    assert.equal(/prefers-reduced-motion/.test(mine), false);
    assert.equal(/--lit-ink|--lit-blue|--fill-faint|box-shadow/.test(mine), false);
  });
});
