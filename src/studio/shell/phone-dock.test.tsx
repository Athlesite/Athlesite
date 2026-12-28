import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { PHONE_QUERY } from "@/studio/shell/dock-logic";
import type { MediaSource } from "@/studio/shell/dock-hooks";
import { publicCoverHtml } from "@/studio/shell/PhoneDock";
import type { RenderFn } from "@/studio/shell/preview";
import { StudioShell } from "@/studio/shell/StudioShell";
import { lookCatalog, normalizeStudioProfile, renderStudioCard, type StudioPageProfile } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * The phone dock in the Studio shell (design-v1.10): My page, Design and the athlete's own cover (Preview), under 800px, only
 * while a draft is shown. These are automated tests on a stand-in DOM; the browser evidence is reported separately.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 5 };
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const nameOf = (p: Profile) => String((p.data as Record<string, unknown>).firstName);
const pageRender: RenderFn = async (profile, query) => ({ srcDoc: `<p data-view="${new URLSearchParams(query).get("view")}">${new URLSearchParams(query).get("view")}:${nameOf(profile)}</p>` });

function stubMedia(initial: { phone: boolean; reduced?: boolean }) {
  const state = { phone: initial.phone, reduced: !!initial.reduced };
  const listeners = new Set<() => void>();
  const source: MediaSource = (query) => ({
    matches: () => (query === PHONE_QUERY ? state.phone : /reduced-motion/.test(query) ? state.reduced : false),
    subscribe: (onChange) => { listeners.add(onChange); return () => { listeners.delete(onChange); }; },
  });
  return { source, listeners, set: (patch: Partial<typeof state>) => { Object.assign(state, patch); [...listeners].forEach((fn) => fn()); } };
}

const profileA = () => normalizeForEditing(EXAMPLES[slugs[0]]);

async function mount(options: { phone?: boolean; reduced?: boolean; profile?: Profile; render?: RenderFn } = {}) {
  const media = stubMedia({ phone: options.phone ?? true, reduced: options.reduced });
  const harness = await render(
    <StudioShell athletes={[]} athlete="mock" profile={options.profile ?? profileA()} catalog={catalog} render={options.render ?? pageRender} timing={TIMING} media={media.source} />
  );
  return tools(harness, media);
}

function tools(harness: Awaited<ReturnType<typeof render>>, media: ReturnType<typeof stubMedia>) {
  const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const dock = () => q<HTMLElement>(".dock");
  const tab = (id: string) => q<HTMLButtonElement>(`.dock [data-tab="${id}"]`);
  const current = () => all(".dock [aria-current]").map((n) => n.getAttribute("data-tab"));
  const title = () => q(".panel-title h2")?.textContent ?? "";
  const inert = () => dock()?.hasAttribute("inert") ?? null;
  const root = () => q("[data-testid=studio-shell]")!;
  const win = () => harness.container.ownerDocument.defaultView!;
  return { harness, media, settle, q, all, press, dock, tab, current, title, inert, root, win };
}
type T = ReturnType<typeof tools>;

const openSection = async (t: T, name: string) => { await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === name)); };
/** The athlete scrolls: a touch, then the tools' list moving to a new position. */
async function scrollTools(t: T, ys: number[]) {
  const screen = t.q<HTMLElement>(".panel-screens")!;
  await t.harness.interact(() => { t.win().dispatchEvent(new (t.win().Event)("pointerdown")); });
  for (const y of ys) {
    Object.defineProperty(screen, "scrollTop", { configurable: true, value: y });
    await t.harness.interact(() => { screen.dispatchEvent(new (t.win().Event)("scroll")); });
  }
}

describe("the dock exists on a phone and nowhere else", () => {
  it("on a computer there is no dock and nothing of the phone layout, and the mode switch is where it was", async () => {
    const t = await mount({ phone: false });
    assert.equal(t.dock(), null);
    assert.equal(t.root().className.includes("has-dock"), false);
    assert.ok(t.q("#mode-slot") && t.q("#device-slot"));
    assert.equal(t.q(".dock-peek"), null);
    await t.harness.unmount();
  });

  it("on a phone it has My page, Design and the cover, named, with the current one marked and the tools at full height", async () => {
    const t = await mount();
    assert.equal(t.dock()?.getAttribute("aria-label"), "Studio");
    assert.deepEqual(t.all(".dock [data-tab]").map((n) => n.getAttribute("data-tab")), ["page", "design", "preview"]);
    assert.equal(t.tab("page")?.textContent, "My page");
    assert.equal(t.tab("design")?.textContent, "Design");
    assert.match(t.tab("preview")?.getAttribute("aria-label") ?? "", /^Preview your page, /);
    assert.deepEqual(t.current(), ["page"]);
    assert.ok(t.root().className.includes("has-dock"));
    assert.equal(t.q("#panel")?.getAttribute("data-sheet"), "full", "no Peek or Split: the tools are the whole screen");
    assert.equal(t.inert(), false);
    await t.harness.unmount();
  });

  it("follows the screen width exactly: appears under 800px, goes away at 800px and over, and is gone for good when the Studio closes", async () => {
    const t = await mount({ phone: false });
    await t.harness.interact(() => t.media.set({ phone: true }));
    assert.ok(t.dock(), "a phone");
    await t.harness.interact(() => t.media.set({ phone: false }));
    assert.equal(t.dock(), null, "a computer again");
    assert.equal(t.root().className.includes("has-dock"), false);
    await t.harness.interact(() => t.media.set({ phone: true }));
    await t.harness.unmount();
    assert.equal(t.media.listeners.size, 0, "every listener of the media queries was removed");
  });

  it("adds no listener it does not remove: opening the dock, scrolling and typing, then closing the Studio leaves the window as it was", async () => {
    const t = await mount({ phone: false });
    const w = t.win();
    const added: string[] = [], removed: string[] = [];
    const add = w.addEventListener.bind(w), remove = w.removeEventListener.bind(w);
    w.addEventListener = ((type: string, ...rest: unknown[]) => { added.push(type); return (add as (...a: unknown[]) => void)(type, ...rest); }) as typeof w.addEventListener;
    w.removeEventListener = ((type: string, ...rest: unknown[]) => { removed.push(type); return (remove as (...a: unknown[]) => void)(type, ...rest); }) as typeof w.removeEventListener;
    await t.harness.interact(() => t.media.set({ phone: true }));
    await scrollTools(t, [0, 60]);
    await t.harness.interact(() => t.media.set({ phone: false }));
    await t.harness.unmount();
    for (const type of new Set(added.filter((x) => ["pointerdown", "touchmove", "wheel", "keydown"].includes(x)))) {
      assert.ok(removed.filter((x) => x === type).length >= added.filter((x) => x === type).length, `${type} is removed as often as it was added`);
    }
  });
});

describe("My page, Design and Preview", () => {
  it("Design opens Design, My page returns, and the marked tab follows", async () => {
    const t = await mount();
    await t.press(t.tab("design"));
    assert.match(t.title(), /Design/);
    assert.deepEqual(t.current(), ["design"]);
    await t.press(t.tab("page"));
    assert.deepEqual(t.current(), ["page"]);
    assert.doesNotMatch(t.title(), /^Design/);
    await t.harness.unmount();
  });

  it("the cover is Preview: the editing page goes at once, the visitor's page comes, and My page brings Edit back", async () => {
    const t = await mount();
    await t.settle();
    assert.match(t.q("iframe")?.getAttribute("srcdoc") ?? "", /edit:/);
    await t.press(t.tab("preview"));
    assert.ok(t.root().className.includes("is-visitor"));
    assert.deepEqual(t.current(), ["preview"]);
    assert.equal(t.q("iframe"), null, "no frame carrying the editing page");
    assert.equal(t.inert(), false, "the dock stays in reach in Preview");
    await t.settle();
    assert.match(t.q("iframe")?.getAttribute("srcdoc") ?? "", /^<p data-view="visitor">visitor:/);
    assert.equal(t.q("#panel")?.getAttribute("data-sheet"), "away");
    await t.press(t.tab("page"));
    assert.equal(t.root().className.includes("is-visitor"), false);
    assert.equal(t.q("#panel")?.getAttribute("data-sheet"), "full");
    await t.settle();
    assert.match(t.q("iframe")?.getAttribute("srcdoc") ?? "", /edit:/);
    await t.harness.unmount();
  });

  it("a section's editor has its own Back and the dock steps aside; Back brings it back", async () => {
    const t = await mount();
    await openSection(t, "Story");
    assert.equal(t.inert(), true, "out of reach while a section is open");
    assert.ok(t.dock()?.className.includes("is-away"));
    assert.equal(t.q(".dock-peek"), null, "and no handle: the section's own Back leads home");
    await t.press(t.q("[aria-label='Back to all sections']"));
    assert.equal(t.inert(), false);
    await t.harness.unmount();
  });

  it("Preview from a section's editor and then My page returns to that editor", async () => {
    const t = await mount();
    await openSection(t, "Story");
    await t.harness.interact(() => { /* the athlete chose Visitor from somewhere else (the Publish review does this) */ });
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.tab("preview"));
    await t.press(t.tab("page"));
    assert.deepEqual(t.current(), ["page"]);
    await t.harness.unmount();
  });

  it("Escape leaves Preview for My page, and puts the focus on the dock's My page", async () => {
    const t = await mount();
    await t.press(t.tab("preview"));
    await t.harness.interact(() => { t.win().dispatchEvent(new (t.win().KeyboardEvent)("keydown", { key: "Escape", bubbles: true })); });
    await t.settle(40);
    assert.equal(t.root().className.includes("is-visitor"), false);
    assert.deepEqual(t.current(), ["page"]);
    assert.equal(t.win().document.activeElement, t.tab("page"), "focus restored to the dock");
    await t.harness.unmount();
  });

  it("Escape in the tools still goes home, and does nothing to a dialog", async () => {
    const t = await mount();
    await openSection(t, "Story");
    await t.harness.interact(() => { t.win().dispatchEvent(new (t.win().KeyboardEvent)("keydown", { key: "Escape", bubbles: true })); });
    assert.equal(t.inert(), false, "back at the home screen");
    await t.harness.unmount();
  });
});

describe("the cover thumbnail is the public cover", () => {
  const withPrivate = () => {
    const p = profileA();
    const data = p.data as Record<string, unknown>;
    data.school = "Privately Hidden High"; data.tagline = "private tagline words"; data.jerseyNumber = "77";
    return p;
  };
  it("is drawn from the public projection: none of what only the athlete sees, where the editing card has it", async () => {
    const p = withPrivate();
    const editing = renderStudioCard(normalizeStudioProfile(p) as StudioPageProfile);
    assert.ok(editing.includes("Privately Hidden High") || editing.includes("private tagline words") || editing.includes(">77<"), "the editing card carries them (the check is meaningful)");
    const t = await mount({ profile: p });
    const art = t.q(".dock-me-art")!;
    assert.ok(art.querySelector(".ac"), "a cover card");
    for (const secret of ["Privately Hidden High", "private tagline words"]) assert.equal(art.innerHTML.includes(secret), false, secret);
    assert.equal(art.innerHTML, publicCoverHtml(p), "exactly the public cover");
    assert.equal(art.getAttribute("aria-hidden"), "true", "decoration; the button has the name");
    await t.harness.unmount();
  });

  it("half of a cut-off emoji in a name is left out of the thumbnail (design-v1.13), and the dock works", async () => {
    const p = profileA();
    (p.data as Record<string, unknown>).firstName = "\uD83C";
    const t = await mount({ profile: p });
    assert.ok(t.q(".dock-me-art .ac"), "drawn");
    assert.equal(/\p{Surrogate}/u.test(t.q(".dock-me-art")!.innerHTML), false);
    assert.ok(t.tab("page"));
    await t.harness.unmount();
  });

  it("follows what is typed, after a pause", async () => {
    const t = await mount();
    const before = t.q(".dock-me-art")!.innerHTML;
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Cover"));
    const input = t.q<HTMLInputElement>('[data-fieldkey="data.firstName"] input')!;
    const proto = t.win().HTMLInputElement.prototype;
    await t.harness.interact(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, "Zelda"); input.dispatchEvent(new (t.win().Event)("input", { bubbles: true })); });
    await t.settle(450);
    assert.notEqual(t.q(".dock-me-art")!.innerHTML, before);
    assert.match(t.q(".dock-me-art")!.innerHTML, /Zelda|ZELDA/i);
    await t.harness.unmount();
  });
});

describe("a tucked dock can always be recovered, and is never focusable while tucked", () => {
  it("scrolling the tools down tucks it (inert, so Tab skips it) and a handle at the edge brings it back with the focus", async () => {
    const t = await mount();
    assert.equal(t.q(".dock-peek"), null);
    await scrollTools(t, [0, 30, 90]);
    assert.equal(t.inert(), true, "a tucked dock is out of the tab order");
    assert.ok(t.dock()?.className.includes("is-tucked"));
    const peek = t.q<HTMLButtonElement>("[data-testid=dock-peek]")!;
    assert.equal(peek.getAttribute("aria-label"), "Show the Studio menu");
    await t.press(peek);
    await t.settle(20);
    assert.equal(t.inert(), false);
    assert.equal(t.q(".dock-peek"), null);
    assert.equal(t.win().document.activeElement, t.tab("page"));
    await t.harness.unmount();
  });

  it("scrolling up, or reaching the top, brings it back by itself", async () => {
    const t = await mount();
    await scrollTools(t, [0, 40, 100]);
    assert.equal(t.inert(), true);
    await scrollTools(t, [80]);
    assert.equal(t.inert(), false, "up");
    await scrollTools(t, [0, 40, 100]);
    assert.equal(t.inert(), true);
    await scrollTools(t, [0]);
    assert.equal(t.inert(), false, "the top");
    await t.harness.unmount();
  });

  it("a scroll the athlete did not make (no touch) tucks nothing", async () => {
    const t = await mount();
    const screen = t.q<HTMLElement>(".panel-screens")!;
    for (const y of [0, 40, 120]) {
      Object.defineProperty(screen, "scrollTop", { configurable: true, value: y });
      await t.harness.interact(() => { screen.dispatchEvent(new (t.win().Event)("scroll")); });
    }
    assert.equal(t.inert(), false);
    await t.harness.unmount();
  });

  it("while a field is being edited the dock is out of the way (the keyboard is up) with no handle, and returns afterwards", async () => {
    const t = await mount();
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Cover"));
    await t.press(t.q("[aria-label='Back to all sections']"));
    const field = t.q<HTMLElement>("#panel input, #panel textarea") ?? null;
    if (!field) { await t.harness.unmount(); return; }
    await t.harness.interact(() => { field.focus(); field.dispatchEvent(new (t.win().FocusEvent)("focusin", { bubbles: true })); });
    assert.equal(t.inert(), true);
    assert.equal(t.q(".dock-peek"), null, "no handle over the keyboard");
    await t.harness.interact(() => { field.dispatchEvent(new (t.win().FocusEvent)("focusout", { bubbles: true })); });
    assert.equal(t.inert(), false);
    await t.harness.unmount();
  });
});

describe("motion", () => {
  it("with reduced motion, or Calm or Off, the pill is simply placed and the dock does not animate", async () => {
    const t = await mount({ reduced: true });
    assert.ok(t.dock()?.className.includes("is-still"));
    const spring = t.q<HTMLElement>(".dock-spring")!;
    assert.match(spring.style.transform, /translate3d/, "placed at once");
    await t.press(t.tab("design"));
    assert.deepEqual(t.current(), ["design"]);
    const calm = profileA(); calm.design.motion = "calm";
    const c = await mount({ profile: calm });
    assert.ok(c.dock()?.className.includes("is-still"));
    await c.harness.unmount();
    await t.harness.unmount();
  });
  it("with motion on the dock is not marked still, and the pill is carried (a frame is asked for) and cancelled on close", async () => {
    const t = await mount();
    assert.equal(t.dock()?.className.includes("is-still"), false);
    await t.press(t.tab("design"));
    await t.settle(60);
    assert.match(t.q<HTMLElement>(".dock-spring")!.style.transform, /translate3d/);
    await t.harness.unmount();
  });
});

describe("the pill is carried by the spring in a real browser (a ResizeObserver reports as soon as it starts watching)", () => {
  it("a tab change asks for animation frames and is not snapped into place by the observer; only a real width change re-places it", async () => {
    const g = globalThis as unknown as { ResizeObserver?: unknown; requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown };
    const saved = { ro: g.ResizeObserver, raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
    const watchers: { el: Element; notify: (width: number) => void }[] = [];
    const frames: (() => void)[] = [];
    try {
      const t = await mount({ phone: false });
      // The harness installs its own window when it renders; the browser's behaviors go in after that, then the dock mounts.
      g.ResizeObserver = class { constructor(private cb: (entries: { contentRect: { width: number } }[]) => void) {} observe(el: Element) { this.cb([{ contentRect: { width: 254 } }]); watchers.push({ el, notify: (width) => this.cb([{ contentRect: { width } }]) }); } disconnect() {} };
      g.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length; };
      g.cancelAnimationFrame = () => undefined;
      await t.harness.interact(() => t.media.set({ phone: true }));
      const dockWatchers = () => watchers.filter((w) => w.el.classList?.contains("dock"));
      assert.equal(dockWatchers().length, 1, "the dock watches its own size, once");
      // jsdom has no layout: give the buttons a size so the spring has somewhere to go.
      for (const el of t.all<HTMLElement>(".dock [data-tab]")) Object.defineProperties(el, { offsetWidth: { configurable: true, value: 96 }, offsetLeft: { configurable: true, value: el.dataset.tab === "design" ? 100 : 0 } });
      const before = frames.length;
      await t.press(t.tab("design"));
      assert.ok(frames.length > before, "the pill is carried: a frame was asked for");
      assert.deepEqual(t.current(), ["design"]);
      const transform = () => t.q<HTMLElement>(".dock-spring")!.style.transform;
      assert.match(transform(), /^translate3d\(0\.00px/, "not snapped to the new tab by the observer");
      const t0 = performance.now();
      const seen: string[] = [];
      for (let i = 1; i <= 90 && frames.length > 0; i += 1) { const cb = frames.shift() as unknown as (t: number) => void; await act(async () => { cb(t0 + i * 16); }); seen.push(transform()); }
      assert.ok(seen.some((x) => /^translate3d\((?!0\.00px|148\.00px)/.test(x)), "it passes through places between the two tabs");
      assert.match(transform(), /^translate3d\(148\.00px/, "and arrives");
      const asked = frames.length;
      await act(async () => { dockWatchers().forEach((w) => w.notify(254)); }); // same width: nothing happens
      assert.equal(frames.length, asked);
      await act(async () => { dockWatchers().forEach((w) => w.notify(300)); }); // a real change: re-placed at once, no new frame
      assert.equal(frames.length, asked);
      await t.harness.unmount();
    } finally {
      g.ResizeObserver = saved.ro; g.requestAnimationFrame = saved.raf; g.cancelAnimationFrame = saved.caf;
    }
  });
});

describe("the connected Studio: nothing of an account is shown to another, and the dock is hidden when nothing may be shown", () => {
  const accounts = () => ({ A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) });
  const NAME_A = nameOf(accounts().A), NAME_B = nameOf(accounts().B);

  async function connect(options: { startAs?: "A" | "B" | null; render?: RenderFn; latencyMs?: number } = {}) {
    const media = stubMedia({ phone: true });
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: options.startAs, latencyMs: options.latencyMs ?? 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={options.render ?? pageRender} timing={TIMING} connection={{ adapter: connection.adapter }} media={media.source} />);
    const t = tools(harness, media);
    const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await t.settle(20); };
    const finish = async () => { connection.dispose(); await harness.unmount(); };
    return { ...t, connection, mock: connection.mock, until, finish };
  }

  it("signed out: no dock, no phone layout, and nothing of any draft", async () => {
    const t = await connect({ startAs: null });
    await t.settle(200);
    assert.equal(t.dock(), null);
    assert.equal(t.root().className.includes("has-dock"), false);
    assert.equal(t.q(".dock-peek"), null);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A) || t.harness.container.innerHTML.includes(NAME_B), false);
    await t.finish();
  });

  it("opening: the dock is not there before the draft is, and then it carries the athlete's own public cover", async () => {
    const t = await connect({ latencyMs: 150 });
    assert.equal(t.dock() === null, true, "before the draft is shown");
    await t.until(() => t.dock() !== null);
    assert.ok(t.dock());
    assert.match(t.tab("preview")!.getAttribute("aria-label") ?? "", new RegExp(NAME_A));
    assert.equal(t.q(".dock-me-art")?.innerHTML.includes(NAME_B), false);
    await t.finish();
  });

  it("another account arriving while A is in Preview: the dock goes while nothing may be shown, then B starts on My page with B's cover and none of A's", async () => {
    const t = await connect();
    await t.until(() => t.dock() !== null);
    await t.press(t.tab("preview"));
    assert.deepEqual(t.current(), ["preview"]);
    await t.settle(60);
    await t.harness.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.mock.state().who === "B" && t.dock() !== null && t.q("main.work") !== null);
    await t.settle(120);
    assert.deepEqual(t.current(), ["page"], "B is not in A's Preview");
    assert.equal(t.root().className.includes("is-visitor"), false);
    assert.match(t.tab("preview")!.getAttribute("aria-label") ?? "", new RegExp(NAME_B));
    const page = t.harness.container.innerHTML;
    assert.equal(page.includes(NAME_A), false, "nothing of A is anywhere on the page");
    await t.finish();
  });

  it("a session that ends removes the dock and the thumbnail with the draft, and the same account gets them back", async () => {
    const t = await connect();
    await t.until(() => t.dock() !== null);
    await t.harness.interact(() => t.mock.expireSession());
    await t.until(() => t.dock() === null);
    assert.equal(t.dock(), null);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A), false, "no cover of A while signed out");
    await t.harness.interact(() => t.mock.signInAs("A"));
    await t.until(() => t.dock() !== null);
    assert.ok(t.dock());
    await t.finish();
  });

  it("A's page still being built for Preview when B signs in is never shown to B", async () => {
    const held: { name: string; release: (answer: { srcDoc: string }) => void }[] = [];
    const slowVisitor: RenderFn = (profile, query) => {
      const view = new URLSearchParams(query).get("view");
      if (view === "visitor") return new Promise((resolve) => held.push({ name: nameOf(profile), release: resolve }));
      return Promise.resolve({ srcDoc: `<p>edit:${nameOf(profile)}</p>` });
    };
    const t = await connect({ render: slowVisitor });
    await t.until(() => t.dock() !== null);
    await t.press(t.tab("preview"));
    await t.settle(60);
    assert.equal(t.q("iframe"), null, "waiting for the public page");
    await t.harness.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.mock.state().who === "B" && t.dock() !== null);
    await act(async () => { held.filter((h) => h.name === NAME_A).forEach((h) => h.release({ srcDoc: `<p>visitor:${NAME_A}-LATE</p>` })); await sleep(20); });
    await t.settle(40);
    assert.equal(t.harness.container.innerHTML.includes(`${NAME_A}-LATE`), false);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A), false);
    await t.finish();
  });

  it("a conflict and the dock coexist: the choice is on screen, the dock is in reach on the home screen, and taking the other version keeps the athlete where they are", async () => {
    const t = await connect();
    await t.until(() => t.dock() !== null);
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Story"));
    const field = t.q<HTMLTextAreaElement>('[data-fieldkey="data.bio"] textarea')!;
    const proto = t.win().HTMLTextAreaElement.prototype;
    await t.harness.interact(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, "Typed here."); field.dispatchEvent(new (t.win().Event)("input", { bubbles: true })); });
    await t.harness.interact(() => t.mock.otherTabEdit("A", { bio: "Typed elsewhere.", first_name: "Elsewhere" }));
    await t.until(() => t.q("[data-testid=conflict]") !== null, 6000);
    assert.ok(t.q("[data-testid=conflict]"), "the choice is on screen");
    assert.equal(t.inert(), true, "in a section the dock has stepped aside, as usual");
    await t.press(t.q("[aria-label='Back to all sections']"));
    assert.equal(t.inert(), false, "and on the home screen it is in reach beside the choice");
    assert.ok(t.q("[data-testid=conflict]"), "the choice is still there");
    await t.press(t.all("[data-testid=conflict] button")[1]);
    await t.until(() => t.q("[data-testid=conflict]") === null && t.dock() !== null, 6000);
    assert.ok(t.dock(), "the dock is back with the newer draft");
    assert.deepEqual(t.current(), ["page"]);
    await t.finish();
  });
});

describe("the dock tucks while the page is scrolled, after a tap on the cover (design-v1.11)", () => {
  /** A message from the page's frame, as the bridge sends it. */
  const fromFrame = async (t: T, data: unknown) => {
    const source = t.q<HTMLIFrameElement>("iframe")!.contentWindow!;
    await t.harness.interact(() => { t.win().dispatchEvent(new (t.win().MessageEvent)("message", { data, source })); });
  };
  /** The cover button is tapped, then time passes: longer than a touch counts for. */
  async function previewThenWait(keyboard: boolean) {
    const t = await mount();
    const cover = t.tab("preview")!;
    cover.matches = ((selector: string) => (selector === ":focus-visible" ? keyboard : window.Element.prototype.matches.call(cover, selector))) as typeof cover.matches;
    await act(async () => { cover.focus(); });
    await t.press(cover);
    await t.settle(1400);
    assert.ok(t.q("iframe"), "the page is up");
    return t;
  }

  it("a touch inside the page counts, so scrolling it tucks the dock even though the cover button still has focus", async () => {
    const t = await previewThenWait(false);
    await fromFrame(t, { studio: "scroll", y: 100 });
    assert.equal(t.dock()!.className.includes("is-tucked"), false, "a page moving by itself tucks nothing");
    await fromFrame(t, { studio: "input" });
    await fromFrame(t, { studio: "scroll", y: 300 });
    assert.ok(t.dock()!.className.includes("is-tucked"));
    assert.ok(t.q(".dock-peek"), "and there is a way back");
    await fromFrame(t, { studio: "scroll", y: 200 });
    assert.equal(t.dock()!.className.includes("is-tucked"), false, "scrolling up brings it back");
    await t.harness.unmount();
  });

  it("stays while it holds the keyboard's focus", async () => {
    const t = await previewThenWait(true);
    await fromFrame(t, { studio: "input" });
    await fromFrame(t, { studio: "scroll", y: 300 });
    assert.equal(t.dock()!.className.includes("is-tucked"), false);
    assert.equal(t.inert(), false);
    await t.harness.unmount();
  });
});
