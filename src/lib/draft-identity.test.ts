/**
 * One identity for the whole editor: every sign-in check, made by any layer for any
 * operation (current, superseded or disposed), is evidence about the browser now.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createDraftEditor, type DraftView, type NoDraft, type ReadyDraft } from "@/lib/draft-editor";
import { createIdentityObserver } from "@/lib/draft-identity";
import type { DraftBackend } from "@/lib/draft-client";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate, type DraftWorld } from "@/test-support/draft-editor-world";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settled = () => tick().then(tick).then(tick);
const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };
const shows = (view: DraftView, text: string) => JSON.stringify(view).includes(text);
const PRIVATE = "bio of A";

/**
 * Sign-in checks that can be held. `before` holds a check before it looks at the browser (it
 * then sees whoever is signed in when released); `after` holds it once it has looked.
 */
function checks(world: DraftWorld) {
  const real = world.backend.signIn;
  const queue: { when: "before" | "after" | "fail"; hold: ReturnType<typeof gate> }[] = [];
  let calls = 0;
  world.backend.signIn = async () => {
    calls += 1;
    const next = queue.shift();
    if (next?.when === "before" || next?.when === "fail") await next.hold.wait;
    if (next?.when === "fail") throw new Error("the check could not be made");
    const found = await real();
    if (next?.when === "after") await next.hold.wait;
    return found;
  };
  const hold = (when: "before" | "after" | "fail") => {
    const held = gate();
    queue.push({ when, hold: held });
    return held;
  };
  return { holdBefore: () => hold("before"), holdAfter: () => hold("after"), holdThenFail: () => hold("fail"), calls: () => calls };
}

async function open(world = draftWorld()) {
  const views: DraftView[] = [];
  const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => views.push(view));
  await settled();
  const ready = (): ReadyDraft => {
    const view = editor.view();
    assert.equal(view.status, "ready");
    return view as ReadyDraft;
  };
  /** Everything given to the screen from now on, and what it shows now. */
  const watch = () => {
    const from = views.length;
    return () => [...views.slice(from), editor.view()];
  };
  return { world, editor, views, ready, watch };
}

describe("the identity observer", () => {
  function backendAs(answers: (string | null | Error)[], holds: Promise<void>[] = []): DraftBackend {
    let n = 0;
    return {
      async signIn() {
        const i = n++;
        await holds[i];
        const answer = answers[i];
        if (answer instanceof Error) throw answer;
        return answer === null ? null : { userId: answer, rpc: async () => ({ data: null, error: null }), draftRow: async () => ({ data: null, error: null }) };
      },
    };
  }

  test("an older check that may be old news cannot undo a newer one", async () => {
    const first = gate();
    const changes: (string | null | undefined)[] = [];
    const id = createIdentityObserver(backendAs([ATHLETE_A, ATHLETE_B], [first.wait]), (next) => changes.push(next));
    id.reported(ATHLETE_A);
    // Issued while A is in force; held before it answers.
    const older = id.backend.signIn();
    // A newer check finds B: the account in force changes after the older one was issued.
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_B);
    first.open();
    await older;
    assert.equal(id.who(), ATHLETE_B, "an older check answering A late cannot restore A");
    assert.deepEqual(changes, [ATHLETE_A, ATHLETE_B]);
  });

  test("an older check that finds another account hides at once, and one fresh check settles it", async () => {
    const first = gate();
    const id = createIdentityObserver(backendAs([ATHLETE_B, ATHLETE_A, ATHLETE_B], [first.wait]), () => {});
    id.reported(ATHLETE_A);
    const older = id.backend.signIn();
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_A);
    first.open();
    await older;
    assert.equal(id.who(), ATHLETE_B, "it hides at once");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_B, "the fresh check found B too");
  });

  test("when the fresh check finds the reported account, the older answer is set aside", async () => {
    const first = gate();
    const C = "c0c0c0c0-0000-4000-8000-000000000000";
    const id = createIdentityObserver(backendAs([ATHLETE_B, C], [first.wait]), () => {});
    id.reported(ATHLETE_A);
    const older = id.backend.signIn();
    id.reported(C);
    first.open();
    await older;
    assert.equal(id.who(), ATHLETE_B, "an older answer naming another account hides at once");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), C, "the fresh check, newer, finds the reported account again");
  });

  test("an answer naming another account stops any check issued before it from restoring, even when nothing changes", async () => {
    // Codex round 8: B in force, then a held B answer comes in after an A check was issued.
    const holds = [gate(), gate()];
    const id = createIdentityObserver(backendAs([ATHLETE_B, ATHLETE_B, ATHLETE_A, ATHLETE_B], [holds[0].wait, undefined as never, holds[1].wait]), () => {});
    id.reported(ATHLETE_A);
    const first = id.backend.signIn();
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_B);
    const capturedA = id.backend.signIn();
    holds[0].open();
    await first;
    holds[1].open();
    await capturedA;
    assert.equal(id.who(), ATHLETE_B, "the A answer was issued before a B answer came in");
  });

  test("a settling check made too old by a newer answer is replaced, so recovery is never stranded", async () => {
    const holds = [gate(), gate(), gate()];
    const answers = [ATHLETE_B, null, ATHLETE_A, ATHLETE_A, ATHLETE_A];
    const id = createIdentityObserver(backendAs(answers, [holds[0].wait, holds[1].wait, undefined as never, holds[2].wait]), () => {});
    id.reported(ATHLETE_A);
    const c1 = id.backend.signIn();
    const c2 = id.backend.signIn();
    await id.backend.signIn();
    holds[0].open();
    await c1;
    assert.equal(id.who(), ATHLETE_B);
    holds[1].open();
    await c2;
    assert.equal(id.who(), null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A, "a second, newer settling check restored A");
    holds[2].open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A);
  });

  test("review 2: a settling check made too old by a definitive away answer is still replaced", async () => {
    const holds = [gate(), gate(), gate()];
    // c1 B (held), c2 A, c3 B (held), settle s4 A (held, made too old by c3), settle s5 A.
    const answers = [ATHLETE_B, ATHLETE_A, ATHLETE_B, ATHLETE_A, ATHLETE_A];
    const id = createIdentityObserver(backendAs(answers, [holds[0].wait, undefined as never, holds[1].wait, holds[2].wait]), () => {});
    id.reported(ATHLETE_A);
    const c1 = id.backend.signIn();
    await id.backend.signIn();
    const c3 = id.backend.signIn();
    holds[0].open();
    await c1;
    assert.equal(id.who(), ATHLETE_B);
    holds[1].open();
    await c3;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A, "a replacement settling check, newer than c3, restored A");
    holds[2].open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A, "the replaced one, too old, changes nothing");
  });

  test("a refused token hides without a settling check; a newer check restores", async () => {
    let calls = 0;
    const inner: DraftBackend = {
      async signIn() {
        calls += 1;
        return {
          userId: ATHLETE_A,
          rpc: async () => ({ data: null, error: { code: "PGRST303" }, status: 401 }),
          draftRow: async () => ({ data: null, error: null }),
        };
      },
    };
    const id = createIdentityObserver(inner, () => {});
    id.reported(ATHLETE_A);
    const who = await id.backend.signIn();
    await who!.rpc("participation_status");
    assert.equal(id.who(), null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls, 1, "no settling check");
    await id.verify();
    assert.equal(id.who(), ATHLETE_A);
  });

  test("review 5: a withdrawal made in reply to an answer, by onChange, still withdraws that answer's token", async () => {
    const signals: AbortSignal[] = [];
    const answers: (string | null)[] = [null, ATHLETE_A];
    const inner: DraftBackend = {
      async signIn() {
        const who = answers.shift() ?? null;
        return who === null
          ? null
          : { userId: who, rpc: async (_n, _a, signal) => (signals.push(signal!), { data: null, error: null }), draftRow: async () => ({ data: null, error: null }) };
      },
    };
    let replying = false;
    const id = createIdentityObserver(inner, (next, before) => {
      // In reply to the restore, the auth library reports B, then A again.
      if (next === ATHLETE_A && before === null && !replying) {
        replying = true;
        id.reported(ATHLETE_B);
        id.reported(ATHLETE_A);
      }
    });
    id.reported(ATHLETE_A);
    await id.backend.signIn();
    assert.equal(id.who(), null, "a check found nobody");
    const restoring = await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_A);
    await restoring!.rpc("anything");
    assert.equal(signals.at(-1)!.aborted, true, "the switch reported in reply withdrew this token");
  });

  test("a report is an observation too, newer than any check already out", async () => {
    const first = gate();
    const id = createIdentityObserver(backendAs([ATHLETE_A, ATHLETE_B], [first.wait]), () => {});
    id.reported(ATHLETE_A);
    const out = id.backend.signIn();
    id.reported(ATHLETE_B);
    first.open();
    await out;
    // A is not the reported account, so it hides; the fresh check then finds B.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_B);
  });

  test("a check that cannot be made changes nothing and confirms nothing", async () => {
    const id = createIdentityObserver(backendAs([ATHLETE_B, new Error("offline")]), () => {});
    await id.backend.signIn();
    await assert.rejects(() => id.backend.signIn());
    assert.equal(id.who(), ATHLETE_B);
  });

  test("the observation is applied before the caller gets the answer", async () => {
    let seenFirst: string | null | undefined;
    const id = createIdentityObserver(backendAs([ATHLETE_B]), (next) => (seenFirst = next));
    const found = await id.backend.signIn();
    assert.equal(found?.userId, ATHLETE_B);
    assert.equal(seenFirst, ATHLETE_B);
  });
});

describe("silent account switches (no sign-in report arrives)", () => {
  test("a superseded load whose check finds B hides the draft a newer load opened", async () => {
    const t = await open();
    const c = checks(t.world);
    const held = c.holdBefore();
    t.editor.reload();
    await settled();
    t.editor.reload();
    await settled();
    assert.equal(t.ready().fields.bio, PRIVATE);
    t.world.who = ATHLETE_B;
    const after = t.watch();
    held.open();
    await settled();
    for (const view of after()) assert.ok(!shows(view, PRIVATE), "A's draft is not shown once B is seen");
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("a late recheck that finds B hides the draft a reload opened since", async () => {
    const t = await open();
    const c = checks(t.world);
    // Hidden by a save that found B.
    t.ready().edit({ bio: "edit" });
    t.world.who = ATHLETE_B;
    await t.ready().flush();
    const hiddenView = t.editor.view();
    assert.equal(hiddenView.status, "account-changed");
    // Back to A; a recheck is asked for and held; a reload opens A's draft meanwhile.
    t.world.who = ATHLETE_A;
    const held = c.holdBefore();
    const late = hiddenView.status === "account-changed" ? hiddenView.recheck() : Promise.resolve();
    await tick();
    t.editor.reload();
    await settled();
    assert.equal(t.editor.view().status, "ready");
    t.world.who = ATHLETE_B;
    const after = t.watch();
    held.open();
    await late;
    await settled();
    for (const view of after()) assert.ok(!shows(view, PRIVATE));
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("a disposed autosave's check that finds B hides the draft that replaced it", async () => {
    const t = await open();
    const c = checks(t.world);
    t.ready().edit({ bio: "edit before reload" });
    const held = c.holdBefore();
    const flushing = t.ready().flush();
    await tick();
    t.editor.reload();
    await settled();
    assert.equal(t.ready().fields.bio, PRIVATE);
    t.world.who = ATHLETE_B;
    const after = t.watch();
    held.open();
    await flushing;
    await settled();
    for (const view of after()) assert.ok(!shows(view, PRIVATE));
    assert.equal(t.editor.view().status, "account-changed");
    assert.equal(t.world.writes.filter((w) => w.userId === ATHLETE_B).length, 0, "nothing was written as B");
    t.editor.stop();
  });

  test("a check that finds B hides typed input on the no-draft form too", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    assert.equal(form.status, "no-draft");
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    world.who = ATHLETE_B;
    const after = t.watch();
    await t.editor.verify();
    for (const view of after()) assert.ok(!shows(view, "typed by A"));
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("a missed report is caught by verify, which the hook runs when the tab is shown", async () => {
    const t = await open();
    t.world.who = ATHLETE_B;
    const after = t.watch();
    await t.editor.verify();
    for (const view of after()) assert.ok(!shows(view, PRIVATE));
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("while hidden by an observation, edits are refused", async () => {
    const t = await open();
    const ready = t.ready();
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    ready.edit({ bio: "typed while B is signed in" });
    t.world.who = ATHLETE_A;
    await t.editor.verify();
    assert.equal(t.ready().values.bio, PRIVATE, "the edit made while hidden was not taken");
    t.editor.stop();
  });

  test("signing out silently hides as signed-out", async () => {
    const t = await open();
    t.world.who = null;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "signed-out");
    t.editor.stop();
  });
});

describe("uncertain identity and recovery", () => {
  test("a check that cannot be made never shows a hidden draft again", async () => {
    const t = await open();
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    t.world.who = ATHLETE_A;
    t.world.offline = true;
    const view = t.editor.view();
    if (view.status === "account-changed") await view.recheck();
    await settled();
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("an older check that saw A cannot reopen what a newer one hid", async () => {
    const t = await open();
    const c = checks(t.world);
    const held = c.holdAfter();
    const older = t.editor.verify();
    await tick();
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    held.open();
    await older;
    await settled();
    assert.equal(t.editor.view().status, "account-changed", "the older answer does not count");
    t.editor.stop();
  });

  test("a newer check that finds A again shows the draft, with its kept edit, and saving resumes", async () => {
    const t = await open();
    t.ready().edit({ bio: "kept through the switch" });
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    t.world.who = ATHLETE_A;
    const view = t.editor.view();
    if (view.status === "account-changed") await view.recheck();
    await settled();
    assert.equal(t.ready().values.bio, "kept through the switch");
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "kept through the switch");
    assert.equal(t.world.writes.every((w) => w.userId === ATHLETE_A), true);
    t.editor.stop();
  });

  test("a report of B, then of A, ends in A's draft with no reload and no extra check", async () => {
    const t = await open();
    const c = checks(t.world);
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(t.editor.view().status, "account-changed");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().fields.bio, PRIVATE, "shown again on the report alone");
    assert.equal(c.calls(), 0, "reports changed accounts: no sign-in check was needed or made");
    t.editor.stop();
  });

  test("independent review: an unfinished check whose stored session names B hides A's draft and refuses input", async () => {
    const t = await open();
    t.world.who = ATHLETE_B;
    t.world.offline = true;
    const before = t.ready();
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed", "the browser's own session names B");
    before.edit({ bio: "typed by B" });
    // The network returns, still B: nothing of B's reaches A's draft.
    t.world.offline = false;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    // A signs back in and is confirmed by a newer check.
    t.world.who = ATHLETE_A;
    const view = t.editor.view();
    if (view.status === "account-changed") await view.recheck();
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE, "B's typing was never taken");
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, PRIVATE);
    assert.ok(t.world.writes.every((w) => w.changes.bio !== "typed by B"));
    t.editor.stop();
  });

  test("an unfinished check whose stored session names the reported account changes nothing", async () => {
    const t = await open();
    t.world.offline = true;
    await t.editor.verify();
    assert.equal(t.ready().fields.bio, PRIVATE, "offline editing keeps working");
    t.world.who = ATHLETE_B;
    t.world.offline = false;
    await t.editor.verify();
    t.world.who = ATHLETE_A;
    t.world.offline = true;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed", "an unverified stored session never restores");
    t.editor.stop();
  });

  test("round 8: a check that captured A cannot reopen A's draft after a later answer found B", async () => {
    const t = await open();
    const c = checks(t.world);
    const h1 = c.holdBefore();
    const p1 = t.editor.verify();
    await tick();
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    t.world.who = ATHLETE_A;
    const h3 = c.holdAfter();
    const p3 = t.editor.verify();
    await tick();
    t.world.who = ATHLETE_B;
    h1.open();
    await p1;
    const after = t.watch();
    h3.open();
    await p3;
    await settled();
    for (const view of after()) assert.ok(!shows(view, PRIVATE), "never reopened");
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("round 8: a create whose check captured A does not leave once B has been seen", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    assert.equal(form.status, "no-draft");
    if (form.status !== "no-draft") return;
    form.edit({ slug: "a-slug", bio: "typed by A" });
    const c = checks(world);
    const held = c.holdAfter();
    const creating = (t.editor.view() as typeof form).create();
    await tick();
    world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    held.open();
    await creating;
    await settled();
    assert.equal(world.creates.length, 0, "nothing was created");
    assert.equal(world.rows.has(ATHLETE_A), false);
    t.editor.stop();
  });

  test("review 2: a recovery that completes before an old load resumes leaves the form open", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    const c = checks(world);
    world.who = null;
    const held = c.holdAfter();
    t.editor.reload();
    await tick();
    world.who = ATHLETE_A;
    await t.editor.verify();
    held.open();
    await settled();
    await settled();
    const view = t.editor.view();
    assert.equal(view.status, "no-draft", "not locked");
    assert.equal(view.status === "no-draft" && view.entered.bio, "typed by A");
    await t.editor.verify();
    assert.equal(t.editor.view().status, "no-draft");
    t.editor.stop();
  });

  test("review 2: a repeated report does not restart a stopped autosave before a check agrees", async () => {
    const world = draftWorld();
    let timersSet = 0;
    const timers = { set: () => ((timersSet += 1), 0), clear: () => {} };
    const views: DraftView[] = [];
    const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: { timers, recheckMs: [] }, creations: world.creations }, (v) => views.push(v));
    await settled();
    const ready = editor.view() as ReadyDraft;
    ready.edit({ bio: "pending" });
    world.who = ATHLETE_B;
    await editor.verify();
    assert.equal(editor.view().status, "account-changed");
    const c = checks(world);
    const held = c.holdBefore();
    const before = timersSet;
    const callsBefore = c.calls();
    for (const listener of world.listeners) listener(ATHLETE_A);
    await tick();
    assert.equal(timersSet, before, "no save timer restarted while the check is out");
    assert.equal(c.calls() - callsBefore, 1, "one fresh check only");
    held.open();
    await settled();
    assert.equal(editor.view().status, "account-changed", "the check found B: still hidden");
    editor.stop();
  });

  test("review 2: a create already waiting in the transport is aborted when a check finds B", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const real = world.backend.signIn;
    const transport = gate();
    const signals: (AbortSignal | undefined)[] = [];
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async rpc(name, args, signal) {
          if (name === "create_profile_draft") {
            signals.push(signal);
            await transport.wait;
            if (signal?.aborted) throw new Error("aborted");
          }
          return who.rpc(name, args, signal);
        },
      };
    };
    const t = await open(world);
    const form = t.editor.view();
    if (form.status !== "no-draft") return assert.fail("expected the form");
    form.edit({ slug: "a-slug", bio: "typed by A" });
    const creating = (t.editor.view() as typeof form).create();
    await settled();
    assert.equal(signals.length, 1, "the create is in the transport");
    assert.equal(signals[0]?.aborted, false);
    world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(signals[0]?.aborted, true, "seeing B withdraws it");
    transport.open();
    await creating;
    await settled();
    assert.equal(world.creates.length, 0);
    t.editor.stop();
  });

  test("review 3: a save waiting inside the transport is withdrawn when a check finds B", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    const transport = gate();
    const signals: (AbortSignal | undefined)[] = [];
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async rpc(name, args, signal) {
          if (name === "save_profile_draft") {
            signals.push(signal);
            await transport.wait;
            if (signal?.aborted) throw new Error("aborted");
          }
          return who.rpc(name, args, signal);
        },
      };
    };
    const t = await open(world);
    t.ready().edit({ bio: "pending save" });
    const flushing = t.ready().flush();
    await settled();
    assert.equal(signals.length, 1, "the save is in the transport");
    assert.equal(signals[0]?.aborted, false);
    world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(signals[0]?.aborted, true, "seeing B withdraws it");
    transport.open();
    await flushing;
    await settled();
    assert.equal(world.writes.length, 0, "nothing was written");
    t.editor.stop();
  });

  test("review 3: a superseded load's read still in the transport is withdrawn too", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    const signals: (AbortSignal | undefined)[] = [];
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, draftRow: (columns, signal) => (signals.push(signal), who.draftRow(columns, signal)) };
    };
    const held = gate();
    world.holdReads = held.wait;
    const t = await open(world);
    assert.equal(signals.length, 1);
    world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(signals[0]?.aborted, true);
    held.open();
    await settled();
    assert.ok(!shows(t.editor.view(), PRIVATE));
    t.editor.stop();
  });

  test("review 3: recovery is not stranded when the load's check throws", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    const c = checks(world);
    const held = c.holdThenFail();
    t.editor.reload();
    await tick();
    world.who = ATHLETE_A;
    await t.editor.verify();
    held.open();
    await settled();
    await settled();
    const view = t.editor.view();
    assert.equal(view.status, "no-draft", "read once more after the failed check");
    assert.equal(view.status === "no-draft" && view.entered.bio, "typed by A");
    t.editor.stop();
  });

  test("review 4: a load whose check answered A after B was seen sends no read", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    let sentReads = 0;
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async draftRow(columns, signal) {
          await Promise.resolve();
          if (signal?.aborted) throw new Error("withdrawn before it left");
          sentReads += 1;
          return who.draftRow(columns, signal);
        },
      };
    };
    const t = await open(world);
    const readsAtStart = sentReads;
    const c = checks(world);
    const held = c.holdAfter();
    t.editor.reload();
    await tick();
    world.who = ATHLETE_B;
    await t.editor.verify();
    held.open();
    await settled();
    assert.equal(sentReads, readsAtStart, "the stale A answer could not be used to read");
    assert.equal(t.editor.view().status, "account-changed");
    t.editor.stop();
  });

  test("review 4: a reported switch never shows the previous account's form state", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    world.participation = "revoked";
    const t = await open(world);
    const form = t.editor.view();
    assert.equal(form.status === "no-draft" && form.participation, "revoked");
    const from = t.views.length;
    world.signInAs(ATHLETE_B);
    const right = t.views.slice(from);
    assert.ok(right.every((view) => view.status !== "no-draft"), JSON.stringify(right.map((v) => v.status)));
    assert.notEqual(t.editor.view().status, "no-draft");
    t.editor.stop();
  });

  test("review 5: a participation lookup cut off by a withdrawal never offers Create", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    world.participation = "revoked";
    const real = world.backend.signIn;
    const lookup = gate();
    let holdLookup = false;
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async rpc(name, args, signal) {
          if (name === "participation_status" && holdLookup) {
            holdLookup = false;
            await lookup.wait;
            if (signal?.aborted) throw new Error("withdrawn");
          }
          return who.rpc(name, args, signal);
        },
      };
    };
    const t = await open(world);
    assert.equal(t.editor.view().status === "no-draft" && (t.editor.view() as { canCreate: boolean }).canCreate, false);
    holdLookup = true;
    t.editor.reload();
    await settled();
    world.who = ATHLETE_B;
    await t.editor.verify();
    world.who = ATHLETE_A;
    await t.editor.verify();
    lookup.open();
    await settled();
    await settled();
    for (const view of [...t.views, t.editor.view()]) {
      if (view.status === "no-draft") assert.equal(view.canCreate, false, "never offered to a revoked athlete");
    }
    t.editor.stop();
  });

  test("review 6: a report made in reply to the editor's own update is not overwritten by the older one", async () => {
    const world = draftWorld();
    let bounce = false;
    const editor = createDraftEditor(
      { backend: world.backend, auth: world.auth, autosave: still, creations: world.creations },
      (view) => {
        if (bounce && view.status === "account-changed") {
          bounce = false;
          world.signInAs(ATHLETE_A);
        }
      }
    );
    await settled();
    (editor.view() as ReadyDraft).edit({ bio: "unsaved A" });
    bounce = true;
    world.signInAs(ATHLETE_B);
    await settled();
    await editor.verify();
    const view = editor.view();
    assert.equal(view.status, "ready", "A, reported last and confirmed, sees the draft");
    assert.equal(view.status === "ready" && view.values.bio, "unsaved A");
    await (view as ReadyDraft).flush();
    assert.equal(world.rows.get(ATHLETE_A)?.bio, "unsaved A");
    editor.stop();
  });
});

describe("private editing status belongs to the verified account only", () => {
  /** What a hidden view tells whoever is looking, and what the tab-close warning would do. */
  const told = (t: Awaited<ReturnType<typeof open>>) => {
    const view = t.editor.view();
    return {
      status: view.status,
      keeping: view.status === "signed-out" || view.status === "account-changed" ? view.keepingChanges : undefined,
      warns: t.editor.hasUnsavedWork(),
    };
  };

  test("while A has unsaved edits, B (reported, silently, or signed-out) learns nothing", async () => {
    for (const how of ["reported switch", "silent switch", "sign-out", "silent sign-out"]) {
      const t = await open();
      t.ready().edit({ bio: "A's unsaved edit" });
      assert.equal(told(t).warns, true, how + ": A is warned while A is verified");
      if (how === "reported switch") t.world.signInAs(ATHLETE_B);
      else if (how === "sign-out") t.world.signInAs(null);
      else {
        t.world.who = how === "silent switch" ? ATHLETE_B : null;
        await t.editor.verify();
      }
      await settled();
      const seen = told(t);
      assert.ok(seen.status === "account-changed" || seen.status === "signed-out", how);
      assert.equal(seen.keeping, false, how + ": the hidden view says nothing about A's work");
      assert.equal(seen.warns, false, how + ": no tab-close warning caused by A's work");
      // Nobody verified: the leave guard stays conservative and protects A's work. B verified
      // (a reported switch): only B's work counts, so A's kept edits neither block nor reveal.
      assert.equal(await t.editor.flush(), how === "reported switch" ? true : false, how + ": leave guard");
      t.editor.stop();
    }
  });

  test("no typed create input of A is revealed to B either", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    assert.equal(t.editor.hasUnsavedWork(), true);
    world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(told(t).warns, false);
    t.editor.stop();
  });

  test("A's edits are preserved for A: shown and warned about again once A is verified", async () => {
    const t = await open();
    t.ready().edit({ bio: "A's unsaved edit" });
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(told(t).warns, false);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A's unsaved edit", "kept in memory");
    assert.equal(told(t).warns, true, "A is warned again");
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "A's unsaved edit");
    t.editor.stop();
  });

  test("a stale check that still names A does not make A's work visible to B", async () => {
    const t = await open();
    const c = checks(t.world);
    t.ready().edit({ bio: "A's unsaved edit" });
    const held = c.holdAfter();
    const stale = t.editor.verify();
    await tick();
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    held.open();
    await stale;
    await settled();
    const seen = told(t);
    assert.equal(seen.status, "account-changed");
    assert.equal(seen.keeping, false);
    assert.equal(seen.warns, false);
    t.editor.stop();
  });

  test("a hidden view is false even right after a save found the sign-out: the finding reaches the observer first", async () => {
    const t = await open();
    t.ready().edit({ bio: "A's unsaved edit" });
    t.world.who = null;
    await t.ready().flush();
    const view = t.editor.view();
    assert.equal(view.status, "signed-out");
    assert.equal(view.status === "signed-out" && view.keepingChanges, false);
    t.world.who = ATHLETE_A;
    await t.editor.verify();
    assert.equal(t.editor.hasUnsavedWork(), true, "verified as A again: warned, and the edit is still there");
    t.editor.stop();
  });

  test("B's ready draft is not blocked by A's kept input, and B's own edits still block", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const form = t.editor.view();
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    world.signInAs(ATHLETE_B);
    await settled();
    const ready = t.ready();
    assert.equal(await ready.flush(), true, "nothing of B's is unsaved: A's kept input does not hold B");
    ready.edit({ bio: "B's own edit" });
    assert.equal(t.editor.hasUnsavedWork(), true);
    t.editor.stop();
  });

  test("a remount for B never sees A's tab-wide records as unsaved work", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const one = await open(world);
    const form = one.editor.view();
    if (form.status === "no-draft") form.edit({ bio: "typed by A" });
    const creating = (one.editor.view() as NoDraft).create();
    one.editor.stop();
    await creating;
    await settled();
    world.who = ATHLETE_B;
    const two = await open(world);
    assert.equal(two.editor.hasUnsavedWork(), false);
    const view = two.editor.view();
    assert.ok(!shows(view, "typed by A"));
    two.editor.stop();
  });
});
