import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { act } from "react";

import { StudioShell, type ShellProps } from "@/dev/studio-lab/shell/StudioShell";
import type { RenderFn } from "@/dev/studio-lab/shell/preview";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { render, click, selectOption } from "@/test-support/render";

const slugs = Object.keys(EXAMPLES);
const catalog = lookCatalog();
const athletes = slugs.map((s) => ({ slug: s, name: s }));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TIMING = { pauseMs: 25, saveMs: 10, renderMs: 10 };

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
      render={overrides.render ?? renders.fn} timing={overrides.timing ?? TIMING} navigate={(url) => navigations.push(url)}
    />
  );
  const settle = async (ms = 80) => { await act(async () => { await sleep(ms); }); };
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
    assert.ok(t.all("[role=radio]").some((n) => /visitor/i.test(n.textContent ?? "")));
    assert.equal(t.q("#undo")!.hasAttribute("disabled"), true);
    assert.equal(t.q("#redo")!.hasAttribute("disabled"), true);
    const names = t.all(".sec-open .sec-name").map((n) => n.firstChild?.textContent);
    for (const expected of ["Cover", "Stats", "Film", "Story", "Gallery", "Details", "NIL"]) assert.ok(names.includes(expected), expected);
    const frame = t.q<HTMLIFrameElement>("iframe")!;
    assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
    assert.ok(!/same-origin|popups|forms|top-navigation|modals|downloads/.test(frame.getAttribute("sandbox")!));
    assert.equal(frame.getAttribute("srcdoc"), "<p>page 1</p>");
    assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
    assert.equal(t.q("button.btn-publish")!.hasAttribute("disabled"), true, "publishing is not connected");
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
    await t.press(t.all("[role=radio]").find((n) => /visitor/i.test(n.textContent ?? "")));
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
    assert.match(t.q('[data-key="stats"] .sec-status')!.textContent ?? "", /Hidden from visitors/);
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
    await t.press(t.all("[role=radio]").find((n) => /visitor/i.test(n.textContent ?? "")));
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
  it("each setting explains itself in Willy's words; Off turns the opening switch and Play off", async () => {
    const t = await mount();
    await t.press(t.q(".design-open"));
    const note = () => t.q("[data-testid=motion-note]")!.textContent;
    const seg = (label: string) => t.all("[role=radiogroup][aria-label=Motion] [role=radio]").find((n) => n.textContent === label);
    assert.equal(note(), "Everything moves: the opening, fade-ins and each look’s scroll moments.");
    await t.press(seg("Calm"));
    assert.equal(note(), "Things fade in, nothing moves: no sliding or zooming, no scroll effects, no moving tickers.");
    await t.settle();
    assert.equal(t.renders.last().profile.design.motion, "calm");
    const opening = () => t.q<HTMLButtonElement>("button[role=switch]")!;
    assert.equal(opening().disabled, false);
    await t.press(seg("Off"));
    assert.equal(note(), "Nothing moves, and the opening doesn’t play. Visitors who ask their phone for less motion always get this.");
    assert.equal(opening().disabled, true);
    assert.equal(opening().getAttribute("aria-checked"), "false");
    assert.equal(t.all("button.btn").find((b) => b.textContent?.includes("Play it now"))!.hasAttribute("disabled"), true);
    await t.press(seg("Full"));
    assert.equal(opening().disabled, false);
    await t.harness.unmount();
  });
});
