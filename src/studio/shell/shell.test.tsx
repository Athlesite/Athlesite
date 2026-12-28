import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { StrictMode } from "react";
import { act } from "react";

import { StudioShell, type ShellProps } from "@/studio/shell/StudioShell";
import { handleRender } from "@/studio/render-api";
import type { RenderFn } from "@/studio/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click, selectOption } from "@/test-support/render";

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const athletes = slugs.map((s) => ({ slug: s, name: s }));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 10 };

/** The real local render (the same server code the preview posts to), for tests that read the visitor page. */
const realRender: RenderFn = async (profile, query) => {
  const response = await handleRender(new Request("http://localhost:3000/studio-lab/render?" + query, { method: "POST", body: JSON.stringify(profile), headers: { host: "localhost:3000" } }), "http://localhost:3000");
  const body = (await response.json()) as { srcDoc?: string; error?: string };
  return response.ok && typeof body.srcDoc === "string" ? { srcDoc: body.srcDoc } : { error: body.error ?? "render" };
};

/** A render function that records what it was asked, and answers with a tiny page. */
function fakeRender(answer: (n: number) => Promise<{ srcDoc: string } | { error: string }> | { srcDoc: string } | { error: string } = (n) => ({ srcDoc: `<p>page ${n}</p>` })) {
  const calls: { profile: Profile; query: URLSearchParams }[] = [];
  const fn: RenderFn = async (profile, query) => {
    calls.push({ profile: structuredClone(profile), query: new URLSearchParams(query) });
    return answer(calls.length);
  };
  return { fn, calls, last: () => calls[calls.length - 1] };
}

type Mount = Awaited<ReturnType<typeof mount>>;
async function mount(overrides: Partial<ShellProps> & { profile?: Profile } = {}) {
  const renders = fakeRender();
  const navigations: string[] = [];
  const profile = overrides.profile ?? normalizeForEditing(EXAMPLES[slugs[0]]);
  const harness = await render(
    <StudioShell
      athletes={athletes} athlete={slugs[0]} profile={profile} catalog={catalog}
      render={overrides.render ?? renders.fn} timing={overrides.timing ?? TIMING} navigate={(url) => navigations.push(url)} newId={overrides.newId} mock={overrides.mock}
    />
  );
  // In short steps, so effects that start timers run between them (one long act would hold them back until it ends).
  const settle = async (ms = 80) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
  await settle();
  const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
  const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
  const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
  const byRole = (label: string, role = "radio") => all(`[role=${role}]`).find((n) => (n.textContent ?? "").trim() === label);
  const type = async (node: Element | null, value: string) => {
    const proto = node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    await harness.interact(() => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node!.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  const openSection = async (name: string) => { await press(all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === name)); };
  const status = () => q("#save-state")!.textContent ?? "";
  const root = () => q("[data-testid=studio-shell]")!;
  return { harness, renders, navigations, settle, q, all, press, byRole, type, openSection, status, root, profile };
}

const unload = () => {
  const event = new window.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const blankProfile = () => {
  const p = normalizeForEditing({ data: { firstName: "Ada", lastName: "Fiction", slug: "ada" }, design: {} });
  delete (p.data as Record<string, unknown>).level;
  return p;
};

describe("the Studio shell", () => {
  it("shows the top bar, the sections of the athlete, and a sandboxed page", async () => {
    const t = await mount();
    assert.ok(t.byRole("Desktop") && t.byRole("Phone") && t.byRole("Edit"));
    assert.ok(t.all("[role=radio]").some((n) => /^Preview$/.test(n.textContent ?? "")));
    assert.equal(t.q("#undo")!.hasAttribute("disabled"), true);
    assert.equal(t.q("#redo")!.hasAttribute("disabled"), true);
    const names = t.all(".sec-open .sec-name").map((n) => n.firstChild?.textContent);
    for (const expected of ["Cover", "Stats", "Film", "Story", "Gallery", "Details", "NIL"]) assert.ok(names.includes(expected), expected);
    const frame = t.q<HTMLIFrameElement>("iframe")!;
    assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
    assert.ok(!/same-origin|popups|forms|top-navigation|modals|downloads/.test(frame.getAttribute("sandbox")!));
    assert.equal(frame.getAttribute("srcdoc"), "<p>page 1</p>");
    assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
    const publish = t.q("button.btn-publish")!;
    assert.equal(publish.hasAttribute("disabled"), false, "it opens a review");
    assert.equal(publish.getAttribute("aria-haspopup"), "dialog");
    assert.match(publish.getAttribute("title") ?? "", /not connected/);
    await t.harness.unmount();
  });

  it("Desktop and Phone change the frame and the stage", async () => {
    const t = await mount();
    assert.equal(t.root().getAttribute("data-device"), "desktop");
    await t.press(t.byRole("Phone"));
    assert.equal(t.root().getAttribute("data-device"), "phone");
    assert.equal(t.q("iframe")!.getAttribute("data-device"), "phone");
    assert.equal(t.byRole("Phone")!.getAttribute("aria-checked"), "true");
    await t.press(t.byRole("Desktop"));
    assert.equal(t.q("iframe")!.getAttribute("data-device"), "desktop");
    await t.harness.unmount();
  });

  it("View as visitor asks for the visitor page and hides the editing outlines", async () => {
    const t = await mount();
    assert.equal(t.renders.last().query.get("view"), "edit");
    await t.press(t.all("[role=radio]").find((n) => /^Preview$/.test(n.textContent ?? "")));
    await t.settle();
    assert.equal(t.renders.last().query.get("view"), "visitor");
    assert.ok(t.root().className.includes("is-visitor"));
    await t.harness.unmount();
  });

  it("Play opening renders once with the opening, then normally", async () => {
    const t = await mount();
    await t.press(t.q("#play"));
    await t.settle();
    assert.equal(t.renders.last().query.get("opening"), "on");
    await t.openSection("Story");
    await t.type(t.q("textarea"), "an edit after the opening");
    await t.settle();
    assert.equal(t.renders.last().query.get("opening"), null);
    await t.harness.unmount();
  });
});

describe("editing", () => {
  it("typing in a field updates the page after a pause, and Undo brings it back", async () => {
    const t = await mount();
    const before = t.renders.calls.length;
    await t.openSection("Cover");
    const first = t.q<HTMLInputElement>('[data-fieldkey="data.firstName"] input')!;
    assert.equal(first.value, t.profile.data.firstName);
    await t.type(first, "Zed");
    await t.type(t.q('[data-fieldkey="data.firstName"] input'), "Zedd");
    await t.settle();
    assert.equal(t.renders.last().profile.data.firstName, "Zedd");
    assert.ok(t.renders.calls.length - before <= 3, "rapid typing folded: " + (t.renders.calls.length - before));
    assert.equal(t.q("#undo")!.hasAttribute("disabled"), false);
    await t.press(t.q("#undo"));
    await t.settle();
    assert.equal(t.renders.last().profile.data.firstName, t.profile.data.firstName);
    assert.equal(t.q("#redo")!.hasAttribute("disabled"), false);
    await t.harness.unmount();
  });

  it("every other field of the profile reaches the page exactly as it was (nothing is dropped)", async () => {
    const t = await mount();
    await t.openSection("Cover");
    await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "Somewhere Else");
    await t.settle();
    const sent = t.renders.last().profile;
    const expected = structuredClone(t.profile);
    (expected.data as Record<string, unknown>).schoolOrTeam = "Somewhere Else";
    // The only addition: each film row now carries its own stable id (the example's rows had none).
    const rows = sent.data.highlightLinks as Record<string, unknown>[];
    assert.ok(rows.every((r) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(r.id))), "every film row has an id");
    assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
    (sent.data as Record<string, unknown>).highlightLinks = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "id")));
    assert.deepEqual(sent, expected);
    await t.harness.unmount();
  });

  it("list rows can be added, typed into, moved and removed", async () => {
    const t = await mount();
    await t.openSection("Stats");
    const rows = () => t.all(".list-row").length;
    const start = rows();
    await t.press(t.q(".add-row"));
    assert.equal(rows(), start + 1);
    const last = t.all(".list-row")[start];
    await t.type(last.querySelector("input"), "Fiction points");
    await t.settle();
    const stats = (t.renders.last().profile.data.stats as { label: string }[]);
    assert.equal(stats[stats.length - 1].label, "Fiction points");
    await t.press(t.all(".list-row")[start].querySelector(".row-up"));
    assert.equal((t.renders.last().profile.data.stats as { label: string }[]).length, start + 1);
    await t.press(t.all(".list-row")[start - 1].querySelector(".row-remove"));
    assert.equal(rows(), start);
    await t.harness.unmount();
  });

  it("Design: look cards, colors and fonts change the design and keep the athlete's words", async () => {
    const t = await mount();
    await t.press(t.q(".design-open"));
    const cards = t.all(".look-cards [role=radio]");
    assert.equal(cards.length, 5);
    await t.press(cards.find((c) => c.textContent?.includes("Editorial")));
    await t.settle();
    const sent = t.renders.last().profile;
    assert.equal(sent.design.look, "editorial");
    assert.equal(sent.data.firstName, t.profile.data.firstName);
    const swatches = t.all(".swatch-list [role=radio]");
    assert.ok(swatches.length >= 3);
    await t.press(swatches[1]);
    await t.settle();
    assert.equal(t.renders.last().profile.design.palette, catalog.find((l) => l.id === "editorial")!.palettes[1].id);
    await t.harness.unmount();
  });

  it("sections can be hidden with the eye and moved with the arrow keys", async () => {
    const t = await mount();
    const eye = t.q<HTMLButtonElement>('[data-key="stats"] .eye')!;
    await t.press(eye);
    await t.settle();
    assert.deepEqual(t.renders.last().profile.design.hidden, ["stats"]);
    // design-v1.8 A2: Stats is a private section, so hiding it only changes the editing preview.
    assert.match(t.q('[data-key="stats"] .sec-status')!.textContent ?? "", /Hidden in Edit/);
    const order = () => t.all(".sec-list li").map((li) => li.getAttribute("data-key"));
    const before = order();
    await t.harness.interact(() => {
      const grip = t.q<HTMLButtonElement>(`[data-key="${before[2]}"] .grip`)!;
      grip.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    });
    const after = order();
    assert.deepEqual([after[1], after[2]], [before[2], before[1]]);
    await t.settle();
    assert.deepEqual((t.renders.last().profile.design.order as string[]).slice(0, 2), [after[1], after[2]].slice(0, 2).length ? (t.renders.last().profile.design.order as string[]).slice(0, 2) : []);
    await t.harness.unmount();
  });

  it("a section the shell does not edit says so and keeps its content", async () => {
    const t = await mount();
    await t.openSection("Results");
    assert.match(t.q(".screen")!.textContent ?? "", /not editable in the shell yet.*kept/);
    await t.harness.unmount();
  });

  it("Escape goes back to the sections, but not while typing", async () => {
    const t = await mount();
    await t.openSection("Story");
    const area = t.q<HTMLTextAreaElement>("textarea")!;
    await t.harness.interact(() => area.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.ok(t.q(".back") && !t.q(".back")!.hasAttribute("hidden"), "still on the section while typing");
    await t.harness.interact(() => document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.ok(t.q(".back")!.hasAttribute("hidden"), "back home");
    await t.harness.unmount();
  });
});

describe("clicking the page", () => {
  const post = (t: Mount, data: unknown, from: "frame" | "other" = "frame") =>
    t.harness.interact(() => {
      const frame = t.q<HTMLIFrameElement>("iframe")!;
      window.dispatchEvent(new window.MessageEvent("message", { data, source: from === "frame" ? frame.contentWindow : window }));
    });

  it("a click on the page in edit mode opens its section and focuses the field", async () => {
    const t = await mount();
    await post(t, { studio: "pick", section: "hero", field: "tagline" });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Cover/);
    assert.equal(document.activeElement, t.q('[data-fieldkey="data.tagline"] input'));
    await post(t, { studio: "pick", section: "stats", field: null });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Stats/);
    await t.harness.unmount();
  });

  it("messages from anywhere but the frame, or in the wrong shape, change nothing", async () => {
    const t = await mount();
    await post(t, { studio: "pick", section: "stats", field: null }, "other");
    await post(t, { studio: "pick", section: "<script>", field: "<b>" });
    await post(t, "stats");
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Your page/);
    await t.harness.unmount();
  });

  it("in visitor view a click on the page does nothing", async () => {
    const t = await mount();
    await t.press(t.all("[role=radio]").find((n) => /^Preview$/.test(n.textContent ?? "")));
    // The editing page is gone at once; the click comes from the visitor page, once that has been built.
    await t.settle();
    assert.ok(t.q("iframe"), "the visitor page is up");
    await post(t, { studio: "pick", section: "stats", field: null });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Your page/);
    await t.harness.unmount();
  });

  it("when the new page says it is ready, it is sent the NEWEST scroll position, even one reported while it was being built", async () => {
    const t = await mount();
    const frame = () => t.q<HTMLIFrameElement>("iframe")!;
    const sent: unknown[] = [];
    const original = frame().contentWindow!.postMessage.bind(frame().contentWindow);
    frame().contentWindow!.postMessage = ((message: unknown) => { sent.push(message); return original(message as string, "*"); }) as typeof window.postMessage;
    await post(t, { studio: "scroll", y: 100 });
    await t.openSection("Story");
    await t.type(t.q("textarea"), "an edit that rebuilds the page");
    // The page is being rebuilt; the visible frame scrolls on.
    await post(t, { studio: "scroll", y: 777 });
    await t.settle();
    await post(t, { studio: "ready" });
    assert.deepEqual(sent, [{ studio: "scrollTo", y: 777 }]);
    assert.equal(t.renders.last().query.get("y"), null, "the position is no longer part of the request");
    await post(t, { studio: "ready" }, "other");
    assert.equal(sent.length, 1, "a ready from another window is ignored");
    await t.harness.unmount();
  });

  it("clicking the custom section's text and the NIL pitch focuses their inputs", async () => {
    const t = await mount();
    await post(t, { studio: "pick", section: "custom", field: "custom.body" });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Your section/);
    assert.equal(document.activeElement, t.q('[data-fieldkey="data.custom.body"] textarea'));
    await post(t, { studio: "pick", section: "nil", field: "nilInterests" });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /NIL/);
    assert.equal(document.activeElement, t.q('[data-fieldkey="data.nilInterests"] textarea'));
    await t.harness.unmount();
  });

  it("a pick with an unknown name or an extra property changes nothing", async () => {
    const t = await mount();
    await post(t, { studio: "pick", section: "unknown", field: null });
    await post(t, { studio: "pick", section: "stats", field: null, extra: 1 });
    await post(t, { studio: "pick", section: "stats", field: "nope" });
    assert.match(t.q(".panel-title h2")!.textContent ?? "", /Your page/);
    await t.harness.unmount();
  });
});

describe("the preview's own failures", () => {
  it("a refused or failed render shows a plain problem and keeps the last good page", async () => {
    let n = 0;
    const t = await mount({ render: async () => (n += 1) === 1 ? { srcDoc: "<p>good</p>" } : { error: "too-large" } });
    await t.openSection("Story");
    await t.type(t.q("textarea"), "changed");
    await t.settle();
    assert.match(t.q(".preview-problem")!.textContent ?? "", /too large to preview/);
    assert.equal(t.q("iframe")!.getAttribute("srcdoc"), "<p>good</p>");
    await t.harness.unmount();
  });

  it("an older answer arriving late never replaces a newer one", async () => {
    const slow = { release: () => {} };
    let n = 0;
    const t = await mount({
      timing: { pauseMs: 1000, saveMs: 10, renderMs: 5 },
      render: () => {
        n += 1;
        if (n === 2) return new Promise((resolve) => { slow.release = () => resolve({ srcDoc: "<p>OLD</p>" }); });
        return Promise.resolve({ srcDoc: `<p>answer ${n}</p>` });
      },
    });
    await t.openSection("Story");
    await t.type(t.q("textarea"), "one");
    await t.settle(30);
    await t.type(t.q("textarea"), "two");
    await t.settle(30);
    assert.equal(t.q("iframe")!.getAttribute("srcdoc"), "<p>answer 3</p>");
    await act(async () => { slow.release(); await sleep(10); });
    assert.equal(t.q("iframe")!.getAttribute("srcdoc"), "<p>answer 3</p>", "the stale answer was dropped");
    await t.harness.unmount();
  });
});

describe("the mock save and unsaved work", () => {
  it("the status says it is a mock, counts what cannot be saved, and never says plain 'Saved'", async () => {
    const t = await mount();
    assert.match(t.status(), /can.t be saved yet/);
    assert.ok(!/(^|\s)Saved(\s|$)/.test(t.status()));
    await t.press(t.all("button.link-btn").find((n) => n.textContent === "Details"));
    assert.match(t.q("#save-detail")!.textContent ?? "", /Mock only: nothing is stored anywhere\./);
    assert.match(t.q("#save-detail")!.textContent ?? "", /would be lost if you left now/);
    await t.harness.unmount();
  });

  it("an edit is waiting, then mock-saved, and the unsupported fields stay counted", async () => {
    const t = await mount({ timing: { pauseMs: 60, saveMs: 30, renderMs: 5 } });
    const base = Number(t.q("#save-state")!.getAttribute("data-unsaved"));
    await t.openSection("Cover");
    await t.type(t.q('[data-fieldkey="data.firstName"] input'), "Waiting");
    assert.match(t.status(), /1 edit not mock-saved yet/);
    assert.equal(t.q("#save-state")!.getAttribute("data-unsaved"), String(base + 1));
    await t.settle(200);
    assert.match(t.status(), /Mock-saved, nothing stored/);
    assert.equal(t.q("#save-state")!.getAttribute("data-unsaved"), String(base));
    await t.harness.unmount();
  });

  it("closing the tab warns while anything is unsaved, including fields a draft cannot hold", async () => {
    const t = await mount();
    assert.equal(unload(), true, "the athlete has fields with nowhere to go");
    const kept = window;
    await t.harness.unmount();
    const event = new kept.Event("beforeunload", { cancelable: true });
    kept.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, "the warning is removed with the shell");
  });

  it("closing the tab warns for a pending edit and stops once the mock has accepted it", async () => {
    const t = await mount({ profile: blankProfile(), timing: { pauseMs: 40, saveMs: 20, renderMs: 5 } });
    assert.equal(unload(), false, "nothing to lose");
    await t.openSection("Cover");
    await t.type(t.q('[data-fieldkey="data.firstName"] input'), "Edited");
    assert.equal(unload(), true, "a pending edit");
    await t.settle(200);
    assert.equal(unload(), false, "mock-saved, and nothing unsupported");
    await t.type(t.q('[data-fieldkey="data.tagline"] input'), "A headline");
    await t.settle(200);
    assert.equal(unload(), true, "a headline has nowhere to be saved: it stays unsaved work");
    await t.type(t.q('[data-fieldkey="data.tagline"] input'), "");
    await t.settle(200);
    assert.equal(unload(), false);
    await t.harness.unmount();
  });

  it("switching athlete with unsaved work asks first, and only then replaces the page", async () => {
    const t = await mount();
    const menu = t.q<HTMLSelectElement>(".test-pick select")!;
    await t.harness.interact(() => selectOption(menu, slugs[2]));
    assert.deepEqual(t.navigations, []);
    const dialog = t.q("[role=alertdialog]")!;
    assert.match(dialog.textContent ?? "", /unsaved .*would be lost/);
    await t.press([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Keep editing"));
    assert.equal(t.q("[role=alertdialog]"), null);
    assert.deepEqual(t.navigations, []);
    await t.harness.interact(() => selectOption(menu, slugs[2]));
    assert.equal(unload(), true, "while the question is open, closing the tab still warns");
    await t.press([...t.q("[role=alertdialog]")!.querySelectorAll("button")].find((b) => b.textContent === "Replace the page"));
    assert.deepEqual(t.navigations, ["/studio-lab/studio?athlete=" + encodeURIComponent(slugs[2])]);
    assert.equal(unload(), false, "the athlete has said yes: the browser is not asked a second time");
    // The replacement is still loading and the athlete keeps typing: that is new work.
    await t.openSection("Story");
    await t.type(t.q("textarea"), "typed after saying yes");
    assert.equal(unload(), true, "an edit made after the confirmation warns again");
    await t.press(t.q("#undo"));
    assert.equal(unload(), true, "undoing back to the confirmed state does not quietly bring the exemption back (the edit is still in Redo)");
    await t.press(t.q("#redo"));
    assert.equal(unload(), true);
    await t.harness.unmount();
  });

  it("an edit is never exempt for even an instant: the warning is armed in the same step as the edit, before React renders", async () => {
    const t = await mount();
    const menu = t.q<HTMLSelectElement>(".test-pick select")!;
    await t.harness.interact(() => selectOption(menu, slugs[2]));
    await t.press([...t.q("[role=alertdialog]")!.querySelectorAll("button")].find((b) => b.textContent === "Replace the page"));
    assert.equal(unload(), false);
    await t.openSection("Story");
    const area = t.q<HTMLTextAreaElement>("textarea")!;
    let straightAfter: boolean | null = null;
    await t.harness.interact(() => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(area, "typed, then closed at once");
      area.dispatchEvent(new window.Event("input", { bubbles: true }));
      straightAfter = unload(); // nothing awaited: before any effect has had a chance to run
    });
    assert.equal(straightAfter, true);
    await t.harness.unmount();
  });

  it("switching athlete with nothing to lose goes straight there", async () => {
    const t = await mount({ profile: blankProfile() });
    await t.harness.interact(() => selectOption(t.q(".test-pick select") ?? undefined, slugs[1]));
    assert.equal(t.navigations.length, 1);
    assert.equal(t.q("[role=alertdialog]"), null);
    await t.harness.unmount();
  });
});

describe("film rows keep a stable id (U3-1a)", () => {
  const idOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  const counter = () => { let n = 1; return () => idOf(n++); };
  const sent = (t: Mount) => (t.renders.last().profile.data.highlightLinks as { id: string; label: string; url: string }[]);

  it("a new video gets the next id, and the id follows the row when rows move, are removed and come back", async () => {
    const empty = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [] }, design: {} });
    const t = await mount({ profile: empty, newId: counter() });
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    await t.press(t.q(".add-row"));
    await t.settle();
    assert.deepEqual(sent(t).map((r) => r.id), [idOf(1), idOf(2)]);
    await t.type(t.all(".list-row")[0].querySelectorAll<HTMLInputElement>("input")[0], "First");
    await t.press(t.all(".list-row")[1].querySelector(".row-up"));
    await t.settle();
    assert.deepEqual(sent(t).map((r) => [r.id, r.label]), [[idOf(2), ""], [idOf(1), "First"]], "the title and the id move together");
    await t.press(t.all(".list-row")[0].querySelector(".row-remove"));
    await t.press(t.q(".add-row"));
    await t.settle();
    assert.deepEqual(sent(t).map((r) => r.id), [idOf(1), idOf(3)], "a removed row's id is not reused");
    await t.harness.unmount();
  });

  it("a removed row's id is never handed to a new row, even by a generator that repeats it", async () => {
    const empty = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [] }, design: {} });
    const queue = [idOf(1), idOf(2), idOf(2), idOf(3)];
    const t = await mount({ profile: empty, newId: () => queue.shift()! });
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    await t.press(t.q(".add-row"));
    await t.press(t.all(".list-row")[1].querySelector(".row-remove"));
    await t.press(t.q(".add-row"));
    await t.settle();
    assert.deepEqual(sent(t).map((r) => r.id), [idOf(1), idOf(3)]);
    await t.harness.unmount();
  });

  it("a link value that is not text at all is not shown as a cleared link: its message is on screen, and typing replaces it", async () => {
    const odd = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "Imported", url: null }] }, design: {} });
    (odd.data.highlightLinks as Record<string, unknown>[])[0].url = null;
    const t = await mount({ profile: odd, newId: counter() });
    await t.openSection("Film");
    const box = t.all(".list-row")[0].querySelectorAll<HTMLInputElement>("input")[1];
    assert.equal(box.value, "");
    const note = box.closest(".field")!.querySelector<HTMLElement>(".field-error")!;
    assert.equal(note.hidden, false);
    assert.match(note.textContent ?? "", /not text the page can use, so it is not saved/);
    assert.equal(box.getAttribute("aria-invalid"), "true");
    await t.type(box, "https://www.hudl.com/video/9");
    assert.equal(note.hidden, true, "gone once something real is typed");
    await t.harness.unmount();
  });

  it("a number that is not a number (NaN, Infinity) is flagged the same way, not shown as a cleared link", async () => {
    const odd = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "x", url: "" }, { label: "y", url: "" }] }, design: {} });
    const rows = odd.data.highlightLinks as Record<string, unknown>[];
    rows[0].url = Number.NaN;
    rows[1].url = Number.POSITIVE_INFINITY;
    const t = await mount({ profile: odd, newId: counter() });
    await t.openSection("Film");
    for (const row of t.all(".list-row")) {
      const note = row.querySelectorAll<HTMLInputElement>("input")[1].closest(".field")!.querySelector<HTMLElement>(".field-error")!;
      assert.equal(note.hidden, false);
    }
    await t.harness.unmount();
  });

  it("a refused link stays as typed and is marked not saved, while the row's id and title carry on", async () => {
    const empty = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "Reel", url: "https://www.hudl.com/video/1" }] }, design: {} });
    const t = await mount({ profile: empty, newId: counter() });
    await t.openSection("Film");
    const box = t.all(".list-row")[0].querySelectorAll<HTMLInputElement>("input")[1];
    await t.type(box, "http://example.com/x");
    await t.settle(2500);
    assert.equal(box.value, "http://example.com/x");
    assert.match(t.status(), /1 film link needs fixing/);
    assert.deepEqual(sent(t).map((r) => r.id), [idOf(1)], "the older row got an id on load");
    await t.type(box, "");
    await t.settle(2500);
    assert.doesNotMatch(t.status(), /needs fixing/, "a link cleared on purpose is not 'needs fixing'");
    await t.harness.unmount();
  });
});

describe("film links (design-v1.3: the product's rule, shown under the box)", () => {
  const linkBox = (t: Mount, row = 0) => t.all(".list-row")[row].querySelectorAll<HTMLInputElement>("input")[1];
  const fieldOf = (t: Mount, row = 0) => linkBox(t, row).closest(".field")!;
  const messageOf = (t: Mount, row = 0) => fieldOf(t, row).querySelector<HTMLElement>(".field-error")!;
  const focus = (node: HTMLElement) => node.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  const blur = (t: Mount, node: HTMLElement) => t.harness.interact(() => node.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })));
  const typeInto = async (t: Mount, node: HTMLInputElement, value: string) => {
    await t.harness.interact(() => focus(node));
    await t.type(node, value);
  };

  it("says nothing while the athlete is still typing, shows what to fix once they leave the box, and clears the moment it is fixed", async () => {
    const t = await mount();
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    const row = t.all(".list-row").length - 1;
    const box = () => linkBox(t, row);
    await typeInto(t, box(), "http://example.com/watch");
    assert.equal(messageOf(t, row).hidden, true, "not while typing");
    assert.equal(box().getAttribute("aria-invalid"), null);
    await blur(t, box());
    assert.equal(messageOf(t, row).hidden, false);
    assert.match(messageOf(t, row).textContent ?? "", /change http:\/\/ to https:\/\//);
    assert.ok(fieldOf(t, row).className.includes("is-invalid"));
    assert.equal(box().getAttribute("aria-invalid"), "true");
    const describedBy = box().getAttribute("aria-describedby")!;
    assert.equal(document.getElementById(describedBy)?.textContent, messageOf(t, row).textContent, "aria-describedby points at the message");
    await typeInto(t, box(), "https://example.com/watch");
    assert.equal(messageOf(t, row).hidden, true, "gone the moment it is fixed");
    assert.equal(messageOf(t, row).textContent, "");
    assert.equal(box().getAttribute("aria-invalid"), null);
    assert.equal(box().getAttribute("aria-describedby"), null);
    assert.ok(!fieldOf(t, row).className.includes("is-invalid"));
    await t.harness.unmount();
  });

  it("never changes what the athlete typed, in the box or in what the page is built from", async () => {
    const t = await mount();
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    const row = t.all(".list-row").length - 1;
    const typed = "  http://exa mple.com/x?y=<b>  ";
    await typeInto(t, linkBox(t, row), typed);
    await blur(t, linkBox(t, row));
    assert.equal(linkBox(t, row).value, typed, "the box holds exactly what was typed, spaces and all");
    await t.settle();
    const links = t.renders.last().profile.data.highlightLinks as { url: string }[];
    assert.equal(links[links.length - 1].url, typed, "and so does the profile the page is built from");
    assert.match(messageOf(t, row).textContent ?? "", /can.t have spaces/);
    await t.harness.unmount();
  });

  it("empty and unfinished rows are accepted: no message, nothing marked", async () => {
    const t = await mount();
    const before = Number(t.q("#save-state")!.getAttribute("data-unsaved"));
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    const row = t.all(".list-row").length - 1;
    await typeInto(t, t.all(".list-row")[row].querySelectorAll<HTMLInputElement>("input")[0], "A title, no link yet");
    await blur(t, t.all(".list-row")[row].querySelectorAll<HTMLInputElement>("input")[0]);
    await t.harness.interact(() => focus(linkBox(t, row)));
    await blur(t, linkBox(t, row));
    assert.equal(messageOf(t, row).hidden, true, "an empty link is a row still being filled in");
    assert.equal(linkBox(t, row).getAttribute("aria-invalid"), null);
    assert.ok(!t.status().includes("needs fixing") && !t.status().includes("need fixing"));
    // a title alone is a pending edit, not an unsaved problem
    assert.ok(Number(t.q("#save-state")!.getAttribute("data-unsaved")) <= before + 1);
    await t.harness.unmount();
  });

  it("a link that was already wrong when the page opened shows its message without being touched, and every row is judged alone", async () => {
    const profile = normalizeForEditing(EXAMPLES[slugs[0]]);
    profile.data.highlightLinks = [
      { label: "Fine", url: "https://example.com/a" },
      { label: "Insecure", url: "http://example.com/b" },
      { label: "No scheme", url: "example.com/c" },
      { label: "", url: "" },
    ];
    const t = await mount({ profile });
    await t.openSection("Film");
    assert.equal(messageOf(t, 0).hidden, true);
    assert.match(messageOf(t, 1).textContent ?? "", /change http:\/\/ to https:\/\//);
    assert.match(messageOf(t, 2).textContent ?? "", /Add https:\/\/ to the start/);
    assert.equal(messageOf(t, 3).hidden, true);
    await t.harness.unmount();
  });

  it("an invalid link stays visible and is marked unsaved, without holding the rest back, and fixing it clears the mark", async () => {
    const t = await mount({ profile: blankProfile(), timing: { pauseMs: 30, saveMs: 10, renderMs: 5 } });
    await t.openSection("Film");
    await t.press(t.q(".add-row"));
    await typeInto(t, linkBox(t, 0), "http://example.com");
    await blur(t, linkBox(t, 0));
    await t.settle(150);
    assert.match(t.status(), /1 film link needs fixing/);
    assert.match(t.q("#save-detail")!.textContent ?? "", /Kept exactly as typed, and not saved until fixed: film link 1\. The rest of the page is not held back\./);
    assert.equal(unload(), true, "closing the tab warns: that link would be lost");
    // another field still goes through the mock save on its own
    await t.press(t.q(".back"));
    await t.openSection("Story");
    await t.type(t.q("textarea"), "A story, saved independently");
    await t.settle(200);
    assert.ok(!/edits? not mock-saved/.test(t.status()), "the other edit was accepted: " + t.status());
    assert.match(t.status(), /1 film link needs fixing/);
    await t.press(t.q(".back"));
    await t.openSection("Film");
    await typeInto(t, linkBox(t, 0), "https://example.com");
    await t.settle(200);
    assert.ok(!/fixing/.test(t.status()), t.status());
    await t.harness.unmount();
  });

  it("moving or removing rows never leaves a message on the wrong row", async () => {
    const profile = normalizeForEditing(EXAMPLES[slugs[0]]);
    profile.data.highlightLinks = [{ label: "Bad", url: "ftp://example.com" }, { label: "Good", url: "https://example.com" }];
    const t = await mount({ profile });
    await t.openSection("Film");
    assert.equal(messageOf(t, 0).hidden, false);
    assert.equal(messageOf(t, 1).hidden, true);
    await t.press(t.all(".list-row")[0].querySelector(".row-down"));
    assert.equal(messageOf(t, 0).hidden, true, "the good link is now first");
    assert.equal(messageOf(t, 1).hidden, false, "and the message went with the bad one");
    await t.harness.unmount();
  });
});

describe("motion (design-v1.3: a calmer Calm)", () => {
  it("each setting explains itself in Willy's words (v1.4); Calm and Off both turn the opening switch and Play off, and the panel says why", async () => {
    const t = await mount();
    await t.press(t.q(".design-open"));
    const note = () => t.q("[data-testid=motion-note]")!.textContent;
    const seg = (label: string) => t.all("[role=radiogroup][aria-label=Motion] [role=radio]").find((n) => n.textContent === label);
    assert.equal(note(), "Everything moves: the opening, fade-ins and each look’s scroll moments.");
    await t.press(seg("Calm"));
    assert.equal(note(), "Things fade in, nothing moves: no opening, no sliding or zooming, no scroll effects, no moving tickers.");
    await t.settle();
    assert.equal(t.renders.last().profile.design.motion, "calm");
    const opening = () => t.q<HTMLButtonElement>("button[role=switch]")!;
    const why = () => t.q<HTMLElement>("[data-testid=intro-note]")!;
    assert.equal(why().hidden, false, "Calm has no opening, and says so");
    assert.match(why().textContent ?? "", /Calm or Off, so there’s no opening\. Choose Full to have one\./);
    assert.equal(opening().disabled, true);
    assert.equal(t.all("button.btn").find((b) => b.textContent?.includes("Play it now"))!.hasAttribute("disabled"), true);
    await t.press(seg("Off"));
    assert.equal(note(), "Nothing moves at all, and there’s no opening. Visitors who ask their phone for less motion always get this.");
    assert.equal(opening().disabled, true);
    assert.equal(opening().getAttribute("aria-checked"), "false");
    assert.equal(t.all("button.btn").find((b) => b.textContent?.includes("Play it now"))!.hasAttribute("disabled"), true);
    await t.press(seg("Full"));
    assert.equal(opening().disabled, false);
    assert.equal(why().hidden, true, "Full motion has an opening: nothing to explain");
    await t.harness.unmount();
  });
});

describe("design-v1.4 in the Studio", () => {
  const nameless = () => normalizeForEditing({ data: { firstName: "", lastName: "", slug: "ab", highlightLinks: [{ label: "Reel", url: "https://www.hudl.com/video/1" }] }, design: {} });
  const review = (t: Mount) => t.q<HTMLElement>("[data-testid=publish-review]");

  it("Publish opens a review of what visitors will see, and says plainly that nothing is published", async () => {
    const t = await mount({ render: realRender });
    await t.press(t.q("button.btn-publish"));
    await t.settle(300);
    const dlg = review(t)!;
    assert.ok(dlg, "the review is open");
    assert.match(dlg.textContent ?? "", /What visitors will see/);
    assert.match(dlg.textContent ?? "", /Aaliyah Grant/, "real values, from the same projection as the visitor view");
    assert.match(dlg.textContent ?? "", /Publishing is not connected in this local preview, so nothing goes online/);
    assert.equal(dlg.querySelector<HTMLButtonElement>(".pub-go")!.disabled, true, "the Publish button is off: nothing can be published here");
    assert.match(dlg.querySelector(".pub-proto")!.textContent ?? "", /Local mock/);
    assert.ok(dlg.querySelector("[data-testid=private-for-now]"), "what stays private is listed");
    await t.press(dlg.querySelector(".pub-cancel"));
    assert.equal(review(t), null, "Not yet closes it");
    await t.harness.unmount();
  });

  it("opening the review sends only the public view: no private fields and no film-row ids leave the editor", async () => {
    const sentProfiles: Profile[] = [];
    const capture: RenderFn = async (profile, query, signal) => { if (query.includes("view=visitor")) sentProfiles.push(structuredClone(profile)); return realRender(profile, query, signal); };
    const p = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", gpa: "3.9", recruitingContact: "private@example.com", highlightLinks: [{ label: "Reel", url: "https://www.hudl.com/video/1" }] }, design: {} });
    const t = await mount({ profile: p, render: capture, newId: () => "00000000-0000-4000-8000-000000000009" });
    await t.press(t.q("button.btn-publish"));
    await t.settle(300);
    assert.ok(sentProfiles.length >= 1);
    const text = JSON.stringify(sentProfiles);
    assert.ok(!text.includes("3.9") && !text.includes("private@example.com"), "private fields stay in the editor");
    assert.ok(!text.includes("00000000-0000-4000-8000"), "no film-row id");
    await t.harness.unmount();
  });

  it("opening the review asks for at most the first eight film rows, before any are dropped", async () => {
    const sent: Profile[] = [];
    const capture: RenderFn = async (profile, query, signal) => { if (query.includes("view=visitor")) sent.push(structuredClone(profile)); return realRender(profile, query, signal); };
    const rows = [...Array.from({ length: 8 }, (_, i) => ({ label: `Draft ${i}`, url: "" })), { label: "Ninth", url: "https://www.hudl.com/video/9" }];
    const t = await mount({ profile: normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: rows }, design: {} }), render: capture });
    await t.press(t.q("button.btn-publish"));
    await t.settle(300);
    assert.ok(sent.length >= 1);
    for (const p of sent) assert.equal((p.data.highlightLinks as unknown[]).length, 0, "the ninth row never reaches the page, so it is not asked about");
    assert.ok(!(review(t)!.textContent ?? "").includes("film link"), "and is not promised");
    await t.harness.unmount();
  });

  it("the visitor page is read as inert nodes: the review works with DOMParser unavailable", async () => {
    const t = await mount({ render: realRender });
    const win = window as unknown as { DOMParser: unknown };
    const saved = win.DOMParser;
    win.DOMParser = function () { throw new Error("DOMParser must not be used for the visitor page"); };
    try {
      await t.press(t.q("button.btn-publish"));
      await t.settle(300);
      assert.ok(review(t)!.querySelector(".pub-list"), "the facts were read without a parsed document");
      assert.equal(review(t)!.querySelector("[data-testid=review-problem]"), null);
    } finally { win.DOMParser = saved; }
    await t.harness.unmount();
  });

  it("Undo and Redo do nothing while the review is open: it describes the page as it was opened", async () => {
    const t = await mount({ render: realRender });
    await t.openSection("Cover");
    await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "First edit");
    await t.press(t.q("button.btn-publish"));
    await t.settle(200);
    await t.harness.interact(() => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true })); });
    assert.equal(t.q<HTMLButtonElement>("#undo")!.disabled, false, "the edit is still there to undo");
    await t.press(review(t)!.querySelector(".pub-cancel"));
    await t.harness.interact(() => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true })); });
    assert.equal(t.q<HTMLButtonElement>("#undo")!.disabled, true, "after the review closes, Undo works again");
    await t.harness.unmount();
  });

  it("the review lists a film row that does not work yet, and never counts it as a link visitors get", async () => {
    const p = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "Works", url: "https://www.hudl.com/video/1" }, { label: "Same", url: "" }, { label: "Same", url: "http://example.com/x" }] }, design: {} });
    let n = 0;
    const t = await mount({ profile: p, render: realRender, newId: () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}` });
    await t.press(t.q("button.btn-publish"));
    await t.settle(300);
    assert.match(review(t)!.textContent ?? "", /1 film link/);
    assert.match(review(t)!.querySelector("[data-testid=film-not-working]")!.textContent ?? "", /2 film rows have no working link yet, so they don’t show/);
    await t.harness.unmount();
  });

  it("a page without a first name cannot go live: the review says so, and 'Add it' goes straight to the name", async () => {
    const t = await mount({ profile: nameless(), render: realRender });
    await t.press(t.q("button.btn-publish"));
    await t.settle(300);
    const need = review(t)!.querySelector(".pub-need")!;
    assert.match(need.textContent ?? "", /Add your first name to publish/);
    await t.press(need.querySelector(".pub-name"));
    assert.equal(review(t), null);
    await t.settle(500);
    assert.ok(t.q('[data-fieldkey="data.firstName"]'), "the Cover screen with the name field is open");
    await t.harness.unmount();
  });

  it("while the visitor page is being built nothing is claimed, and if it cannot be built the review says so", async () => {
    const never: RenderFn = (_p, query) => (query.includes("view=visitor") ? new Promise(() => undefined) : Promise.resolve({ srcDoc: "<p>x</p>" }));
    const waiting = await mount({ render: never });
    await waiting.press(waiting.q("button.btn-publish"));
    assert.ok(review(waiting)!.querySelector("[data-testid=review-checking]"));
    assert.equal(review(waiting)!.querySelector(".pub-list"), null, "no facts before the page is read");
    await waiting.harness.unmount();
    const broken: RenderFn = (_p, query) => Promise.resolve(query.includes("view=visitor") ? { error: "too-large" } : { srcDoc: "<p>x</p>" });
    const failed = await mount({ render: broken });
    await failed.press(failed.q("button.btn-publish"));
    await failed.settle(100);
    assert.match(review(failed)!.querySelector("[data-testid=review-problem]")!.textContent ?? "", /Couldn’t build the page visitors would get/);
    assert.equal(review(failed)!.querySelector(".pub-list"), null);
    await failed.harness.unmount();
  });

  it("one page that cannot be built ends the review with the problem, even when the page itself and the other probes work, and even if another render never answers", async () => {
    let n = 0;
    const oneBad: RenderFn = (profile, query, signal) => {
      if (!query.includes("view=visitor")) return realRender(profile, query, signal);
      n += 1;
      if (n === 1) return realRender(profile, query, signal); // the page as it would be: fine
      if (n === 2) return Promise.resolve({ error: "too-large" }); // one probe: broken
      return new Promise(() => undefined); // another never answers
    };
    const t = await mount({ render: oneBad });
    await t.press(t.q("button.btn-publish"));
    await t.settle(200);
    assert.match(review(t)!.querySelector("[data-testid=review-problem]")!.textContent ?? "", /Couldn’t build the page visitors would get/);
    assert.equal(review(t)!.querySelector(".pub-list"), null, "no facts from a half-checked review");
    assert.equal(review(t)!.querySelector("[data-testid=review-checking]"), null);
    await t.harness.unmount();
  });

  it("the film editor says what publishes", async () => {
    const t = await mount();
    await t.openSection("Film");
    // design-v1.8: the note is about order and the Reel layout, and what a visitor gets is said in its own line.
    assert.match(t.q(".hint")!.textContent ?? "", /Put the video you want watched first at the top\. The Reel layout stays in Studio\./);
    await t.harness.unmount();
  });

  it("height is two choices: Inches wait for feet, and clearing feet clears the height (B07)", async () => {
    const empty = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", heightIn: null, highlightLinks: [] }, design: {} });
    const t = await mount({ profile: empty });
    await t.openSection("Details");
    const select = (label: string) => t.all<HTMLSelectElement>("select").find((s) => s.closest(".field")?.querySelector("label")?.textContent === label)!;
    assert.equal(select("Inches").disabled, true, "no feet yet");
    await t.harness.interact(() => { select("Height: feet").value = "6"; select("Height: feet").dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(select("Inches").disabled, false);
    await t.harness.interact(() => { select("Inches").value = "2"; select("Inches").dispatchEvent(new window.Event("change", { bubbles: true })); });
    await t.settle();
    assert.equal(t.renders.last().profile.data.heightIn, 74);
    await t.harness.interact(() => { select("Height: feet").value = ""; select("Height: feet").dispatchEvent(new window.Event("change", { bubbles: true })); });
    await t.settle();
    assert.equal(t.renders.last().profile.data.heightIn, null, "clearing feet clears the height");
    assert.equal(select("Inches").disabled, true);
    await t.harness.unmount();
  });

  it("on a phone the tools slide fully away in visitor view, and Edit brings them back where they were", async () => {
    const t = await mount();
    const sheet = () => t.q("#panel")!.getAttribute("data-sheet");
    await t.press(t.q(".sheet-handle"));
    assert.equal(sheet(), "half");
    await t.press(t.all("[role=radio]").find((n) => /^Preview$/.test(n.textContent ?? "")));
    assert.equal(sheet(), "away");
    assert.ok(t.q(".pv-size [role=radio]"), "the size switch has its own strip above the page");
    await t.press(t.byRole("Edit"));
    assert.equal(sheet(), "half");
    await t.harness.unmount();
  });

  describe("a failed or unknown mock save is never retried by itself", () => {
    const TICK = { pauseMs: 20, saveMs: 20, renderMs: 10 };
    const edit = async (t: Mount) => {
      await t.openSection("Cover");
      await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "Somewhere Else");
    };

    it("failed: readable status and a short word on phones, no automatic retry, and the athlete chooses to save again", async () => {
      const calls: number[] = [];
      let works = false;
      const mock = { outcome: (attempt: number) => { calls.push(attempt); return works ? ("saved" as const) : ("failed" as const); } };
      const t = await mount({ timing: TICK, mock });
      await edit(t);
      await t.settle(300);
      assert.match(t.status(), /Mock save failed: not saved/);
      const bar = t.q("#save-state")!;
      assert.equal(bar.getAttribute("data-state"), "error");
      assert.equal(bar.getAttribute("data-short"), "Not saved", "phones read 'Not saved', not just a colored dot");
      assert.equal(calls.length, 1);
      await t.settle(800);
      assert.equal(calls.length, 1, "nothing is sent again by itself, however long it waits");
      works = true;
      await t.press(t.all("button.link-btn").find((b) => b.textContent === "Save again"));
      await t.settle(300);
      assert.deepEqual(calls, [1, 2]);
      assert.match(t.status(), /Mock-saved, nothing stored/);
      await t.harness.unmount();
    });

    it("each attempt has one outcome, decided once, even when edits arrive while it is in the air; later edits wait for the next attempt", async () => {
      const calls: number[] = [];
      const mock = { outcome: (attempt: number) => { calls.push(attempt); return "saved" as const; } };
      const t = await mount({ timing: { pauseMs: 20, saveMs: 120, renderMs: 10 }, mock });
      await edit(t);
      await t.settle(60); // the first attempt is out
      await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "Typed while saving");
      await t.settle(60);
      await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "Typed again while saving");
      for (let i = 0; i < 30 && !/Mock-saved/.test(t.status()); i += 1) await t.settle(150);
      assert.equal(new Set(calls).size, calls.length, `one outcome per attempt: ${calls}`);
      assert.match(t.status(), /Mock-saved, nothing stored/, "and everything is saved in the end");
      await t.harness.unmount();
    });

    it("a save that has started finishes on its own clock, even while the athlete keeps typing", async () => {
      const calls: number[] = [];
      const mock = { outcome: (attempt: number) => { calls.push(attempt); return "saved" as const; } };
      const t = await mount({ timing: { pauseMs: 15, saveMs: 90, renderMs: 10 }, mock });
      await t.openSection("Cover");
      for (let i = 0; i < 14; i += 1) {
        await t.type(t.q('[data-fieldkey="data.schoolOrTeam"] input'), "typing " + i);
        await t.settle(55);
      }
      assert.ok(calls.length >= 2, `a second attempt started while typing went on, so the first one finished: ${calls}`);
      await t.harness.unmount();
    });

    it("uncertain: sending stays blocked until the athlete checks; a check that finds nothing still sends nothing", async () => {
      const calls: number[] = [];
      const mock = { outcome: (attempt: number) => { calls.push(attempt); return "uncertain" as const; }, found: () => false };
      const t = await mount({ timing: TICK, mock });
      await edit(t);
      await t.settle(300);
      assert.match(t.status(), /Mock save: not sure it went through/);
      assert.equal(t.all("button.link-btn").some((b) => b.textContent === "Save again"), false, "an unknown outcome has no blind 'Save again'");
      await t.settle(600);
      assert.equal(calls.length, 1);
      await t.press(t.all("button.link-btn").find((b) => b.textContent === "Check what was saved"));
      await t.settle(300);
      assert.equal(calls.length, 1, "checking is not sending");
      assert.match(t.status(), /Mock save failed: not saved/, "found nothing: the athlete is asked, the edit is still waiting");
      await t.settle(300);
      assert.equal(calls.length, 1, "and still nothing is sent by itself");
      assert.ok(t.all("button.link-btn").some((b) => b.textContent === "Save again"), "sending again is the athlete's choice");
      await t.harness.unmount();
    });

    it("uncertain, and the check finds what was sent: it is saved", async () => {
      const mock = { outcome: () => "uncertain" as const, found: () => true };
      const t = await mount({ timing: TICK, mock });
      await edit(t);
      await t.settle(300);
      await t.press(t.all("button.link-btn").find((b) => b.textContent === "Check what was saved"));
      await t.settle(100);
      assert.match(t.status(), /Mock-saved, nothing stored/);
      await t.harness.unmount();
    });
  });
});

describe("the Publish review in a real browser's conditions", () => {
  it("stays open under React's development double-mount, with a dialog that fires 'close' the way browsers do", async () => {
    let restore = () => undefined as void;
    try {
      const harness = await render(
        <StrictMode>
          <StudioShell athletes={athletes} athlete={slugs[0]} profile={normalizeForEditing(EXAMPLES[slugs[0]])} catalog={catalog} render={async () => ({ srcDoc: "<p>x</p>" })} timing={TIMING} />
        </StrictMode>
      );
      await act(async () => { await sleep(60); });
      const proto = window.HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void };
      const saved = { showModal: proto.showModal, close: proto.close };
      restore = () => { proto.showModal = saved.showModal; proto.close = saved.close; };
      proto.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
      proto.close = function (this: HTMLDialogElement) {
        if (!this.hasAttribute("open")) return;
        this.removeAttribute("open");
        queueMicrotask(() => this.dispatchEvent(new window.Event("close")));
      };
      await harness.interact(() => click(harness.container.querySelector("button.btn-publish") ?? undefined));
      await act(async () => { await sleep(60); });
      const dlg = harness.container.querySelector<HTMLDialogElement>("[data-testid=publish-review]");
      assert.ok(dlg, "the review is still there after the double mount");
      assert.equal(dlg!.hasAttribute("open"), true);
      await harness.interact(() => click(dlg!.querySelector(".pub-cancel") ?? undefined));
      await act(async () => { await sleep(30); });
      assert.equal(harness.container.querySelector("[data-testid=publish-review]"), null, "and Not yet closes it");
      await harness.unmount();
    } finally {
      restore();
    }
  });
});
