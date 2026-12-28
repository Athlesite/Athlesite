import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { lookCoverHtml, publicCoverHtml } from "@/studio/shell/cover-art";
import { PHONE_QUERY } from "@/studio/shell/dock-logic";
import type { MediaSource } from "@/studio/shell/dock-hooks";
import { chooseLook } from "@/studio/shell/model";
import type { RenderFn } from "@/studio/shell/preview";
import { StudioShell } from "@/studio/shell/StudioShell";
import { LOOK_IDS, lookCatalog, normalizeStudioProfile, renderStudioCard, type StudioPageProfile } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * design-v1.10 personalized covers: My page's own cover card (phones) and the five covers in Design. Every card is the public
 * projection of the athlete's own page; none can carry what only the athlete sees.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 5 };
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const pageRender: RenderFn = async (profile) => ({ srcDoc: `<p>${String((profile.data as Record<string, unknown>).firstName)}</p>` });
const nameOf = (p: Profile) => String((p.data as Record<string, unknown>).firstName);
const profileA = () => normalizeForEditing(EXAMPLES[slugs[0]]);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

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
  const win = () => harness.container.ownerDocument.defaultView!;
  const looks = () => all("[role=radiogroup][aria-label=Look] [role=radio]");
  const lookName = (n: Element) => n.querySelector(".look-name")?.textContent ?? "";
  const checkedLook = () => looks().find((n) => n.getAttribute("aria-checked") === "true");
  const toDesign = () => press(q(".dock [data-tab=design]") ?? q(".design-open"));
  const type = async (node: Element | null, value: string) => {
    const proto = node instanceof win().HTMLTextAreaElement ? win().HTMLTextAreaElement.prototype : win().HTMLInputElement.prototype;
    await harness.interact(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value); node!.dispatchEvent(new (win().Event)("input", { bubbles: true })); });
  };
  return { harness, media, settle, q, all, press, win, looks, lookName, checkedLook, toDesign, type };
}

async function mount(options: { phone?: boolean; profile?: Profile } = {}) {
  const media = stubMedia(options.phone ?? true);
  const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={options.profile ?? profileA()} catalog={catalog} render={pageRender} timing={TIMING} media={media.source} />);
  return tools(harness, media);
}

const withPrivate = () => {
  const p = profileA();
  const data = p.data as Record<string, unknown>;
  data.schoolOrTeam = "Privately Hidden High"; data.school = "Privately Hidden High"; data.tagline = "private tagline words"; data.jerseyNumber = "77";
  return p;
};

describe("the five covers in Design", () => {
  it("shows the athlete's own cover in each of the five looks, named, with one selected", async () => {
    const t = await mount({ phone: false });
    await t.toDesign();
    assert.deepEqual(t.looks().map(t.lookName), catalog.map((l) => l.name));
    assert.equal(t.looks().length, 5);
    for (const [i, radio] of t.looks().entries()) {
      const cover = radio.querySelector(".own-cover");
      assert.ok(cover?.querySelector(".ac"), `${catalog[i].name}: a cover card`);
      assert.ok(cover?.querySelector(`.ac-${catalog[i].id}`), `${catalog[i].name}: drawn in its own look`);
      assert.equal(cover?.getAttribute("aria-hidden"), "true", "decoration: the radio is named by its text");
      assert.equal(radio.querySelector(".look-line")?.textContent?.length ? true : false, true);
    }
    assert.deepEqual(t.looks().map((n) => n.getAttribute("aria-checked")).filter((x) => x === "true").length, 1);
    assert.equal(t.looks().filter((n) => n.getAttribute("tabindex") === "0").length, 1, "one stop in the tab order");
    assert.match(t.q(".look-cards")?.closest(".block")?.textContent ?? "", /Your five looks/);
    await t.harness.unmount();
  });

  it("every cover carries the athlete's own name and sport, and none of what only the athlete sees", async () => {
    const p = withPrivate();
    const editing = renderStudioCard(normalizeStudioProfile(p) as StudioPageProfile);
    assert.ok(editing.includes("Privately Hidden High") || editing.includes("private tagline words") || editing.includes(">77<"), "the editing card carries them (the check is meaningful)");
    const t = await mount({ profile: p });
    await t.toDesign();
    for (const radio of t.looks()) {
      const html = radio.querySelector(".own-cover")!.innerHTML;
      assert.ok(html.toLowerCase().includes(nameOf(p).toLowerCase()), "the athlete's name");
      for (const secret of ["Privately Hidden High", "private tagline words"]) assert.equal(html.includes(secret), false, secret);
    }
    await t.harness.unmount();
  });

  it("a cover is exactly what choosing that look gives (the same change, drawn publicly)", () => {
    const p = withPrivate();
    for (const look of catalog) {
      const after = structuredClone(p);
      chooseLook(after, look);
      assert.equal(lookCoverHtml(p, look), publicCoverHtml(after), look.id);
    }
    assert.deepEqual(LOOK_IDS.length, catalog.length);
  });

  it("choosing a cover is one change and one undo step, even when looks are tried quickly", async () => {
    const t = await mount({ phone: false });
    await t.toDesign();
    const start = t.lookName(t.checkedLook()!);
    const pick = (name: string) => t.press(t.looks().find((n) => t.lookName(n) === name));
    const others = catalog.map((l) => l.name).filter((n) => n !== start);
    await pick(others[0]);
    await pick(others[1]);
    assert.equal(t.lookName(t.checkedLook()!), others[1]);
    await t.press(t.q("#undo"));
    assert.equal(t.lookName(t.checkedLook()!), others[0], "one Undo goes back one pick, not two");
    await t.press(t.q("#undo"));
    assert.equal(t.lookName(t.checkedLook()!), start);
    await t.press(t.q("#redo"));
    assert.equal(t.lookName(t.checkedLook()!), others[0]);
    await t.harness.unmount();
  });

  it("the covers are keyboard-selectable: arrows move and select, and the selected one is the only tab stop", async () => {
    const t = await mount({ phone: false });
    await t.toDesign();
    const first = t.looks()[0];
    await t.harness.interact(() => { first.focus(); });
    await t.harness.interact(() => { first.dispatchEvent(new (t.win().KeyboardEvent)("keydown", { key: "ArrowDown", bubbles: true })); });
    assert.equal(t.lookName(t.checkedLook()!), t.lookName(t.looks()[1]));
    assert.equal(t.win().document.activeElement, t.looks()[1]);
    assert.equal(t.looks().filter((n) => n.getAttribute("tabindex") === "0").length, 1);
    await t.harness.unmount();
  });

  it("changes redraw the covers: a new name shows on all five", async () => {
    const t = await mount({ phone: false });
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Cover"));
    await t.type(t.q('[data-fieldkey="data.firstName"] input'), "Zelda");
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".design-open"));
    for (const radio of t.looks()) assert.match(radio.querySelector(".own-cover")!.innerHTML, /zelda/i);
    await t.harness.unmount();
  });
});

describe("a cover that cannot be drawn, and unusual names", () => {
  it("half of a cut-off emoji in a name is left out of the covers (design-v1.13), and the rest is drawn", async () => {
    const bad = profileA();
    (bad.data as Record<string, unknown>).firstName = "\uD83C";
    const t = await mount({ phone: false, profile: bad });
    await t.toDesign();
    assert.equal(t.looks().length, 5, "the choices are still there");
    for (const radio of t.looks()) {
      assert.ok(radio.querySelector(".own-cover .ac"), "drawn");
      assert.equal(LONE_SURROGATE.test(radio.querySelector(".own-cover")!.innerHTML), false);
    }
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Cover"));
    await t.type(t.q('[data-fieldkey="data.firstName"] input'), "Avery");
    await t.press(t.q("[aria-label='Back to all sections']"));
    await t.press(t.q(".design-open"));
    for (const radio of t.looks()) assert.match(radio.querySelector(".own-cover")!.innerHTML, /avery/i);
    await t.harness.unmount();
  });

  for (const first of ["🏀Alex", "👨‍👩‍👧Sam", "<b>x</b>", "\"quoted\" & co"]) {
    it(`first name ${JSON.stringify(first)}: all five covers draw, escaped, with no half characters`, async () => {
      const p = profileA();
      (p.data as Record<string, unknown>).firstName = first;
      const t = await mount({ phone: false, profile: p });
      await t.toDesign();
      for (const radio of t.looks()) {
        const cover = radio.querySelector(".own-cover")!;
        assert.ok(cover.querySelector(".ac"));
        assert.equal(LONE_SURROGATE.test(cover.innerHTML), false);
        if (first.includes("<")) assert.ok((cover.textContent ?? "").includes(first), "markup in a name is shown as text (an attribute may hold it, harmlessly, but no element is made from it)");
      }
      await t.harness.unmount();
    });
  }
});

describe("My page's own cover card (phones)", () => {
  it("shows the public cover, the name, the look and the address, and says it is a private draft, never that it is live", async () => {
    const p = withPrivate();
    const t = await mount({ profile: p });
    const card = t.q("[data-testid=me-card]")!;
    assert.ok(card.querySelector(".me-art .ac"));
    assert.equal(card.querySelector(".me-art")?.innerHTML, publicCoverHtml(p));
    assert.match(card.querySelector(".me-name")?.textContent ?? "", new RegExp(nameOf(p)));
    assert.match(card.querySelector(".me-look")?.textContent ?? "", /·/);
    assert.match(card.querySelector(".me-url")?.textContent ?? "", /^athlesite\.com\/\S+/);
    assert.match(card.querySelector(".me-note")?.textContent ?? "", /Private draft · not published/);
    assert.doesNotMatch(card.textContent ?? "", /\bLive\b|Published\b(?! )/, "no false live status");
    for (const secret of ["Privately Hidden High", "private tagline words"]) assert.equal(card.innerHTML.includes(secret), false, secret);
    await t.harness.unmount();
  });

  it("the cover is a button named for what it does, and it opens Preview", async () => {
    const t = await mount();
    const cover = t.q<HTMLButtonElement>(".me-cover")!;
    assert.equal(cover.getAttribute("aria-label"), "Preview your page");
    await t.press(cover);
    assert.ok(t.q("[data-testid=studio-shell]")!.className.includes("is-visitor"));
    assert.deepEqual(t.all(".dock [aria-current]").map((n) => n.getAttribute("data-tab")), ["preview"]);
    await t.harness.unmount();
  });

  it("is only on phones: not on a computer, and gone when the screen widens", async () => {
    const t = await mount({ phone: false });
    assert.equal(t.q("[data-testid=me-card]"), null);
    await t.harness.interact(() => t.media.set(true));
    assert.ok(t.q("[data-testid=me-card]"));
    await t.harness.interact(() => t.media.set(false));
    assert.equal(t.q("[data-testid=me-card]"), null);
    await t.harness.unmount();
  });

  it("the stylesheet shows it only under 800px with the dock, and respects reduced motion and forced colors", () => {
    const css = readFileSync("src/studio/shell/connected.css", "utf8");
    const from = css.indexOf("My page's own cover card");
    const mine = css.slice(from);
    assert.ok(/\.studio-root \.me-card \{ display: none; \}/.test(mine), "hidden by default");
    assert.ok(/@media \(max-width: 799px\) \{\s*\.studio-root\.has-dock \.me-card \{ display: grid/.test(mine), "shown only with the dock under 800px");
    assert.ok(/prefers-reduced-motion: reduce\) \{ \.studio-root \.me-cover \{ transition: none/.test(mine));
    assert.ok(/forced-colors: active/.test(mine));
    assert.equal(/max-width:\s*(640|768|800)px/.test(mine), false);
  });
});

describe("the connected Studio: covers follow the draft and never another account's", () => {
  const accounts = () => ({ A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) });
  const NAME_A = nameOf(accounts().A), NAME_B = nameOf(accounts().B);

  async function connect(options: { startAs?: "A" | "B" | null; phone?: boolean } = {}) {
    const media = stubMedia(options.phone ?? true);
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: options.startAs, latencyMs: 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={pageRender} timing={TIMING} connection={{ adapter: connection.adapter }} media={media.source} />);
    const t = tools(harness, media);
    const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await t.settle(20); };
    const finish = async () => { connection.dispose(); await harness.unmount(); };
    return { ...t, connection, mock: connection.mock, until, finish };
  }

  it("signed out, or while nothing may be shown: no covers, no My page card, no name", async () => {
    const t = await connect({ startAs: null });
    await t.settle(200);
    assert.equal(t.q(".own-cover"), null);
    assert.equal(t.q("[data-testid=me-card]"), null);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A) || t.harness.container.innerHTML.includes(NAME_B), false);
    await t.finish();
  });

  it("A's covers go with A's draft; B gets B's own, with nothing of A anywhere, even if A was on Design", async () => {
    const t = await connect();
    await t.until(() => t.q("[data-testid=me-card]") !== null);
    assert.match(t.q(".me-art")!.innerHTML, new RegExp(NAME_A, "i"));
    await t.toDesign();
    for (const radio of t.looks()) assert.match(radio.querySelector(".own-cover")!.innerHTML, new RegExp(NAME_A, "i"));
    await t.harness.interact(() => t.mock.signInAs("B"));
    await t.until(() => t.mock.state().who === "B" && t.q("main.work") !== null);
    await t.settle(150);
    const page = t.harness.container.innerHTML;
    assert.equal(page.includes(NAME_A), false, "nothing of A is anywhere on the page");
    await t.press(t.q(".dock [data-tab=design]"));
    for (const radio of t.looks()) assert.match(radio.querySelector(".own-cover")!.innerHTML, new RegExp(NAME_B, "i"));
    await t.finish();
  });

  it("a session that ends removes the covers with the draft", async () => {
    const t = await connect();
    await t.until(() => t.q("[data-testid=me-card]") !== null);
    await t.harness.interact(() => t.mock.expireSession());
    await t.until(() => t.q("[data-testid=me-card]") === null);
    assert.equal(t.q(".own-cover"), null);
    assert.equal(t.harness.container.innerHTML.includes(NAME_A), false);
    await t.finish();
  });

  it("a chosen look is autosaved as the draft's own design setting, with no new field, and is selected again after a reload", async () => {
    const t = await connect({ phone: false });
    await t.until(() => t.q("main.work") !== null);
    await t.press(t.q(".design-open"));
    const before = Object.keys(t.mock.row("A")!.design_settings as unknown as Record<string, unknown>).sort();
    const start = t.lookName(t.checkedLook()!);
    const target = catalog.map((l) => l.name).find((n) => n !== start)!;
    const targetId = catalog.find((l) => l.name === target)!.id;
    await t.press(t.looks().find((n) => t.lookName(n) === target));
    await t.until(() => (t.mock.row("A")!.design_settings as unknown as { look: string }).look === targetId, 3000);
    const stored = t.mock.row("A")!.design_settings as unknown as Record<string, unknown>;
    assert.equal(stored.look, targetId);
    for (const key of Object.keys(stored)) assert.ok(before.includes(key) || ["look", "palette", "type", "layout", "accent"].includes(key), `no new saved field: ${key}`);
    t.connection.adapter.reload();
    await t.until(() => t.q("main.work") !== null, 1500);
    await t.settle(200);
    if (!t.q(".look-cards")) await t.press(t.q(".design-open"));
    assert.equal(t.lookName(t.checkedLook()!), target, "selected again after a reload");
    await t.finish();
  });
});
