/** The hook in a real React tree: mounting, remounting, events and cleanup. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, startTransition, StrictMode, useLayoutEffect, useState } from "react";
import { useDraftEditor } from "@/lib/use-draft-editor";
import type { DraftEditorDeps } from "@/lib/draft-editor";
import { render, click } from "@/test-support/render";
import { ATHLETE_A, ATHLETE_B, draftWorld } from "@/test-support/draft-editor-world";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
// Twice: a load starts one tick after the sign-in report.
const later = () => act(() => tick().then(tick));

/** Timers are recorded, so that a test can see none are left and none run by themselves. */
function clock() {
  const pending = new Set<number>();
  let ids = 0;
  return {
    pending,
    timers: {
      set: () => (pending.add((ids += 1)), ids),
      clear: (handle: unknown) => void pending.delete(handle as number),
    },
  };
}

function Probe({ deps }: { deps: DraftEditorDeps }) {
  const { draft, reload } = useDraftEditor(deps);
  return createElement(
    "div",
    null,
    createElement("p", null, draft.status === "ready" ? `${draft.save.phase}:${draft.values.bio}` : draft.status),
    createElement("button", { id: "edit", onClick: () => draft.status === "ready" && draft.edit({ bio: "typed" }) }, "edit"),
    createElement("button", { id: "reload", onClick: reload }, "reload")
  );
}

async function mount(world = draftWorld(), strict = false) {
  const time = clock();
  const element = createElement(Probe, {
    deps: { backend: world.backend, auth: world.auth, creations: world.creations, autosave: { timers: time.timers } },
  });
  const harness = await render(strict ? createElement(StrictMode, null, element) : element);
  await later();
  const press = (id: string) => harness.interact(() => click(harness.all(`#${id}`)[0]));
  const shown = () => harness.all("p")[0].textContent;
  const unload = () => {
    const event = new window.Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const show = async () => {
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await harness.interact(() => void document.dispatchEvent(new window.Event("visibilitychange")));
    await later();
  };
  const restore = async () => {
    const event = new window.Event("pageshow") as Event & { persisted?: boolean };
    Object.defineProperty(event, "persisted", { value: true });
    await harness.interact(() => void window.dispatchEvent(event));
    await later();
  };
  const hide = async () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await harness.interact(() => void document.dispatchEvent(new window.Event("visibilitychange")));
    await later();
  };
  return { world, harness, time, press, shown, unload, hide, show, restore };
}

describe("useDraftEditor", () => {
  test("loads, shows edits, warns before unload and saves when the tab is hidden", async () => {
    const t = await mount();
    assert.equal(t.shown(), "saved:bio of A");
    assert.equal(t.unload(), false);
    await t.press("edit");
    assert.equal(t.shown(), "unsaved:typed");
    assert.equal(t.unload(), true);
    await t.hide();
    assert.equal(t.shown(), "saved:typed");
    assert.equal(t.unload(), false);
    await t.harness.unmount();
  });

  test("under Strict Mode there is one subscription and one working controller", async () => {
    const t = await mount(draftWorld(), true);
    assert.equal(t.world.listeners.size, 1);
    assert.equal(t.shown(), "saved:bio of A");
    await t.press("edit");
    await t.hide();
    assert.equal(t.world.writes.length, 1);
    await t.harness.unmount();
    assert.equal(t.world.listeners.size, 0);
    assert.equal(t.time.pending.size, 0);
  });

  test("unmounting clears timers and subscriptions and sends nothing", async () => {
    const t = await mount();
    await t.press("edit");
    assert.ok(t.time.pending.size > 0);
    await t.harness.unmount();
    assert.equal(t.time.pending.size, 0);
    assert.equal(t.world.listeners.size, 0);
    assert.equal(t.world.writes.length, 0);
  });

  test("a remount reads the draft again and carries nothing over", async () => {
    const world = draftWorld();
    const first = await mount(world);
    await first.press("edit");
    await first.harness.unmount();
    const second = await mount(world);
    assert.equal(second.shown(), "saved:bio of A");
    assert.equal(world.reads, 2);
    await second.harness.unmount();
  });

  test("sign-out and account switches reach the screen", async () => {
    const t = await mount();
    await t.press("edit");
    await t.harness.interact(() => t.world.signInAs(null));
    assert.equal(t.shown(), "signed-out");
    // Nobody is verified: the tab-close warning says nothing about the kept edit (the tradeoff
    // in docs/proposals/editor-identity.md). It is still kept in memory for A, as the next lines show.
    assert.equal(t.unload(), false);
    await t.harness.interact(() => t.world.signInAs(ATHLETE_A));
    await later();
    assert.equal(t.shown(), "unsaved:typed", "a sign-out keeps A's edit for A");
    await t.harness.interact(() => t.world.signInAs(ATHLETE_B));
    assert.ok(!(t.harness.text() ?? "").includes("typed"), "B never sees A's edit");
    await later();
    // B is verified: A's private draft and edit are dropped from memory and B's own draft is loaded (B1).
    assert.equal(t.shown(), "saved:bio of B");
    await t.harness.interact(() => t.world.signInAs(ATHLETE_A));
    await later();
    assert.equal(t.shown(), "saved:bio of A", "A's unsaved edit did not survive a verified switch to B, and nothing claims it was saved");
    assert.equal(t.world.writes.length, 0);
    await t.harness.unmount();
  });

  test("a switch made while the tab was hidden is caught when it is shown again, with no report", async () => {
    const t = await mount();
    assert.match(t.shown() ?? "", /bio of A/);
    await t.hide();
    t.world.who = ATHLETE_B;
    await t.show();
    assert.equal(t.shown(), "account-changed");
    assert.ok(!(t.harness.text() ?? "").includes("bio of A"));
    t.world.who = ATHLETE_A;
    await t.show();
    assert.match(t.shown() ?? "", /bio of A/, "a newer check finds A again");
    await t.harness.unmount();
  });

  test("returning from the back-forward cache checks too", async () => {
    const t = await mount();
    t.world.who = null;
    await t.restore();
    assert.equal(t.shown(), "signed-out");
    await t.harness.unmount();
  });

  test("a hiding view is on the page in the same tick the check answers, not at React's next turn", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    const t = await mount(world);
    assert.match(t.shown() ?? "", /bio of A/);
    world.who = ATHLETE_B;
    let seen: string | null = null;
    let done!: () => void;
    const captured = new Promise<void>((resolve) => (done = resolve));
    world.backend.signIn = () => {
      const answer = real();
      // Registered before the editor's own reaction: it queues the capture after that reaction.
      answer.then(() => queueMicrotask(() => ((seen = t.harness.text() ?? ""), done())));
      return answer;
    };
    const event = new window.Event("pageshow") as Event & { persisted?: boolean };
    Object.defineProperty(event, "persisted", { value: true });
    window.dispatchEvent(event);
    await captured;
    assert.ok(seen !== null && !(seen as string).includes("bio of A"), "A's text was still on the page: " + seen);
    await later();
    await t.harness.unmount();
  });

  test("a report made during a React layout effect leaves nothing of A once that React work completes", async () => {
    // React cannot flush inside its own commit. This only shows the hiding update is not lost
    // or deferred past the work that triggered it; it runs inside act, so it does not by itself
    // prove timing relative to paint (that is React's documented behaviour for layout effects).
    const world = draftWorld();
    const control = { flip: () => {} };
    function Switcher() {
      const [on, setOn] = useState(false);
      useLayoutEffect(() => {
        control.flip = () => setOn(true);
      });
      useLayoutEffect(() => {
        if (on) for (const listener of world.listeners) listener(ATHLETE_B);
      }, [on]);
      return null;
    }
    const deps = { backend: world.backend, auth: world.auth, creations: world.creations, autosave: { timers: clock().timers } };
    const harness = await render(createElement("div", null, createElement(Probe, { deps }), createElement(Switcher)));
    await later();
    assert.match(harness.text() ?? "", /bio of A/);
    world.who = ATHLETE_B;
    await harness.interact(() => control.flip());
    assert.ok(!(harness.text() ?? "").includes("bio of A"));
    await later();
    await harness.unmount();
  });

  test("a reported switch inside a transition removes the previous account's form at once", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    function Form({ deps }: { deps: DraftEditorDeps }) {
      const { draft } = useDraftEditor(deps);
      if (draft.status === "no-draft") {
        return createElement("div", null,
          createElement("p", null, "form:" + (draft.entered.bio ?? "")),
          createElement("button", { id: "type", onClick: () => draft.edit({ bio: "private A" }) }, "type"));
      }
      return createElement("p", null, draft.status);
    }
    const deps = { backend: world.backend, auth: world.auth, creations: world.creations, autosave: { timers: clock().timers } };
    const harness = await render(createElement(Form, { deps }));
    await later();
    await harness.interact(() => click(harness.all("#type")[0]));
    assert.match(harness.text() ?? "", /private A/);
    world.who = ATHLETE_B;
    startTransition(() => {
      for (const listener of world.listeners) listener(ATHLETE_B);
    });
    // No act, no wait: what is on the page right after the report.
    assert.ok(!(harness.text() ?? "").includes("private A"), "still on the page: " + harness.text());
    await later();
    await harness.unmount();
  });

  test("closing the tab warns only the verified account that has unsaved work", async () => {
    const t = await mount();
    await t.press("edit");
    assert.equal(t.unload(), true, "A, verified, with an unsaved edit is warned");
    t.world.signInAs(ATHLETE_B);
    await later();
    assert.equal(t.unload(), false, "B is not warned because of A's work");
    t.world.signInAs(ATHLETE_A);
    await later();
    // B was verified in between: A's edit was dropped (B1), so there is nothing to warn about.
    assert.equal(t.unload(), false, "nothing is unsaved for A any more");
    await t.press("edit");
    assert.equal(t.unload(), true, "a new edit by A is warned about");
    await t.harness.unmount();
  });

  test("a silent switch noticed on tab shown stops the warning", async () => {
    const t = await mount();
    await t.press("edit");
    assert.equal(t.unload(), true);
    await t.hide();
    t.world.who = ATHLETE_B;
    await t.show();
    assert.equal(t.shown(), "account-changed");
    assert.equal(t.unload(), false);
    await t.harness.unmount();
  });
});
