import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { BRAND_MARK, StudioShell } from "@/studio/shell/StudioShell";
import type { RenderFn } from "@/studio/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";
import { waitUntil } from "@/test-support/wait-until";

/**
 * The design-v1.12 top bar on the connected shell. jsdom lays nothing out, so what keeps the middle still and the phone bar
 * from colliding is checked as structure and stylesheet rules here, and was measured in a real browser engine separately.
 */

const slugs = Object.keys(EXAMPLES);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fakeRender: RenderFn = async () => ({ srcDoc: "<p>page</p>" });
const base = () => normalizeForEditing({});
const NAME = [EXAMPLES[slugs[0]].data.firstName, EXAMPLES[slugs[0]].data.lastName].join(" ");

async function mount(person: Record<string, unknown> = {}) {
  const a = normalizeForEditing(EXAMPLES[slugs[0]]);
  Object.assign(a.data, person);
  const connection: LabConnection = openLabConnection({ accounts: { A: a, B: normalizeForEditing(EXAMPLES[slugs[1]]) }, base: base(), autosave: { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] } });
  const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={base()} catalog={lookCatalog()} render={fakeRender} timing={{ pauseMs: 20, saveMs: 10, renderMs: 10 }} connection={{ adapter: connection.adapter }} />);
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const key = (node: Element, name: string) => harness.interact(() => { node.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true })); });
  const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  const until = (done: () => boolean, ms = 3000) => waitUntil(done, { what: done.toString(), ms, tick: () => settle(20) });
  const type = async (selector: string, value: string) => {
    const node = q<HTMLInputElement>(selector)!;
    await harness.interact(() => {
      Object.getOwnPropertyDescriptor(node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, "value")!.set!.call(node, value);
      node.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  await until(() => q("main.work") !== null);
  return { connection, q, all, press, key, until, type, done: async () => { connection.dispose(); await harness.unmount(); } };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const openSection = async (t: Mounted, section: string) => {
  if (!t.q(`[data-key=${section}] .sec-open`)) await t.press(t.q("[aria-label='Back to all sections']"));
  await t.press(t.q(`[data-key=${section}] .sec-open`));
};
const names = (nodes: Element[]) => nodes.map((n) => (n.textContent ?? "").trim());

describe("the top bar: what is where", () => {
  it("has the full-color mark, the athlete's name and the save status on the left", async () => {
    const t = await mount();
    const img = t.q<HTMLImageElement>(".bar .brand .brand-tile img")!;
    assert.equal(img.getAttribute("src"), BRAND_MARK);
    assert.equal(img.getAttribute("alt"), "Athlesite");
    // The approved file, byte for byte (design-v1.12 `assets/brand/athlesite-mark-reference-on-dark.png`).
    assert.equal(createHash("sha256").update(readFileSync("public" + BRAND_MARK)).digest("hex"), "b23503e9bfb892139c4461d053d4b0750ab650482b24cc88b9f58b012161b507");
    assert.equal(t.q(".bar .brand .brand-name")!.textContent, NAME);
    assert.equal(t.q(".bar .brand .brand-name")!.getAttribute("title"), NAME);
    assert.ok(t.q(".bar .brand #save-state"));
    assert.equal(t.q(".bar-mid #save-state, .bar-end #save-state"), null, "nothing that changes length sits by the middle");
    await t.done();
  });

  it("has Edit / Preview, then the two sizes, then Play, in the middle", async () => {
    const t = await mount();
    assert.deepEqual([...t.q(".bar-mid")!.children].map((n) => n.id), ["mode-slot", "device-slot", "play"]);
    assert.deepEqual(names(t.all("#mode-slot [role=radio]")), ["Edit", "Preview"]);
    const sizes = t.all("#device-slot [role=radio]");
    assert.deepEqual(names(sizes), ["Desktop", "Phone"], "the icons keep their words as names");
    for (const size of sizes) assert.ok(size.querySelector("svg[aria-hidden=true]") && size.getAttribute("title"));
    await t.done();
  });

  it("follows the name as it is typed, and says Your page when there is none", async () => {
    const t = await mount();
    await openSection(t, "cover");
    await t.type('[data-fieldkey="data.firstName"] input', "Alexandria-Josephine");
    assert.match(t.q(".brand-name")!.textContent ?? "", /^Alexandria-Josephine /);
    await t.type('[data-fieldkey="data.firstName"] input', "");
    await t.type('[data-fieldkey="data.lastName"] input', "  ");
    assert.equal(t.q(".brand-name")!.textContent, "Your page");
    await t.done();
  });

  it("shows no name once the draft may not be shown", async () => {
    const t = await mount();
    await act(async () => { t.connection.mock.expireSession(); });
    await t.until(() => t.q("main.work") === null);
    assert.equal(t.q(".brand-name"), null);
    assert.ok(!t.q(".bar")!.textContent!.includes(NAME.split(" ")[0]));
    assert.ok(t.q(".brand-tile img"), "the mark stays");
    await t.done();
  });
});

describe("the top bar: save status", () => {
  it("moves through unsaved and saved without touching the middle, with a short form every time", async () => {
    const t = await mount();
    const status = () => t.q("#save-state")!;
    const middle = () => [...t.q(".bar-mid")!.querySelectorAll("button")].map((b) => b.textContent).join("|");
    const before = middle();
    const seen: string[] = [];
    const note = () => { assert.ok(status().getAttribute("data-short"), "never an empty short form"); seen.push(status().getAttribute("data-kind") ?? ""); assert.equal(middle(), before); };
    note();
    await openSection(t, "story");
    await t.type('[data-fieldkey="data.bio"] textarea', "A new story.");
    note();
    await t.until(() => status().getAttribute("data-kind") === "saved");
    note();
    assert.equal(seen[0], "saved");
    assert.notEqual(seen[1], "saved");
    assert.equal(status().getAttribute("aria-live"), "polite");
    await t.done();
  });
});

describe("the top bar: keyboard", () => {
  it("arrow keys move between Edit and Preview, with one tab stop in each group", async () => {
    const t = await mount();
    const [edit, preview] = t.all<HTMLButtonElement>("#mode-slot [role=radio]");
    assert.deepEqual([edit.tabIndex, preview.tabIndex], [0, -1]);
    await act(async () => edit.focus());
    await t.key(edit, "ArrowRight");
    assert.equal(preview.getAttribute("aria-checked"), "true");
    assert.equal(document.activeElement, preview);
    assert.ok(t.q(".studio-root.is-visitor"), "Play shows in Preview");
    await t.key(preview, "ArrowLeft");
    assert.equal(edit.getAttribute("aria-checked"), "true");
    assert.equal(t.q(".studio-root.is-visitor"), null);
    await t.done();
  });

  it("Escape closes the save details and returns to their button, and stays on the screen it was on", async () => {
    const t = await mount();
    await openSection(t, "story");
    const button = t.q<HTMLButtonElement>("[aria-controls=save-detail]")!;
    await t.press(button);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    await act(async () => button.focus());
    await t.key(button, "Escape");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, button);
    assert.ok(t.q('[data-fieldkey="data.bio"]'), "still in Story");
    await t.done();
  });
});

describe("the top bar: stylesheet", () => {
  const css = readFileSync(new URL("./bar.css", import.meta.url), "utf8");
  it("centres the middle between two equal columns, and keeps Play out of the flow and out of reach outside Preview", () => {
    assert.match(css, /\.bar\{display:grid;grid-template-columns:minmax\(0,1fr\) auto minmax\(0,1fr\)/);
    assert.match(css, /\.bar #play\{position:absolute;left:calc\(100% \+ 8px\)[^}]*visibility:hidden/);
    assert.match(css, /\.is-visitor \.bar #play\{opacity:1;visibility:visible/);
  });
  it("on phones drops the middle and the name, keeps the mark, and keeps 44px targets", () => {
    const phone = css.slice(css.indexOf("@media (max-width:799px)"));
    assert.match(phone, /\.bar-mid,\.studio-root \.bar \.brand-name\{display:none\}/);
    assert.doesNotMatch(phone, /\.brand(-tile)?\{[^}]*display:none/);
    assert.match(phone, /:is\(#undo,#redo\)\{min-width:44px;min-height:44px\}/);
  });
  it("respects reduced motion and forced colors", () => {
    assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.studio-root \.bar #play\{transition:none\}\}/);
    assert.match(css, /forced-colors:active/);
  });
  it("is loaded after the sheets it overrides", () => {
    const entry = readFileSync(new URL("../app/studio-entry.tsx", import.meta.url), "utf8");
    assert.ok(entry.indexOf("bar.css") > entry.indexOf("connected.css") && entry.indexOf("connected.css") > entry.indexOf("studio.css"));
  });
});

describe("the Number field follows the sport (design-v1.11)", () => {
  it("is offered in a sport that wears numbers, gone in one that does not, and back with the number kept", async () => {
    const t = await mount({ sport: "football" });
    await openSection(t, "cover");
    const field = () => t.q<HTMLInputElement>('[data-fieldkey="data.jerseyNumber"] input');
    const sport = async (value: string) => {
      const select = t.q<HTMLSelectElement>('[data-fieldkey="data.sport"] select')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!.call(select, value);
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
    };
    // The connected draft has no jersey field, so the number is typed here: what is checked is that switching sports keeps it.
    await t.type('[data-fieldkey="data.jerseyNumber"] input', "48");
    for (const without of ["track", "swimming"]) {
      await sport(without);
      assert.equal(field(), null, without);
    }
    await sport("football");
    assert.equal(field()?.value, "48", "the number was never thrown away");
    await t.done();
  });
});
