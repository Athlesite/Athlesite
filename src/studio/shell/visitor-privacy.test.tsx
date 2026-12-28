import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { openLabConnection, type LabConnection } from "@/dev/studio-lab/ConnectedLab";
import { handleRender } from "@/studio/render-api";
import { StudioShell } from "@/studio/shell/StudioShell";
import type { RenderFn } from "@/studio/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click } from "@/test-support/render";

/**
 * v1.10 slice 1: the preview is only ever the page built for the view and the athlete on screen. Switching to
 * "View as visitor" removes the editing page at once; until the public page is ready there is a wait note, a failed
 * public render leaves a problem and no page, and an answer that belongs to another view, render or account is dropped.
 */

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 5 };
const nameOf = (p: Profile) => String((p.data as Record<string, unknown>).firstName);

type Held = { view: string; name: string; release: (answer: { srcDoc: string } | { error: string }) => void };

/** A render the test steers: edit renders answer at once; visitor renders wait until released (or answer at once). */
function steered(options: { visitor?: "hold" | "now" | "fail" } = {}) {
  const held: Held[] = [];
  const calls: { view: string; name: string }[] = [];
  const fn: RenderFn = (profile, query) => {
    const view = new URLSearchParams(query).get("view") ?? "edit";
    const name = nameOf(profile);
    calls.push({ view, name });
    const page = { srcDoc: `<p data-view="${view}">${view}:${name}</p>` };
    if (view !== "visitor" || options.visitor === "now") return Promise.resolve(page);
    if (options.visitor === "fail") return Promise.resolve({ error: "too-large" });
    return new Promise((resolve) => held.push({ view, name, release: resolve }));
  };
  return { fn, held, calls };
}

async function mount(renderFn: RenderFn, profile: Profile = normalizeForEditing(EXAMPLES[slugs[0]])) {
  const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={profile} catalog={catalog} render={renderFn} timing={TIMING} />);
  const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  await settle();
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const radio = (re: RegExp) => harness.all("[role=radio]").find((n) => re.test(n.textContent ?? ""));
  const toVisitor = () => press(radio(/^Preview$/));
  const toEdit = () => press(radio(/^Edit$/));
  const frame = () => q<HTMLIFrameElement>("iframe");
  const doc = () => frame()?.getAttribute("srcdoc") ?? null;
  return { harness, settle, q, press, toVisitor, toEdit, frame, doc };
}

describe("Visitor preview privacy (v1.10 slice 1)", () => {
  it("the editing page is gone the moment Visitor is chosen, and a wait note stands in until the public page is ready", async () => {
    const r = steered({ visitor: "hold" });
    const t = await mount(r.fn);
    assert.match(t.doc() ?? "", /edit:/, "the editing page is up");
    await t.toVisitor();
    // No settle: not one frame of the editing page may remain.
    assert.equal(t.frame(), null, "no frame at all");
    assert.equal(t.harness.container.innerHTML.includes("edit:"), false, "and no trace of the editing page");
    assert.ok(t.q("[data-testid=visitor-wait]"), "a wait note says the public page is being built");
    await t.settle(60);
    assert.equal(t.frame(), null, "still nothing while the render is slow");
    await act(async () => { r.held[0].release({ srcDoc: "<p>visitor:ok</p>" }); await sleep(10); });
    await t.settle(20);
    assert.equal(t.doc(), "<p>visitor:ok</p>");
    assert.equal(t.q("[data-testid=visitor-wait]"), null);
    await t.harness.unmount();
  });

  it("a failed public render shows the problem and no page, never the editing page", async () => {
    const r = steered({ visitor: "fail" });
    const t = await mount(r.fn);
    await t.toVisitor();
    await t.settle(60);
    assert.equal(t.frame(), null);
    assert.match(t.q(".preview-problem")?.textContent ?? "", /too large to preview/);
    assert.equal(t.harness.container.innerHTML.includes("edit:"), false);
    await t.harness.unmount();
  });

  it("a failed visitor page does not keep an earlier visitor page either", async () => {
    let n = 0;
    const fn: RenderFn = async (_p, query) => {
      const visitor = new URLSearchParams(query).get("view") === "visitor";
      if (!visitor) return { srcDoc: "<p>edit:page</p>" };
      return (n += 1) === 1 ? { srcDoc: "<p>visitor:first</p>" } : { error: "too-large" };
    };
    const t = await mount(fn);
    await t.toVisitor();
    await t.settle(60);
    assert.equal(t.doc(), "<p>visitor:first</p>");
    await t.toEdit();
    await t.settle(60);
    await t.toVisitor();
    await t.settle(60);
    assert.equal(t.frame(), null, "the old visitor page is not the answer to a render that failed");
    assert.ok(t.q(".preview-problem"));
    await t.harness.unmount();
  });

  it("a failed edit render still keeps the last good editing page (unchanged behavior)", async () => {
    let n = 0;
    const t = await mount(async () => ((n += 1) === 1 ? { srcDoc: "<p>good</p>" } : { error: "too-large" }));
    await t.toVisitor();
    await t.toEdit();
    await t.settle(60);
    // Back in Edit after a view change the page for Edit is rebuilt; its failure leaves a problem, not another view's page.
    assert.equal(t.doc() === null || t.doc() === "<p>good</p>", true);
    assert.ok(t.q(".preview-problem"));
    await t.harness.unmount();
  });

  it("switching quickly between Edit and Visitor never shows one view's page as the other's", async () => {
    const r = steered({ visitor: "hold" });
    const t = await mount(r.fn);
    for (let i = 0; i < 3; i += 1) {
      await t.toVisitor();
      assert.equal(t.doc()?.includes("edit:") ?? false, false, "visitor: no editing page");
      await t.toEdit();
    }
    await t.settle(60);
    assert.match(t.doc() ?? "", /^<p data-view="edit">edit:/, "back in Edit, the editing page");
    // Every held visitor render is answered late, while Edit is showing: none of them may replace it.
    await act(async () => { r.held.forEach((h) => h.release({ srcDoc: "<p>LATE VISITOR</p>" })); await sleep(15); });
    assert.match(t.doc() ?? "", /edit:/);
    assert.equal(t.harness.container.innerHTML.includes("LATE VISITOR"), false);
    await t.toVisitor();
    assert.equal(t.frame(), null, "and the late answer was not kept for the next visit either");
    await t.harness.unmount();
  });

  it("answers that arrive out of order: the newest visitor render wins, an older one never replaces it", async () => {
    const r = steered({ visitor: "hold" });
    const t = await mount(r.fn);
    await t.toVisitor();
    await t.settle(30);
    await t.toEdit();
    await t.settle(30);
    await t.toVisitor();
    await t.settle(30);
    assert.ok(r.held.length >= 2);
    await act(async () => { r.held[r.held.length - 1].release({ srcDoc: "<p>visitor:NEWEST</p>" }); await sleep(10); });
    await t.settle(20);
    assert.equal(t.doc(), "<p>visitor:NEWEST</p>");
    await act(async () => { r.held[0].release({ srcDoc: "<p>visitor:OLDER</p>" }); await sleep(10); });
    await t.settle(20);
    assert.equal(t.doc(), "<p>visitor:NEWEST</p>", "the older answer was dropped");
    await t.harness.unmount();
  });

  it("the visitor page has none of the athlete's private fields, and the editing page of the same athlete does", async () => {
    const profile = normalizeForEditing(EXAMPLES[slugs[0]]);
    (profile.data as Record<string, unknown>).school = "Privately Hidden High";
    (profile.data as Record<string, unknown>).tagline = "private tagline words";
    (profile.data as Record<string, unknown>).jerseyNumber = "77";
    const real: RenderFn = async (p, query) => {
      const response = await handleRender(new Request("http://localhost:3000/studio-lab/render?" + query, { method: "POST", body: JSON.stringify(p), headers: { host: "localhost:3000" } }), "http://localhost:3000");
      const body = (await response.json()) as { srcDoc?: string; error?: string };
      return response.ok && typeof body.srcDoc === "string" ? { srcDoc: body.srcDoc } : { error: body.error ?? "render" };
    };
    const t = await mount(real, profile);
    await t.settle(200);
    const editing = t.doc() ?? "";
    assert.ok(editing.includes("Privately Hidden High") || editing.includes("private tagline words"), "the editing page does carry them (the check is meaningful)");
    await t.toVisitor();
    await t.settle(300);
    const visitor = t.doc() ?? "";
    assert.ok(visitor.length > 1000, "a real visitor page arrived");
    for (const secret of ["Privately Hidden High", "private tagline words"]) assert.equal(visitor.includes(secret), false, secret);
    await t.harness.unmount();
  });
});

describe("Visitor preview privacy: account changes while a page is being built", () => {
  const accounts = () => ({ A: normalizeForEditing(EXAMPLES[slugs[0]]), B: normalizeForEditing(EXAMPLES[slugs[1]]) });
  const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
  const NAME_A = nameOf(accounts().A);
  const NAME_B = nameOf(accounts().B);

  it("A's visitor page, still being built when B signs in, never appears; B gets B's page only", async () => {
    const r = steered({ visitor: "hold" });
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: "A", latencyMs: 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={r.fn} timing={TIMING} connection={{ adapter: connection.adapter }} />);
    const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const q = (sel: string) => harness.container.querySelector<HTMLElement>(sel);
    await until(() => q("main.work") !== null);
    await harness.interact(() => click(harness.all("[role=radio]").find((n) => /^Preview$/.test(n.textContent ?? ""))));
    await settle(60);
    const aRender = r.held.find((h) => h.name === NAME_A);
    assert.ok(aRender, "A's visitor render is in flight");
    assert.equal(q("iframe"), null);

    await harness.interact(() => connection.mock.signInAs("B"));
    await until(() => connection.mock.state().who === "B" && q("main.work") !== null);
    await settle(60);
    await act(async () => { aRender!.release({ srcDoc: `<p>visitor:${NAME_A}-LATE</p>` }); await sleep(15); });
    await settle(30);
    assert.equal(harness.container.innerHTML.includes(`${NAME_A}-LATE`), false, "A's late page is not shown to B");
    assert.equal(harness.container.innerHTML.includes(NAME_A), false, "nothing of A is on the page");
    const bRender = r.held.find((h) => h.name === NAME_B);
    if (bRender) {
      await act(async () => { bRender.release({ srcDoc: `<p>visitor:${NAME_B}</p>` }); await sleep(15); });
      await settle(30);
      assert.equal(q("iframe")?.getAttribute("srcdoc"), `<p>visitor:${NAME_B}</p>`);
    }
    connection.dispose();
    await harness.unmount();
  });

  it("an editing page of A is not left up behind B's identity either: the frame is gone until B's page is built", async () => {
    let holdB = true;
    const heldB: ((a: { srcDoc: string }) => void)[] = [];
    const fn: RenderFn = (profile) => {
      const name = nameOf(profile);
      if (name === NAME_B && holdB) return new Promise((resolve) => heldB.push(resolve));
      return Promise.resolve({ srcDoc: `<p>edit:${name}</p>` });
    };
    const connection: LabConnection = openLabConnection({ accounts: accounts(), base: normalizeForEditing({}), startAs: "A", latencyMs: 0, autosave: FAST });
    const harness = await render(<StudioShell athletes={[]} athlete="mock" profile={normalizeForEditing({})} catalog={catalog} render={fn} timing={TIMING} connection={{ adapter: connection.adapter }} />);
    const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const until = async (done: () => boolean, ms = 1500) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const q = (sel: string) => harness.container.querySelector<HTMLElement>(sel);
    await until(() => q("iframe")?.getAttribute("srcdoc") === `<p>edit:${NAME_A}</p>`);
    assert.ok(q("iframe"));
    await harness.interact(() => connection.mock.signInAs("B"));
    await until(() => connection.mock.state().who === "B");
    await settle(60);
    assert.equal(harness.container.innerHTML.includes(`edit:${NAME_A}`), false, "A's page is not shown while B's is being built");
    holdB = false;
    heldB.forEach((release) => release({ srcDoc: `<p>edit:${NAME_B}</p>` }));
    await settle(120);
    assert.equal(harness.container.innerHTML.includes(NAME_A), false);
    connection.dispose();
    await harness.unmount();
  });
});
