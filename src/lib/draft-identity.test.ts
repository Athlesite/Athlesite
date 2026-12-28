/**
 * One identity for the whole editor: every sign-in check, made by any layer for any
 * operation (current, superseded or disposed), is evidence about the browser now.
 */
import { test, describe } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createDraftEditor, type DraftAuth, type DraftEditor, type DraftView, type NoDraft, type ReadyDraft, type SignOutCheck, type SignOutTicket } from "@/lib/draft-editor";
import { createIdentityObserver } from "@/lib/draft-identity";
import {
  directDraftRows,
  directTokenCheck,
  libraryTokenCheck,
  supabaseDraftBackend as adapter,
  tabDraftBackend,
  type DraftRows,
  type SupabaseLike,
  type TokenCheck,
} from "@/lib/draft-backend";

/**
 * Where these tests give the adapter a stand-in client without a checker, they mean that client's auth-js, and now say
 * so: since B2-S1 review 7 the adapter never checks tokens with a given client's auth-js unless asked.
 */
const supabaseDraftBackend = (client: SupabaseLike, limitMs?: number, checker?: TokenCheck, rows?: DraftRows) =>
  adapter(client, limitMs, checker ?? libraryTokenCheck(client.auth), rows);

/** The draft read answering `read` (a `{ data, status }` answer) as raw HTTP, through the direct read (B2-S1 review 5). */
const rowsAnswering = (read: () => BackendResponse): DraftRows =>
  directDraftRows(
    (async () => {
      const answer = read();
      // No data: no body at all (a 204 may not have one).
      return new Response(answer.data === null ? null : JSON.stringify(answer.data), { status: answer.status ?? 200 });
    }) as unknown as typeof fetch,
    "https://project.example.invalid",
    "key"
  );
import { fetchDraft, sameFields, storedUserOf, uncheckedSignIn, type BackendResponse, type DraftBackend } from "@/lib/draft-client";
import { parseSaveAnswer } from "@/lib/draft-boundary";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate, type DraftWorld } from "@/test-support/draft-editor-world";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settled = () => tick().then(tick).then(tick);
const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };
const shows = (view: DraftView, text: string) => JSON.stringify(view).includes(text);
const PRIVATE = "bio of A";

/** Each editor's latest sign-out answer, so tests can confirm it as the app would (B2 review 11). */
const tickets = new WeakMap<DraftEditor, SignOutTicket>();
async function prepare(editor: DraftEditor): Promise<SignOutCheck> {
  const ticket = await editor.prepareSignOut();
  tickets.set(editor, ticket);
  return ticket.check;
}
function confirm(editor: DraftEditor, options?: { discard?: boolean }): boolean {
  const ticket = tickets.get(editor);
  if (!ticket) throw new Error("confirmed without a sign-out check");
  return ticket.confirm(options);
}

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
    // Offline: the Auth server cannot be asked, but the browser's stored session can be read.
    if (next?.when === "fail") throw uncheckedSignIn(world.who);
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

  test("a settling check made too old by a newer answer is followed by one more, so recovery is never stranded", async () => {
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
    // One settling check at a time (B1 review 4): the one out is too old to restore, so one more follows it.
    holds[2].open();
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A, "the follow-up, newer than every away answer, restored A");
  });

  test("review 2: a settling check made too old by a definitive away answer is still followed by one more", async () => {
    const holds = [gate(), gate(), gate()];
    // c1 B (held), c2 A, c3 B (held), settle s4 A (held, made too old by c3), then s5 A.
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
    holds[2].open();
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(id.who(), ATHLETE_A, "a follow-up settling check, newer than c3, restored A");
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
    // Round 12: the report of A came before B's queued cleanup had run, so it is not taken on its own word: hidden,
    // and a settling check decides.
    assert.equal(id.who(), null);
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

  test("a check that cannot reach the Auth server, while the stored session names the reported account, changes nothing", async () => {
    const id = createIdentityObserver(backendAs([ATHLETE_B, uncheckedSignIn(ATHLETE_B)]), () => {});
    id.reported(ATHLETE_B);
    await id.backend.signIn();
    await assert.rejects(() => id.backend.signIn());
    assert.equal(id.who(), ATHLETE_B);
  });

  test("B1 review: a check that cannot establish any account (the session itself unreadable) fails closed, and a later check restores", async () => {
    const id = createIdentityObserver(backendAs([new Error("the session cannot be read"), ATHLETE_B]), () => {});
    id.reported(ATHLETE_B);
    await assert.rejects(() => id.backend.signIn());
    assert.equal(id.who(), null, "hidden as nobody");
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_B, "a check issued afterwards that works restores");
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
    await settled();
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

  test("a newer check that finds A again shows A's stored draft; the edit made before B was verified is dropped and never written (B1)", async () => {
    const t = await open();
    t.ready().edit({ bio: "made before the switch" });
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    t.world.who = ATHLETE_A;
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    assert.equal(t.editor.hasUnsavedWork(), false);
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, PRIVATE);
    assert.equal(t.world.writes.length, 0);
    t.editor.stop();
  });

  test("a report of B, then of A, ends in A's draft with no reload, and nothing is ever written as B", async () => {
    const t = await open();
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.ok(!shows(t.editor.view(), PRIVATE));
    t.world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(t.ready().fields.bio, PRIVATE, "A's stored draft, loaded on the report alone");
    assert.equal(t.world.writes.length, 0);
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
    assert.equal(view.status === "no-draft" && view.entered.bio, undefined, "A's typed input was dropped when B was verified (B1)");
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
        // The first screen update after B was reported (a switch now shows "loading" for B at once).
        if (bounce && view.status !== "ready") {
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
    await settled();
    const view = editor.view();
    assert.equal(view.status, "ready", "A, reported last and confirmed, sees the draft");
    // B was reported (verified) in between: A's unsaved edit was dropped (B1), never written.
    assert.equal(view.status === "ready" && view.values.bio, PRIVATE);
    assert.equal(world.writes.length, 0);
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
      if (how === "reported switch") assert.ok(!shows(t.editor.view(), "A's unsaved edit"), "at once");
      await settled();
      const seen = told(t);
      assert.ok(how === "reported switch" ? seen.status !== "ready" || !shows(t.editor.view(), "A's unsaved edit") : seen.status === "account-changed" || seen.status === "signed-out", how);
      assert.ok(!shows(t.editor.view(), "A's unsaved edit"), how);
      assert.notEqual(seen.keeping, true, how + ": no hidden view says anything about A's work");
      assert.equal(seen.warns, false, how + ": no tab-close warning caused by A's work");
      assert.equal(await t.editor.flush(), true, how + ": the leave guard says nothing about A's work either (B1 review)");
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

  test("B1: once B is verified, A's unsaved edits are gone from memory; A comes back to the stored draft, and nothing says they were saved", async () => {
    const t = await open();
    t.ready().edit({ bio: "A's unsaved edit" });
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(told(t).warns, false);
    t.world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE, "the stored draft, not the dropped edit");
    assert.equal(told(t).warns, false, "no unsaved work: it was dropped, not saved");
    assert.equal(t.ready().save.phase, "saved", "the stored draft, which is what is saved");
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, PRIVATE, "the dropped edit was never written");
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

/**
 * B1: account identity and unsaved work. Each scenario checks the same three properties:
 *   confidentiality (nothing of one account reaches another's screen or survives in memory once
 *   another account is verified), integrity (nothing is written as, or into, the wrong account; nothing
 *   is called saved that is not known to be stored), and recoverability where it does not cost the first two.
 * Fictional identities and the in-memory stand-in database only.
 */
describe("B1: account identity and unsaved work", () => {
  const ATHLETE_C = "0a0b0c0d-1111-4222-8333-944455556666";
  /** A save whose answer is lost after the database stored it. */
  function loseNextSaveAnswer(world: DraftWorld) {
    const real = world.backend.signIn;
    let armed = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async rpc(name, args, signal) {
          const answer = await who.rpc(name, args, signal);
          if (armed && name === "save_profile_draft") {
            armed = false;
            throw new Error("the answer was lost");
          }
          return answer;
        },
      };
    };
  }
  /** Every view given to the screen, as text. */
  const allText = (t: Awaited<ReturnType<typeof open>>) => [...t.views, t.editor.view()].map((v) => JSON.stringify(v)).join("\n");

  test("1. A to B with pending edits: B sees nothing of A, nothing is written as B, A's edit leaves memory", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    t.views.length = 0;
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B");
    assert.ok(!allText(t).includes("A pending") && !allText(t).includes(PRIVATE));
    assert.equal(t.world.writes.length, 0);
    assert.equal(t.editor.hasUnsavedWork(), false);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE, "A's unsaved edit is gone: confidentiality outranks recoverability");
    t.editor.stop();
  });

  test("2. logout during a pending save: no write as anyone else, nothing shown, and 'saved' only for what is confirmed", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    const held = gate();
    t.world.holdWrites = held.wait;
    const flushing = t.ready().flush();
    await tick();
    t.world.signInAs(null);
    const view = t.editor.view();
    assert.equal(view.status, "signed-out");
    assert.ok(!shows(view, "A pending"));
    assert.equal(t.editor.hasUnsavedWork(), false, "nobody verified: no prompt that reveals A's work");
    held.open();
    // The write had left, with A's own token, before the sign-out: its answer confirms it, so it IS saved.
    assert.equal(await flushing, true);
    assert.deepEqual(t.world.writes.map((w) => w.userId), [ATHLETE_A]);
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "A pending");
    assert.ok(!shows(t.editor.view(), "A pending"), "still nothing shown while signed out");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A pending");
    assert.equal(t.ready().save.phase, "saved");
    t.editor.stop();
  });

  test("2b. logout before the pending save leaves: it never leaves, it is not called saved, and it is kept for A", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    t.world.signInAs(null);
    assert.equal(await t.editor.flush(), true, "nobody verified: the leave guard says nothing about A's kept work (B1 review)");
    assert.equal(t.world.writes.length, 0);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A pending");
    assert.notEqual(t.ready().save.phase, "saved");
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "A pending");
    t.editor.stop();
  });

  test("3. session refresh keeps the editor; a silent replacement by B is caught by a check, hides, and drops A's work", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    // A token refresh reports the same account again: nothing changes, nothing is dropped.
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A pending");
    // The session is replaced without a report (another tab): the next check finds B.
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    assert.ok(!shows(t.editor.view(), "A pending"));
    assert.equal(await t.editor.flush(), true, "nothing of A is left to save or to block on");
    assert.equal(t.world.writes.length, 0);
    t.editor.stop();
  });

  test("4. a read for A that answers after the switch to B never reaches the screen", async () => {
    const world = draftWorld();
    const held = gate();
    world.holdReads = held.wait;
    const views: DraftView[] = [];
    const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (v) => views.push(v));
    await settled();
    world.signInAs(ATHLETE_B);
    world.holdReads = null;
    held.open();
    await settled();
    await settled();
    const ready = editor.view() as ReadyDraft;
    assert.equal(ready.status, "ready");
    assert.equal(ready.fields.bio, "bio of B");
    assert.ok(views.every((v) => !shows(v, PRIVATE)), "A's late read was never shown");
    editor.stop();
  });

  test("5. an unknown write outcome: never resent blindly, never called saved, and after a switch nothing of it remains", async () => {
    const world = draftWorld();
    loseNextSaveAnswer(world);
    const t = await open(world);
    t.ready().edit({ bio: "maybe stored" });
    await t.ready().flush();
    assert.notEqual(t.ready().save.phase, "saved", "an unknown outcome is not saved");
    assert.equal(world.writes.length, 1);
    world.signInAs(ATHLETE_B);
    await settled();
    assert.ok(!shows(t.editor.view(), "maybe stored"), "B is not told about A's unknown save");
    world.signInAs(ATHLETE_A);
    await settled();
    // What A sees is what the database holds: the write had in fact landed. It was sent once.
    assert.equal(t.ready().values.bio, world.rows.get(ATHLETE_A)?.bio);
    assert.equal(world.writes.length, 1, "never sent again");
    t.editor.stop();
  });

  test("6. rapid switches A, B, C, A: each screen shows only its own account; only A's stored draft at the end", async () => {
    const world = draftWorld();
    world.rows.set(ATHLETE_C, { ...world.rows.get(ATHLETE_B)!, draft_id: "00000000-0000-4000-8000-00000000000c", bio: "bio of C" });
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    world.signInAs(ATHLETE_B);
    world.signInAs(ATHLETE_C);
    world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    for (const view of t.views) {
      const text = JSON.stringify(view);
      const owners = [PRIVATE, "A pending", "bio of B", "bio of C"].filter((x) => text.includes(x));
      assert.ok(owners.length <= 1, "never two accounts' data in one view");
    }
    assert.equal(world.writes.length, 0);
    assert.deepEqual([...world.creations.keys()].filter((k) => k !== ATHLETE_A), []);
    t.editor.stop();
  });

  test("7. leaving or closing with unsaved edits: the verified owner is warned and the leave guard holds; saved work does not hold it", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    assert.equal(t.editor.hasUnsavedWork(), true, "the tab-close prompt is armed for A");
    const held = gate();
    t.world.holdWrites = held.wait;
    const leaving = t.editor.flush();
    held.open();
    assert.equal(await leaving, true, "once stored, leaving is safe");
    assert.equal(t.editor.hasUnsavedWork(), false);
    t.editor.stop();
    assert.equal(t.editor.hasUnsavedWork(), false, "a stopped editor holds nothing and claims nothing");
  });

  test("8. conflicting draft versions: a stale save is refused, nothing is overwritten, and a switch does not clear the conflict into 'saved'", async () => {
    const t = await open();
    t.ready().edit({ bio: "A here" });
    const row = t.world.rows.get(ATHLETE_A)!;
    row.revision += 1;
    row.bio = "A elsewhere";
    await t.ready().flush();
    assert.equal(t.ready().save.phase, "conflict");
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "A elsewhere", "the newer version is kept");
    t.world.signInAs(ATHLETE_B);
    await settled();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A elsewhere", "read afresh: the stored newer version, never the refused edit");
    t.editor.stop();
  });

  test("9. autosave failure then an account change: the failed edit is never sent as B, and A gets no false 'saved'", async () => {
    const t = await open();
    t.ready().edit({ bio: "A failed" });
    t.world.offline = true;
    await t.ready().flush();
    assert.notEqual(t.ready().save.phase, "saved");
    t.world.offline = false;
    t.world.signInAs(ATHLETE_B);
    await settled();
    await t.ready().flush();
    assert.ok(t.world.writes.every((w) => w.userId === ATHLETE_B && JSON.stringify(w.changes).indexOf("A failed") < 0));
    assert.equal(t.world.rows.get(ATHLETE_B)?.bio, "bio of B");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, PRIVATE, "A's failed edit was never stored and is not shown as saved");
    t.editor.stop();
  });

  test("10. over all of the above, no screen ever holds two accounts' data and every write went to its own account", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    await t.ready().flush();
    world.signInAs(ATHLETE_B);
    await settled();
    t.ready().edit({ bio: "B pending" });
    await t.ready().flush();
    world.who = ATHLETE_A;
    await t.editor.verify();
    world.signInAs(ATHLETE_A);
    await settled();
    t.ready().edit({ bio: "A again" });
    await t.ready().flush();
    for (const view of t.views) {
      const text = JSON.stringify(view);
      assert.ok(!(text.includes("A pending") || text.includes("A again")) || !text.includes("B pending"));
    }
    for (const write of world.writes) {
      const bio = String((write.changes as { bio?: unknown }).bio ?? "");
      assert.ok(write.userId === ATHLETE_A ? bio.startsWith("A") : bio.startsWith("B"), `${write.userId.slice(0, 4)} wrote "${bio}"`);
    }
    assert.equal(world.rows.get(ATHLETE_A)?.bio, "A again");
    assert.equal(world.rows.get(ATHLETE_B)?.bio, "B pending");
    t.editor.stop();
  });

  test("an unverified stored session naming B hides A, but never drops A's work (no proof B is really there)", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    t.world.offline = true;
    t.world.who = ATHLETE_B;
    await t.editor.verify();
    assert.equal(t.editor.view().status, "account-changed");
    t.world.offline = false;
    t.world.who = ATHLETE_A;
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, "A pending", "kept: the evidence of B was never verified");
    t.editor.stop();
  });

  test("the observer: an old-news sighting of B (issued before A was confirmed again) is not used to drop A's work; a fresh one is", async () => {
    const seen: string[] = [];
    const queue: { answer: string; hold: Promise<void> }[] = [];
    const inner: DraftBackend = {
      async signIn() {
        const next = queue.shift()!;
        await next.hold;
        return { userId: next.answer, rpc: async () => ({ data: null, error: null }), draftRow: async () => ({ data: null, error: null }) };
      },
    };
    const observer = createIdentityObserver(inner, () => undefined, (account) => seen.push(account));
    observer.reported(ATHLETE_A);
    assert.deepEqual(seen, [ATHLETE_A], "a report is a verified sighting");
    const late = gate();
    queue.push({ answer: ATHLETE_B, hold: late.wait }); // issued first, answers last: old news
    const first = observer.backend.signIn();
    queue.push({ answer: ATHLETE_A, hold: Promise.resolve() }); // issued later: confirms A
    await observer.backend.signIn();
    late.open();
    queue.push({ answer: ATHLETE_A, hold: Promise.resolve() }); // the settling check the old answer asks for
    await first;
    await tick();
    assert.equal(seen.filter((x) => x === ATHLETE_B).length, 0, "old news hides, but is not proof enough to drop anything");
    queue.push({ answer: ATHLETE_B, hold: Promise.resolve() });
    await observer.backend.signIn();
    assert.equal(seen.at(-1), ATHLETE_B, "a fresh, verified sighting of B is");
    // Never for nobody, and never for an unverified stored session.
    const before = seen.length;
    const empty: DraftBackend = { signIn: async () => null };
    const nobody = createIdentityObserver(empty, () => undefined, (account) => seen.push(account));
    await nobody.backend.signIn();
    assert.equal(seen.length, before);
  });
});

describe("B1 review findings", () => {
  test("1b. the remount case exactly: the old editor's paused check answers B after it stopped; the new editor hides at once", async () => {
    const world = draftWorld();
    const c = checks(world);
    const first = await open(world);
    const held = c.holdBefore(); // the old check has not looked yet
    const late = first.editor.verify();
    await tick();
    first.editor.stop();
    const second = await open(world);
    second.ready().edit({ bio: "A pending in the new editor" });
    world.who = ATHLETE_B; // silent switch
    const settling = c.holdBefore(); // the settling check that old news asks for: held until A is back
    held.open(); // the OLD editor's check now looks, finds B, and answers
    await late;
    await tick();
    assert.equal(second.editor.view().status, "account-changed", "evidence from any editor of the tab counts");
    const view = second.editor.view();
    assert.ok(!shows(view, "A pending in the new editor"));
    // Input taken from any screen still showing A is refused while B is in force:
    (second.views.findLast((v) => v.status === "ready") as ReadyDraft | undefined)?.edit({ bio: "typed while B is in" });
    world.who = ATHLETE_A;
    settling.open();
    await second.editor.verify();
    await settled();
    assert.ok(!shows(second.editor.view(), "typed while B is in"));
    // That check was issued before A was confirmed again by the new editor's load: old news, so it hid but
    // was not proof enough to drop A's work (B1). A's pending edit is still there for A.
    assert.equal(second.ready().values.bio, "A pending in the new editor");
    second.editor.stop();
  });

  test("2. a check that cannot establish any account (the session itself unreadable) hides A and refuses input; a working check restores", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    const real = t.world.backend.signIn;
    let fail = true;
    t.world.backend.signIn = async () => {
      if (fail) {
        fail = false;
        throw new Error("the session cannot be read");
      }
      return real();
    };
    const before = t.ready();
    let calls = 0;
    const counted = t.world.backend.signIn;
    t.world.backend.signIn = async () => (calls += 1, counted());
    await t.editor.verify();
    assert.equal(t.editor.view().status, "signed-out", "fail closed");
    assert.equal(t.editor.hasUnsavedWork(), false);
    before.edit({ bio: "typed while unknown" });
    await settled();
    assert.equal(calls, 1, "no settling check is started by an answer that established nobody");
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, "A pending", "nobody else was verified: A's work is kept and comes back, and the hidden edit was refused");
    t.editor.stop();
  });

  test("3. an Auth answer that comes after the deadline still counts: a late verified B drops A's work", async () => {
    let releaseUser: (value: { data: { user: { id: string } | null }; error: null }) => void = () => {};
    const client: SupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token-of-b", user: { id: ATHLETE_B } } }, error: null }),
        getUser: () => new Promise((resolve) => (releaseUser = resolve)),
      },
      rpc: () => { throw new Error("not used"); },
      from: () => { throw new Error("not used"); },
    };
    const seen: string[] = [];
    const observer = createIdentityObserver(supabaseDraftBackend(client, 15), () => undefined, (who) => seen.push(who));
    observer.reported(ATHLETE_A);
    await assert.rejects(() => observer.backend.signIn());
    assert.equal(observer.who(), ATHLETE_B, "the stored session hides at once (unverified)");
    assert.ok(!seen.includes(ATHLETE_B), "unverified: nothing is dropped yet");
    releaseUser({ data: { user: { id: ATHLETE_B } }, error: null });
    await tick();
    assert.ok(seen.includes(ATHLETE_B), "the late, verified answer is a sighting of B: A's work is dropped");
  });

  test("4. the leave guard gives the same answer with or without a signed-out account's kept work", async () => {
    const clean = await open();
    clean.world.signInAs(null);
    const dirty = await open();
    dirty.ready().edit({ bio: "A pending" });
    dirty.world.signInAs(null);
    assert.equal(await clean.editor.flush(), await dirty.editor.flush());
    clean.editor.stop();
    dirty.editor.stop();
  });

  test("a dropped draft's old actions are inert: edit, flush, retry and recheck do nothing and do not throw", async () => {
    const t = await open();
    const old = t.ready();
    old.edit({ bio: "A pending" });
    t.world.signInAs(ATHLETE_B);
    await settled();
    old.edit({ bio: "late" });
    assert.equal(typeof (await old.flush()), "boolean");
    await old.retry();
    assert.equal(t.world.writes.length, 0);
    t.editor.stop();
  });
});

describe("B1 review findings, round 2: one observer for the tab", () => {
  async function two(world = draftWorld()) {
    const a = await open(world);
    const b = await open(world);
    return { world, a, b };
  }

  test("an unverified stored session naming the reported account never reopens what another editor's check hid", async () => {
    const { world, a, b } = await two();
    world.who = null;
    await a.editor.verify();
    assert.equal(a.editor.view().status, "signed-out");
    assert.equal(b.editor.view().status, "signed-out", "one record: both editors hidden at once");
    world.offline = true;
    world.who = ATHLETE_A; // the stored session names A, but the Auth server cannot be asked
    await b.editor.verify();
    assert.equal(a.editor.view().status, "signed-out", "an unverified hint never restores");
    assert.equal(b.editor.view().status, "signed-out");
    a.editor.stop();
    b.editor.stop();
  });

  test("an old answer naming B with two editors open starts a bounded number of checks, not a storm", async () => {
    const { world, a, b } = await two();
    const c = checks(world);
    const held = c.holdAfter();
    world.who = ATHLETE_B;
    const old = a.editor.verify(); // looks now: B
    await tick();
    world.who = ATHLETE_A;
    await b.editor.verify(); // A confirmed after it was issued
    const before = c.calls();
    held.open();
    await old;
    for (let i = 0; i < 10; i += 1) await tick();
    assert.ok(c.calls() - before <= 2, `${c.calls() - before} more checks`);
    assert.equal(a.ready().fields.bio, PRIVATE);
    assert.equal(b.ready().fields.bio, PRIVATE);
    a.editor.stop();
    b.editor.stop();
  });

  test("when a check verifies B, no editor can still show or take A's draft while another is being told", async () => {
    const world = draftWorld();
    const seenInside: DraftView[] = [];
    let other: ReturnType<typeof createDraftEditor> | null = null;
    let retained: ReadyDraft | null = null;
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (other && view.status !== "ready") {
        seenInside.push(other.view());
        retained?.edit({ bio: "typed inside the callback" });
      }
    });
    other = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    retained = other.view() as ReadyDraft;
    retained.edit({ bio: "A pending" });
    world.who = ATHLETE_B;
    await first.verify();
    assert.ok(seenInside.length > 0);
    for (const view of seenInside) assert.ok(!shows(view, PRIVATE) && !shows(view, "A pending"), view.status);
    assert.equal(other.hasUnsavedWork(), false);
    world.who = ATHLETE_A;
    await other.verify();
    await settled();
    const back = other.view() as ReadyDraft;
    assert.equal(back.values.bio, PRIVATE, "the other editor DROPPED A's pending edit, not just hid it");
    assert.ok(!shows(back, "typed inside the callback"), "and refused input taken inside the callback");
    first.stop();
    other.stop();
  });

  test("a late verified answer counts even when the stored session has a token but no account", async () => {
    let releaseUser: (value: { data: { user: { id: string } | null }; error: null }) => void = () => {};
    const client: SupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token-without-user" } }, error: null }),
        getUser: () => new Promise((resolve) => (releaseUser = resolve)),
      },
      rpc: () => { throw new Error("not used"); },
      from: () => { throw new Error("not used"); },
    };
    const seen: string[] = [];
    const observer = createIdentityObserver(supabaseDraftBackend(client, 15), () => undefined, (who) => seen.push(who));
    observer.reported(ATHLETE_A);
    await assert.rejects(() => observer.backend.signIn());
    assert.equal(observer.who(), null, "no account established: hidden as nobody");
    releaseUser({ data: { user: { id: ATHLETE_B } }, error: null });
    await tick();
    assert.ok(seen.includes(ATHLETE_B), "the late verified B still counts");
  });

  test("a leave guard started before a verified switch answers for the account verified when it returns", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    const held = gate();
    t.world.holdWrites = held.wait;
    const leaving = t.editor.flush();
    await tick();
    t.world.signInAs(ATHLETE_B);
    held.open();
    assert.equal(await leaving, true, "B, now verified, has nothing to lose");
    t.editor.stop();
  });

  test("...and answers false when the account verified when it returns has unsaved work of its own", async () => {
    const t = await open();
    t.ready().edit({ bio: "A pending" });
    const held = gate();
    t.world.holdWrites = held.wait;
    const leaving = t.editor.flush();
    await tick();
    t.world.signInAs(ATHLETE_B);
    await settled();
    t.ready().edit({ bio: "B pending" });
    held.open();
    assert.equal(await leaving, false, "B has unsaved work now");
    t.editor.stop();
  });
});

describe("B1 review findings, round 3", () => {
  test("a transition set off by a listener is delivered after the one in progress: both editors end on the newest word", async () => {
    const world = draftWorld();
    let bounce = false;
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (bounce && view.status === "signed-out") {
        bounce = false;
        world.signInAs(null);
        world.signInAs(ATHLETE_A);
      }
    });
    const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    (second.view() as ReadyDraft).edit({ bio: "second pending" });
    bounce = true;
    world.who = null;
    await first.verify(); // finds nobody; the first editor's screen update signs out and back in as A
    // Right away, before any load or later check can repair anything: both editors are on the newest word.
    assert.equal(first.view().status === "signed-out", false, "the first editor is past the sign-out");
    assert.notEqual(second.view().status, "signed-out", "the second editor was not left on the older sign-out");
    await settled();
    await first.verify();
    await settled();
    assert.equal(first.view().status, "ready");
    assert.equal(second.view().status, "ready", "the second editor is not left on the older sign-out");
    const ready = second.view() as ReadyDraft;
    assert.equal(ready.values.bio, "second pending", "nobody else was verified: its work is kept");
    assert.equal(await ready.flush(), true);
    assert.equal(world.rows.get(ATHLETE_A)?.bio, "second pending", "and its saving was resumed");
    first.stop();
    second.stop();
  });

  test("two old answers naming B, then answers that keep naming B: the settling checks stop", async () => {
    let calls = 0;
    const holds = [gate(), gate()];
    const inner: DraftBackend = {
      async signIn() {
        const n = calls++;
        // A hard stop, so a storm fails this test instead of running for ever.
        if (n >= 20) return new Promise<never>(() => undefined);
        if (n < 2) await holds[n].wait;
        // Settling checks take a moment, so two of them are out at once (the reviewer's sequence).
        if (n > 2) await new Promise((resolve) => setTimeout(resolve, 1));
        const who = n === 2 ? ATHLETE_A : ATHLETE_B;
        return { userId: who, rpc: async () => ({ data: null, error: null }), draftRow: async () => ({ data: null, error: null }) };
      },
    };
    const id = createIdentityObserver(inner, () => undefined);
    id.reported(ATHLETE_A);
    const c1 = id.backend.signIn();
    const c2 = id.backend.signIn();
    await id.backend.signIn(); // confirms A after both were issued
    holds[0].open();
    await tick();
    holds[1].open();
    await Promise.all([c1, c2]);
    for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
    assert.ok(calls <= 6, `${calls} checks in all`);
    assert.equal(id.who(), ATHLETE_B, "B really is there: the newest answers say so");
  });

  test("every default editor of the tab shares one backend, and so one identity observer", () => {
    let made = 0;
    const make = () => (made += 1, { signIn: async () => null }) as DraftBackend;
    const a = tabDraftBackend(make);
    const b = tabDraftBackend(make);
    assert.equal(a, b);
    assert.equal(made, 1);
  });
});

describe("B1 review findings, round 4", () => {
  /** A backend whose answers, and when they come, the test decides one by one. */
  function scripted() {
    const queue: { answer: () => string | null; hold: Promise<void>; error?: () => Error }[] = [];
    let calls = 0;
    const inner: DraftBackend = {
      async signIn() {
        calls += 1;
        if (calls > 30) return new Promise<never>(() => undefined); // a storm fails the test, it does not hang it
        const next = queue.shift() ?? { answer: () => ATHLETE_A, hold: Promise.resolve() };
        await next.hold;
        if (next.error) throw next.error();
        const who = next.answer();
        return who === null ? null : { userId: who, rpc: async () => ({ data: null, error: null }), draftRow: async () => ({ data: null, error: null }) };
      },
    };
    const push = (answer: () => string | null, hold: Promise<void> = Promise.resolve(), error?: () => Error) => queue.push({ answer, hold, error });
    return { inner, push, calls: () => calls };
  }
  const turns = async (n = 10) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };

  test("an older settling answer cannot strand recovery: the last word is checked once more and A is restored", async () => {
    const b = scripted();
    let browser: string = ATHLETE_B;
    const g1 = gate(), g2 = gate(), gs1 = gate();
    b.push(() => ATHLETE_B, g1.wait); // c1: old B
    b.push(() => ATHLETE_B, g2.wait); // c2: old B
    b.push(() => ATHLETE_A); // c3 confirms A after both were issued
    b.push(() => browser, gs1.wait); // the first settling check: looks when released
    const id = createIdentityObserver(b.inner, () => undefined);
    id.reported(ATHLETE_A);
    const c1 = id.backend.signIn();
    const c2 = id.backend.signIn();
    await id.backend.signIn();
    g1.open();
    await c1; // old news: hides, asks for a settling check (S1, held)
    browser = ATHLETE_A; // back to A in the browser
    g2.open();
    await c2; // another old B while S1 is out: one more is asked for after S1
    browser = ATHLETE_B; // S1 happens to look while B is in
    gs1.open();
    await turns();
    browser = ATHLETE_A;
    // The follow-up looks now (default answer A): the record ends on the last word.
    await turns();
    assert.equal(id.who(), ATHLETE_A);
    assert.ok(b.calls() <= 8, `${b.calls()} checks`);
  });

  test("late settling answers after a time-out start nothing new", async () => {
    const b = scripted();
    let settles = 0;
    const lateB = () => new Promise<string>((resolve) => setTimeout(() => resolve(ATHLETE_B), 2));
    // Every settling check times out with the stored session naming A, and its Auth answer (B) comes late.
    const timeOut = () => (settles += 1, uncheckedSignIn(ATHLETE_A, lateB()));
    b.push(() => ATHLETE_B, gate().wait); // c1 never answers
    const g = gate();
    b.push(() => ATHLETE_B, g.wait); // c2: old B
    b.push(() => ATHLETE_A); // c3 confirms A
    for (let i = 0; i < 10; i += 1) b.push(() => null, Promise.resolve(), timeOut);
    const id = createIdentityObserver(b.inner, () => undefined);
    id.reported(ATHLETE_A);
    void id.backend.signIn().catch(() => undefined);
    const c2 = id.backend.signIn();
    await id.backend.signIn();
    g.open();
    await c2.catch(() => undefined);
    await turns(40);
    assert.ok(settles <= 2, `${settles} settling checks`);
  });

  test("a report of B made inside a listener, with the editor stopped before the queue drains, still drops A's tab records", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    let bounce = false;
    let editorRef: ReturnType<typeof createDraftEditor> | null = null;
    editorRef = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (bounce && view.status === "signed-out") {
        bounce = false;
        world.signInAs(ATHLETE_B);
        editorRef?.stop();
      }
    });
    await settled();
    // A record of A's typed input in the tab (as an earlier create whose outcome is unknown leaves one).
    world.creations.set(ATHLETE_A, { entered: { bio: "typed by A" }, running: null, outcome: null, unconfirmed: true, attempts: 1 });
    bounce = true;
    world.who = null;
    await editorRef.verify().catch(() => undefined);
    // Not through `verify` (the editor is stopped by now): the check came first, then B in reply.
    await turns();
    assert.equal(world.creations.get(ATHLETE_A), undefined, "the tab drops A's record when B is verified, editor or no editor");
  });

  test("the React hook's default backend is the tab's one (so every default editor shares one observer)", () => {
    const hook = readFileSync("src/lib/use-draft-editor.ts", "utf8");
    assert.match(hook, /backend: tabDraftBackend\(\)/);
    assert.doesNotMatch(hook, /supabaseDraftBackend\(\)/);
  });
});

describe("B1 review findings, round 5", () => {
  const turns = async (n = 10) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };

  test("a late settling answer that arrives while the next settling check is out never strands recovery", async () => {
    let calls = 0;
    let lateRelease: (who: string) => void = () => {};
    const s2 = gate();
    const g1 = gate(), g2 = gate();
    const inner: DraftBackend = {
      async signIn() {
        const n = calls++;
        if (n > 30) return new Promise<never>(() => undefined);
        const ok = (who: string) => ({ userId: who, rpc: async () => ({ data: null, error: null }), draftRow: async () => ({ data: null, error: null }) });
        if (n === 0) { await g1.wait; return ok(ATHLETE_B); } // c1: old B
        if (n === 1) { await g2.wait; return ok(ATHLETE_B); } // c2: old B
        if (n === 2) return ok(ATHLETE_A); // c3 confirms A
        if (n === 3) throw uncheckedSignIn(ATHLETE_A, new Promise<string>((resolve) => (lateRelease = resolve))); // S1 times out
        if (n === 4) { await s2.wait; return ok(ATHLETE_A); } // S2, held
        return ok(ATHLETE_A); // anything after: A
      },
    };
    const id = createIdentityObserver(inner, () => undefined);
    id.reported(ATHLETE_A);
    const c1 = id.backend.signIn();
    const c2 = id.backend.signIn();
    await id.backend.signIn();
    g1.open();
    await c1; // old news: S1
    g2.open();
    await c2; // another while S1 is out: one follow-up (S2) after it
    await turns(); // S1 has timed out; S2 is out
    lateRelease(ATHLETE_B); // S1's late B, while S2 is out: it outruns S2
    await turns();
    s2.open(); // S2's A is too old to restore now
    await turns(20);
    assert.equal(id.who(), ATHLETE_A, "one more settling check followed and restored A");
    assert.ok(calls <= 8, `${calls} checks`);
  });

  test("two editors, a flapping session and failing reads: the checks stop by themselves", async () => {
    const world = draftWorld();
    let flip = 0;
    let calls = 0;
    world.backend.signIn = async () => {
      calls += 1;
      if (calls > 200) return new Promise<never>(() => undefined);
      flip += 1;
      if (flip % 2 === 1) return null;
      return {
        userId: ATHLETE_A,
        rpc: async () => ({ data: null, error: { code: "XX000" }, status: 500 }),
        draftRow: async () => ({ data: null, error: { code: "XX000" }, status: 500 }),
      };
    };
    const a = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    const b = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await turns(60);
    const settledAt = calls;
    await turns(60);
    assert.ok(calls < 200, `${calls} checks`);
    assert.equal(calls, settledAt, "nothing more happens with no report, no tab shown and no action");
    a.stop();
    b.stop();
  });
});


describe("B1 review findings, round 7", () => {
  test("a return the athlete or the tab caused (verify) renews the read-backs even though the restore happens inside the check", async () => {
    const world = draftWorld();
    // The save's answer is lost after it was stored.
    const real = world.backend.signIn;
    let lose = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        async rpc(name, args, signal) {
          const answer = await who.rpc(name, args, signal);
          if (lose && name === "save_profile_draft") {
            lose = false;
            throw new Error("the answer was lost");
          }
          return answer;
        },
      };
    };
    const editor = createDraftEditor(
      { backend: world.backend, auth: world.auth, autosave: { recheckMs: [5], pauseMs: 1, maxWaitMs: 5 }, creations: world.creations },
      () => {}
    );
    await settled();
    (editor.view() as ReadyDraft).edit({ bio: "maybe stored" });
    await new Promise((resolve) => setTimeout(resolve, 3));
    world.who = null; // the one read-back will find nobody
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(editor.view().status, "signed-out");
    world.who = ATHLETE_A;
    await editor.verify(); // the tab is shown again: an outside event
    await new Promise((resolve) => setTimeout(resolve, 30));
    const ready = editor.view() as ReadyDraft;
    assert.equal(ready.status, "ready");
    assert.equal(ready.save.phase, "saved", "a new read-back ran and confirmed the save");
    assert.equal(world.writes.length, 1, "never sent again");
    editor.stop();
  });
});

/**
 * B2: the founders' sign-out and account-switch policy, at the draft layer (no UI here: the app shows the
 * choices; these tests drive the API an app would call).
 */
describe("B2: founder policy for sign-out and account switches", () => {
  const PENDING = "A pending";
  const everything = (t: Awaited<ReturnType<typeof open>>) => [...t.views, t.editor.view()].map((v) => JSON.stringify(v)).join("\n");

  test("a clean draft: prepareSignOut says clean, confirm clears it, and A signing in again reads only what is stored", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    assert.equal(await prepare(t.editor), "clean", "the waiting edit was sent and confirmed");
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, PENDING);
    assert.equal(confirm(t.editor), true);
    assert.equal(t.editor.view().status, "signed-out", "nothing private is shown from the moment it is confirmed");
    t.world.signInAs(null);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PENDING);
    t.editor.stop();
  });

  test("unsaved work offline: 'unsaved'; Retry when back online saves; Cancel keeps everything", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.offline = true;
    assert.equal(await prepare(t.editor), "unsaved");
    // Cancel sign-out: nothing happens; the edit is still there and still shown to A.
    assert.equal(t.ready().values.bio, PENDING);
    t.world.offline = false;
    await t.ready().retry();
    assert.equal(await prepare(t.editor), "clean", "Save/Retry");
    t.editor.stop();
  });

  test("Discard and sign out: the unsaved edit is gone from every view and from memory, never sent, never called saved", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.offline = true;
    assert.equal(await prepare(t.editor), "unsaved");
    confirm(t.editor, { discard: true });
    t.views.length = 0;
    t.world.offline = false;
    t.world.signInAs(null);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    assert.equal(t.editor.hasUnsavedWork(), false);
    assert.ok(!everything(t).includes(PENDING));
    assert.equal(t.world.writes.length, 0, "a discarded edit is never sent");
    t.editor.stop();
  });

  test("an unknown save outcome is 'unconfirmed', never 'clean'", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    let lose = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        const answer = await who.rpc(name, args, signal);
        if (lose && name === "save_profile_draft") { lose = false; throw new Error("the answer was lost"); }
        return answer;
      } };
    };
    const t = await open(world);
    t.ready().edit({ bio: PENDING });
    const answer: SignOutCheck = await prepare(t.editor);
    assert.equal(answer, "unconfirmed");
    assert.notEqual(t.ready().save.phase, "saved");
    t.editor.stop();
  });

  test("typed create input and an unknown create are never 'clean'", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    (t.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "typed by A" });
    assert.equal(await prepare(t.editor), "unsaved");
    world.createFault = "delay";
    await (t.editor.view() as NoDraft).create();
    await settled();
    assert.equal(await prepare(t.editor), "unconfirmed");
    confirm(t.editor, { discard: true });
    assert.equal(world.creations.get(ATHLETE_A), undefined, "the tab's create record and its input are cleared too");
    t.editor.stop();
  });

  test("a save already in the transport when sign-out is confirmed: withdrawn if not sent; its late answer never reaches a screen", async () => {
    const t = await open();
    await prepare(t.editor); // the sign-out check, answered before the save below
    t.ready().edit({ bio: PENDING });
    const held = gate();
    t.world.holdWrites = held.wait;
    const flushing = t.ready().flush();
    await tick();
    confirm(t.editor, { discard: true });
    t.views.length = 0;
    held.open();
    await flushing;
    await settled();
    assert.ok(!everything(t).includes(PENDING), "nothing private reached the screen after the confirmation");
    assert.equal(t.editor.view().status, "signed-out");
    t.editor.stop();
  });

  test("a late load answer after the confirmation never shows A's draft", async () => {
    const t = await open();
    await prepare(t.editor);
    const held = gate();
    t.world.holdReads = held.wait;
    t.editor.reload();
    await tick();
    confirm(t.editor, { discard: true });
    t.views.length = 0;
    t.world.holdReads = null;
    held.open();
    await settled();
    await settled();
    assert.ok(!everything(t).includes(PRIVATE));
    t.editor.stop();
  });

  test("confirming clears every editor of the tab, not just the one asked", async () => {
    const world = draftWorld();
    const a = await open(world);
    const b = await open(world);
    await prepare(a.editor);
    b.ready().edit({ bio: PENDING });
    confirm(a.editor, { discard: true });
    assert.equal(b.editor.view().status, "signed-out");
    assert.equal(b.editor.hasUnsavedWork(), false);
    world.signInAs(null);
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(b.ready().values.bio, PRIVATE, "B's editor kept nothing either");
    a.editor.stop();
    b.editor.stop();
  });

  test("with nobody verified, prepareSignOut says nothing about anyone's work", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.who = null;
    await t.editor.verify();
    assert.equal(await prepare(t.editor), "not-verified");
    const clean = await open();
    clean.world.who = null;
    await clean.editor.verify();
    assert.equal(await prepare(clean.editor), "not-verified", "the same answer with or without kept work");
    t.editor.stop();
    clean.editor.stop();
  });

  test("an unexpected session end keeps A's work for A only; an intentional switch to B (confirmed) or an external one drops it", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(null); // expired, not a confirmed sign-out
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PENDING, "kept in memory for its verified owner");
    // Intentional switch: the app asks, the athlete confirms, then signs in as B.
    t.world.offline = true;
    assert.equal(await prepare(t.editor), "unsaved");
    t.world.offline = false;
    confirm(t.editor, { discard: true });
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B");
    assert.ok(!everything(t).split("\n").slice(-3).some((x) => x.includes(PENDING)));
    // External replacement (no app flow): privacy first, A's work dropped (B1).
    t.world.signInAs(ATHLETE_A);
    await settled();
    t.ready().edit({ bio: "A again, unsaved" });
    t.world.signInAs(ATHLETE_B);
    await settled();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    t.editor.stop();
  });

  test("after a confirmation, a sign-out that did not go through (A reported again) reads A's stored draft afresh", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.offline = true;
    await prepare(t.editor);
    t.world.offline = false;
    confirm(t.editor, { discard: true });
    t.world.signInAs(ATHLETE_A); // the library re-reports A: the sign-out failed
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE, "the discarded edit is not restored");
    t.editor.stop();
  });
});

describe("B2 full review findings", () => {
  test("1. prepareSignOut answers for every editor of the tab: another editor's unsent work is never 'clean'", async () => {
    const world = draftWorld();
    const first = await open(world);
    const second = await open(world);
    second.ready().edit({ bio: "only in the second editor" });
    world.offline = true;
    assert.equal(await prepare(first.editor), "unsaved");
    world.offline = false;
    assert.equal(await prepare(first.editor), "clean", "Save/Retry after coming back online sends it, from any editor");
    assert.equal(world.rows.get(ATHLETE_A)?.bio, "only in the second editor");
    first.editor.stop();
    second.editor.stop();
  });

  test("2. a confirmed sign-out gates every editor before any screen is told", async () => {
    const world = draftWorld();
    let other: ReturnType<typeof createDraftEditor> | null = null;
    let retained: ReadyDraft | null = null;
    const inside: { status: string; unsaved: boolean }[] = [];
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (other && view.status === "signed-out") {
        inside.push({ status: other.view().status, unsaved: other.hasUnsavedWork() });
        retained?.edit({ bio: "typed during the sign-out" });
      }
    });
    other = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    await prepare(first);
    retained = other.view() as ReadyDraft;
    retained.edit({ bio: "pending in the other editor" });
    confirm(first, { discard: true });
    assert.ok(inside.length > 0);
    for (const seen of inside) assert.deepEqual(seen, { status: "signed-out", unsaved: false });
    world.signInAs(null);
    world.signInAs(ATHLETE_A);
    await settled();
    const back = other.view() as ReadyDraft;
    assert.equal(back.values.bio, PRIVATE);
    assert.equal(world.writes.length, 0, "nothing typed during the sign-out was taken or sent");
    first.stop();
    other.stop();
  });

  test("3. a save waiting in the transport when its editor stops or reloads is withdrawn and never written", async () => {
    for (const how of ["stop", "reload"] as const) {
      const world = draftWorld();
      const real = world.backend.signIn;
      const held = gate();
      const signals: AbortSignal[] = [];
      world.backend.signIn = async () => {
        const who = await real();
        return who && { ...who, async rpc(name, args, signal) {
          if (name !== "save_profile_draft") return who.rpc(name, args, signal);
          if (signal) signals.push(signal);
          await held.wait; // the library is still waiting for its token: the request has not left
          if (signal?.aborted) throw new Error("aborted before it left");
          return who.rpc(name, args, signal);
        } };
      };
      const t = await open(world);
      t.ready().edit({ bio: "waiting to leave" });
      const flushing = t.ready().flush();
      await tick();
      assert.equal(signals.length, 1, how);
      if (how === "stop") t.editor.stop();
      else t.editor.reload();
      assert.equal(signals[0].aborted, true, how + ": withdrawn at once");
      held.open();
      await flushing.catch(() => undefined);
      await settled();
      assert.equal(world.writes.length, 0, how + ": never written");
      t.editor.stop();
    }
  });
});

describe("B2 full review findings, round 2", () => {
  test("1. the tab's sign-out answer is taken after every flush: an edit made while another editor's save is out is not missed", async () => {
    const world = draftWorld();
    const first = await open(world);
    const second = await open(world);
    second.ready().edit({ bio: "second editor's edit" });
    const held = gate();
    world.holdWrites = held.wait;
    const asking = prepare(first.editor);
    await tick();
    world.offline = true; // the first editor's late edit cannot be sent
    first.ready().edit({ bio: "typed while the check was waiting" });
    held.open();
    assert.equal(await asking, "unsaved", "never 'clean' while an editor holds unsent work");
    world.offline = false;
    first.editor.stop();
    second.editor.stop();
  });

  test("2. create input kept on the tab's record (its editor stopped before it left) is 'unsaved', never 'clean'", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const first = await open(world);
    const second = await open(world);
    (first.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "typed by A" });
    const c = checks(world);
    const held = c.holdBefore(); // the create's own sign-in check, before anything leaves
    const creating = (first.editor.view() as NoDraft).create();
    await tick();
    first.editor.stop(); // withdrawn before it left: the input stays on the tab's record
    held.open();
    await creating;
    await settled();
    assert.equal(world.creates.length, 0);
    assert.equal(await prepare(second.editor), "unsaved");
    second.editor.stop();
  });

  test("3. a newer report made in reply is never overwritten by the older one reaching the remaining editors", async () => {
    const world = draftWorld();
    let bounce = false;
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (bounce && view.status === "signed-out") {
        bounce = false;
        world.signInAs(ATHLETE_A); // in reply: A is back
      }
    });
    const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    (second.view() as ReadyDraft).edit({ bio: "kept for A" });
    bounce = true;
    world.signInAs(null);
    await settled();
    await settled();
    assert.equal(first.view().status, "ready");
    assert.equal(second.view().status, "ready", "the second editor is on the newest report, A, not the older sign-out");
    assert.equal((second.view() as ReadyDraft).values.bio, "kept for A", "a sign-out keeps A's work for A");
    first.stop();
    second.stop();
  });

  test("4. a read-back waiting on its sign-in check when sign-out is confirmed makes no read afterwards", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    let lose = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        const answer = await who.rpc(name, args, signal);
        if (lose && name === "save_profile_draft") { lose = false; throw new Error("the answer was lost"); }
        return answer;
      } };
    };
    const t = await open(world);
    await prepare(t.editor);
    t.ready().edit({ bio: "maybe stored" });
    await t.ready().flush();
    assert.notEqual(t.ready().save.phase, "saved");
    const c = checks(world);
    const held = c.holdBefore();
    const reading = t.ready().retry(); // the read-back: its sign-in check is held
    await tick();
    confirm(t.editor, { discard: true });
    const readsBefore = world.reads;
    held.open();
    await reading;
    await settled();
    assert.equal(world.reads, readsBefore, "no private draft read after the confirmation");
    t.editor.stop();
  });
});

describe("B2 full review findings, round 3", () => {
  test("1. a B answer older than a 'nobody' answer already in never drops A's work", async () => {
    const world = draftWorld();
    const c = checks(world);
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const old = c.holdAfter();
    world.who = ATHLETE_B;
    const stale = t.editor.verify(); // looks now (B), answers late
    await tick();
    world.who = null;
    await t.editor.verify(); // newer: nobody, hides and keeps A's work
    old.open();
    await stale;
    await settled();
    world.who = ATHLETE_A;
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, "A pending", "the older B answer was not proof enough to drop anything");
    t.editor.stop();
  });

  test("2. a report made in reply during a confirmed sign-out finds nothing private left in any editor", async () => {
    const world = draftWorld();
    let other: ReturnType<typeof createDraftEditor> | null = null;
    const otherViews: DraftView[] = [];
    let bounce = true;
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      if (other && bounce && view.status === "signed-out") {
        bounce = false;
        world.signInAs(ATHLETE_A); // the sign-out did not go out: A reported again, in reply
      }
    });
    other = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => otherViews.push(view));
    await settled();
    await prepare(first);
    (other.view() as ReadyDraft).edit({ bio: "pending in the other editor" });
    otherViews.length = 0;
    confirm(first, { discard: true });
    await settled();
    await settled();
    assert.ok(otherViews.every((v) => !shows(v, "pending in the other editor")), "never shown again");
    assert.equal((other.view() as ReadyDraft).values.bio, PRIVATE, "the stored draft, read afresh");
    first.stop();
    other.stop();
  });

  test("3. a save already under way (fields captured, sign-in check out) is never counted as clean", async () => {
    const world = draftWorld();
    const first = await open(world);
    const second = await open(world);
    second.ready().edit({ bio: "second's edit" });
    const writes = gate();
    world.holdWrites = writes.wait; // the second editor's save waits in the transport
    const asking = prepare(first.editor);
    await tick();
    const c = checks(world);
    const check = c.holdBefore(); // the first editor's next save: its sign-in check waits
    first.ready().edit({ bio: "captured" });
    const saving = first.ready().flush();
    await tick();
    first.ready().edit({ bio: PRIVATE }); // back to the stored value: nothing looks unsaved
    writes.open();
    assert.equal(await asking, "unconfirmed", "the captured save may still leave");
    check.open();
    await saving;
    first.editor.stop();
    second.editor.stop();
  });

  test("4. no editor sends another create before a read has looked after an unknown outcome", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const first = await open(world);
    const second = await open(world);
    (first.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "first" });
    (second.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "second" });
    const reads = gate();
    world.holdReads = reads.wait; // the read-back that follows the unknown outcome is held
    world.createFault = "delay"; // the first create is lost before it ran: its outcome is unknown
    const creating = (first.editor.view() as NoDraft).create();
    await settled(); // the first create has answered "unknown"; its read-back is waiting
    assert.equal(world.creations.get(ATHLETE_A)?.unconfirmed, true);
    const view = second.editor.view();
    assert.equal(view.status, "no-draft");
    // Not awaited: an unread unknown outcome makes it read first, and that read is held.
    const second2 = view.status === "no-draft" ? view.create() : Promise.resolve();
    await settled();
    assert.equal(world.creates.length, 0, "nothing was sent while the first outcome is unread");
    world.holdReads = null;
    reads.open();
    await Promise.all([creating, second2]);
    await settled();
    first.editor.stop();
    second.editor.stop();
  });

  test("5. a load's draft read waiting in the transport is withdrawn when the editor stops", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    const held = gate();
    const signals: AbortSignal[] = [];
    let armed = false;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async draftRow(columns, signal) {
        if (armed && signal) signals.push(signal);
        if (armed) await held.wait;
        if (signal?.aborted) throw new Error("aborted before it left");
        return who.draftRow(columns, signal);
      } };
    };
    const t = await open(world);
    armed = true;
    t.editor.reload();
    await settled();
    assert.equal(signals.length, 1, "the read was given the load's signal");
    const readsBefore = world.reads;
    t.editor.stop();
    assert.equal(signals[0].aborted, true, "withdrawn at once");
    held.open();
    await settled();
    assert.equal(world.reads, readsBefore, "never sent");
  });
});

describe("B2 full review findings, round 4", () => {
  test("1. a 'no draft' read that began before a create never allows another create", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const a = await open(world);
    // Editor B's load: its participation lookup (after reading "no draft") is held.
    const real = world.backend.signIn;
    const lookup = gate();
    let holdLookup = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name === "participation_status" && holdLookup) { holdLookup = false; await lookup.wait; }
        return who.rpc(name, args, signal);
      } };
    };
    const views: DraftView[] = [];
    const b = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (v) => views.push(v));
    await settled();
    // A creates; the outcome is unknown; A's read-back is held.
    (a.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "from A" });
    const reads = gate();
    world.holdReads = reads.wait;
    world.createFault = "delay";
    const creating = (a.editor.view() as NoDraft).create();
    await settled();
    assert.equal(world.creations.get(ATHLETE_A)?.unconfirmed, true);
    lookup.open(); // B's older read now finishes on "no draft"
    await settled();
    assert.notEqual(world.creations.get(ATHLETE_A)?.checkedSince, true, "B's read began before A's create: it counts for nothing");
    const form = b.view();
    const sending = form.status === "no-draft" ? (form.edit({ slug: "a-slug", bio: "from B" }), (b.view() as NoDraft).create()) : Promise.resolve();
    await settled();
    assert.equal(world.creates.length, 0, "no second create before a fresh read");
    world.holdReads = null;
    reads.open();
    await Promise.all([creating, sending]);
    a.editor.stop();
    b.stop();
  });

  test("2. a refused save's participation lookup is withdrawn when its editor has stopped", async () => {
    const world = draftWorld();
    const real = world.backend.signIn;
    const held = gate();
    let lookupsAfterStop = 0;
    let stopped = false;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name === "save_profile_draft") { await held.wait; return { data: null, error: { code: "42501" }, status: 403 }; }
        if (name === "participation_status") {
          if (signal?.aborted) throw new Error("withdrawn before it left");
          if (stopped) lookupsAfterStop += 1;
        }
        return who.rpc(name, args, signal);
      } };
    };
    const t = await open(world);
    t.ready().edit({ bio: "refused" });
    const saving = t.ready().flush();
    await tick();
    t.editor.stop();
    stopped = true;
    held.open();
    await saving.catch(() => undefined);
    await settled();
    assert.equal(lookupsAfterStop, 0, "no participation lookup left after the stop");
  });

  test("3. a stopped editor returns nothing of the account it had: no form, no participation", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    world.participation = "not_invited";
    const t = await open(world);
    const before = t.editor.view();
    assert.equal(before.status, "no-draft");
    t.editor.stop();
    world.signInAs(null);
    const after = t.editor.view();
    assert.equal(after.status, "loading");
    assert.ok(!shows(after, "not_invited"));
  });

  test("the tab-close warning counts a save under way even when the field was changed back", async () => {
    const world = draftWorld();
    const t = await open(world);
    const c = checks(world);
    const check = c.holdBefore();
    t.ready().edit({ bio: "captured" });
    const saving = t.ready().flush();
    await tick();
    t.ready().edit({ bio: PRIVATE });
    assert.equal(t.editor.hasUnsavedWork(), true);
    check.open();
    await saving;
    t.editor.stop();
  });
});

describe("B2 full review findings, round 5", () => {
  test("1. a plain confirmation re-checks: an edit made after 'clean' is never discarded by it", async () => {
    const t = await open();
    assert.equal(await prepare(t.editor), "clean");
    t.world.offline = true;
    t.ready().edit({ bio: "typed after the check" });
    assert.equal(confirm(t.editor), false, "nothing cleared");
    assert.equal(t.ready().values.bio, "typed after the check");
    // Round 10: the athlete was told "clean"; discarding needs a check that tells them what is at stake.
    assert.equal(confirm(t.editor, { discard: true }), false, "not on the refused answer");
    assert.equal(await prepare(t.editor), "unsaved");
    assert.equal(confirm(t.editor, { discard: true }), true, "Discard and sign out still clears");
    assert.equal(t.editor.view().status, "signed-out");
    t.world.offline = false;
    t.editor.stop();
  });

  test("2. an editor with a different backend is refused in a tab's scope, while others are live and after they stopped", async () => {
    const world = draftWorld();
    const first = await open(world);
    const other = { signIn: world.backend.signIn } as typeof world.backend;
    assert.throws(() => createDraftEditor({ backend: other, auth: world.auth, autosave: still, creations: world.creations }, () => {}), /same backend/);
    first.editor.stop();
    // Still refused (B2 review 6): a check the stopped editor started may yet answer, and must reach the next editor.
    assert.throws(() => createDraftEditor({ backend: other, auth: world.auth, autosave: still, creations: world.creations }, () => {}), /same backend/);
  });

  test("3. a sign-out confirmed while a report is being handled starts no load for that report", async () => {
    const world = draftWorld();
    let ed: ReturnType<typeof createDraftEditor> | null = null;
    let armed = false;
    let confirmed: boolean | null = null;
    ed = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {
      if (armed) {
        armed = false;
        if (ed) confirmed = confirm(ed, { discard: true });
      }
    });
    await settled();
    await prepare(ed);
    world.reads = 0;
    armed = true;
    // Round 11: a report that changes the account changes the identity generation, so a sign-out answered before it
    // confirms nothing. A repeated report of the same account changes nothing: the confirmation goes through mid-report.
    world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(confirmed, true);
    assert.equal(world.reads, 0, "no draft read after the confirmation");
    assert.equal(ed.view().status, "signed-out");
    ed.stop();
  });

  test("3b. a sign-out answered before a switch to B is not confirmed while B's report is being handled", async () => {
    const world = draftWorld();
    let ed: ReturnType<typeof createDraftEditor> | null = null;
    let armed = false;
    let confirmed: boolean | null = null;
    ed = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {
      if (armed) {
        armed = false;
        if (ed) confirmed = confirm(ed, { discard: true });
      }
    });
    await settled();
    await prepare(ed);
    armed = true;
    world.signInAs(ATHLETE_B);
    await settled();
    await settled();
    assert.equal(confirmed, false, "A's answer does not confirm anything for B");
    assert.equal((ed.view() as ReadyDraft).fields.bio, "bio of B");
    ed.stop();
  });

  test("4. a refused create's follow-up lookup is withdrawn when its editor has stopped", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const real = world.backend.signIn;
    const held = gate();
    let lookupsAfterStop = 0;
    let stopped = false;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name === "create_profile_draft") { await held.wait; return { data: null, error: { code: "42501" }, status: 403 }; }
        if (name === "participation_status" && stopped) {
          if (signal?.aborted) throw new Error("withdrawn before it left");
          lookupsAfterStop += 1;
        }
        return who.rpc(name, args, signal);
      } };
    };
    const t = await open(world);
    (t.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "x" });
    const creating = (t.editor.view() as NoDraft).create();
    await tick();
    t.editor.stop();
    stopped = true;
    held.open();
    await creating;
    await settled();
    assert.equal(lookupsAfterStop, 0);
  });

  test("the owner's tab-close warning and leave guard count create input kept on the tab's record, before an editor claims it", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    world.creations.set(ATHLETE_A, { entered: { bio: "kept for a remount" }, running: null, outcome: null, unconfirmed: false, attempts: 1 });
    const c = checks(world);
    const held = c.holdBefore(); // the replacement editor's first check: it has not claimed the record yet
    const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(editor.hasUnsavedWork(), true, "the verified owner is warned in the claim window");
    assert.equal(await editor.flush(), false, "and the leave guard holds");
    held.open();
    await settled();
    editor.stop();
  });
});

describe("B2 full review findings, round 6", () => {
  test("1. a sign-out confirmed while a report is still being delivered never reopens the editors it had not reached", async () => {
    const world = draftWorld();
    let first: ReturnType<typeof createDraftEditor> | null = null;
    let armed = false;
    first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {
      if (armed) {
        armed = false;
        if (first) confirm(first, { discard: true });
      }
    });
    const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(second.view().status, "ready");
    await prepare(first);
    const readsBefore = world.reads;
    armed = true;
    // A repeated report of A (round 11: a changed one would make the earlier answer confirm nothing).
    world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(first.view().status, "signed-out");
    assert.equal(second.view().status, "signed-out", "the second editor is not reopened by the rest of the report");
    assert.equal(world.reads, readsBefore, "and nobody reads B's draft");
    first.stop();
    second.stop();
  });

  test("2. prepareSignOut never answers 'clean' for an edit made after the tab's answer but before its own", async () => {
    const t = await open();
    // The tab's final look reads its create record; an edit queued from there lands after the tab decided and
    // before this editor resumes (the window B2 review 6 reproduced).
    const get = t.world.creations.get.bind(t.world.creations);
    let armed = true;
    t.world.creations.get = (owner) => {
      if (armed) {
        armed = false;
        queueMicrotask(() => t.ready().edit({ bio: "typed in the window" }));
      }
      return get(owner);
    };
    const answer = await prepare(t.editor);
    assert.equal(armed, false, "the window was reached");
    assert.equal(t.editor.hasUnsavedWork(), true);
    assert.equal(answer, "unsaved");
    confirm(t.editor, { discard: true });
    t.editor.stop();
  });

  test("3. a check started by a stopped editor still reaches the editor that replaced it", async () => {
    const world = draftWorld();
    const old = await open(world);
    const c = checks(world);
    const held = c.holdBefore();
    void old.editor.verify();
    await tick();
    old.editor.stop();
    const replacement = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(replacement.view().status, "ready", "the replacement opened A's draft");
    world.who = ATHLETE_B; // silently, no report
    held.open();
    await settled();
    assert.notEqual(replacement.view().status, "ready", "B found by the old check: A's draft is no longer shown");
    replacement.stop();
  });

  test("a create's record taken by its read-back keeps none of the form input it carried", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    (t.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "private words" });
    const creating = (t.editor.view() as NoDraft).create();
    const record = world.creations.get(ATHLETE_A);
    assert.ok(record, "the create has a tab record");
    await creating;
    await settled();
    assert.equal(world.creations.has(ATHLETE_A), false, "the record was taken");
    assert.deepEqual(record.entered, {}, "and the input it held is gone");
    t.editor.stop();
  });
});

describe("B2 full review findings, round 7", () => {
  test("1. a check's late B answer never drops A's work when its own hint came after a newer 'nobody'", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const real = world.backend.signIn;
    const held = gate();
    let releaseLate: (who: string | null) => void = () => {};
    const late = new Promise<string | null>((resolve) => (releaseLate = resolve));
    let n = 0;
    world.backend.signIn = async () => {
      n += 1;
      // The older check: reads a stored session for B, then runs out of time; its Auth answer comes later.
      if (n === 1) {
        await held.wait;
        throw uncheckedSignIn(ATHLETE_B, late);
      }
      return real();
    };
    const older = t.editor.verify();
    await tick();
    world.who = null;
    await t.editor.verify(); // newer: nobody (hides, keeps A's work)
    held.open(); // the older one's hint (B) now comes in, after the newer answer
    await older;
    await settled();
    releaseLate(ATHLETE_B); // and its late verified answer
    await settled();
    world.who = ATHLETE_A;
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, "A pending", "the late answer of an older check was not proof enough");
    t.editor.stop();
  });

  test("2. an editor mounted after a confirmed sign-out, before any new report, reads nothing and shows nothing", async () => {
    const world = draftWorld();
    const t = await open(world);
    await prepare(t.editor);
    assert.equal(confirm(t.editor), true);
    const readsBefore = world.reads;
    const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    await settled();
    assert.notEqual(second.view().status, "ready", "the report from before the sign-out is not replayed");
    assert.equal(world.reads, readsBefore, "and no draft is read");
    // The next report decides, for both.
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(second.view().status, "ready");
    assert.equal(t.editor.view().status, "ready");
    second.stop();
    t.editor.stop();
  });

  test("3. a create still out at a discarding sign-out is never taken on by the next load as unsaved work", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const real = world.backend.signIn;
    const held = gate();
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name === "create_profile_draft") { await held.wait; throw new Error("the answer was lost"); }
        return who.rpc(name, args, signal);
      } };
    };
    const t = await open(world);
    await prepare(t.editor);
    (t.editor.view() as NoDraft).edit({ slug: "a-slug", bio: "discarded words" });
    const creating = (t.editor.view() as NoDraft).create();
    await tick();
    assert.equal(confirm(t.editor, { discard: true }), true);
    world.signInAs(ATHLETE_A); // the sign-out did not go through: A is reported again
    await settled();
    held.open();
    await creating;
    await settled();
    await settled();
    assert.equal(t.editor.view().status, "no-draft");
    assert.equal(await prepare(t.editor), "clean", "nothing discarded counts as A's unsaved work");
    assert.equal(t.editor.hasUnsavedWork(), false);
    t.editor.stop();
  });
});

describe("B2 full review findings, round 8", () => {
  test("2. a save still out when the editor reloads keeps the sign-out check 'unconfirmed' until it is answered", async () => {
    const world = draftWorld();
    const t = await open(world);
    const held = gate();
    world.holdWrites = held.wait;
    t.ready().edit({ bio: "on its way" });
    const saving = t.ready().flush();
    await tick();
    t.editor.reload(); // drops the session that was tracking the save; reads the old revision
    await settled();
    assert.equal(t.editor.view().status, "ready");
    assert.equal(await prepare(t.editor), "unconfirmed", "the save may still be stored");
    world.holdWrites = null;
    held.open();
    await saving;
    await settled();
    assert.equal(await prepare(t.editor), "clean", "answered: nothing is left unconfirmed");
    t.editor.stop();
  });

  test("2b. a save whose answer was lost stays 'unconfirmed' for the tab until a read made after it has looked", async () => {
    const world = draftWorld();
    const t = await open(world);
    const real = world.backend.signIn;
    let lose = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        const answer = await who.rpc(name, args, signal);
        if (name === "save_profile_draft" && lose) { lose = false; throw new Error("the answer was lost"); }
        return answer;
      } };
    };
    const held = gate();
    world.holdReads = held.wait; // the session's own read-back waits
    t.ready().edit({ bio: "stored, answer lost" });
    void t.ready().flush();
    await tick();
    await tick();
    t.editor.stop(); // nobody is left tracking it
    const next = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await tick();
    // Until a read rules it out, the save may still be stored: the warning holds (B2 review 9).
    assert.equal(next.hasUnsavedWork(), true);
    world.holdReads = null;
    held.open();
    await settled();
    assert.equal(next.view().status, "ready");
    assert.equal((next.view() as ReadyDraft).values.bio, "stored, answer lost");
    assert.equal(await prepare(next), "clean", "a read made after it has looked");
    next.stop();
  });

  test("3. a nested value changed in place by the screen is saved, never taken as already stored", async () => {
    const world = draftWorld();
    const t = await open(world);
    const view = t.ready();
    const links = view.fields.highlight_links as { label: string; url: string }[];
    links.push({ label: "Reel", url: "https://example.invalid/reel" });
    view.edit({ highlight_links: links });
    assert.equal(t.editor.hasUnsavedWork(), true, "the stored baseline was not changed through the screen's copy");
    assert.equal(await t.ready().flush(), true);
    assert.ok(world.writes.some((w) => "highlight_links" in w.changes), "a write was sent");
    assert.equal((world.rows.get(ATHLETE_A)!.highlight_links as unknown[]).length, 1);
    // And an edit already taken in is not changed by the screen afterwards.
    const later = [...(t.ready().fields.highlight_links as { label: string; url: string }[])];
    t.ready().edit({ highlight_links: later });
    later.push({ label: "Other", url: "https://example.invalid/other" });
    assert.equal((t.ready().values.highlight_links as unknown[]).length, 1);
    t.editor.stop();
  });

  test("a sign-in source that reports at once, into an editor that mounts another, is subscribed to once and let go", async () => {
    const world = draftWorld();
    let active = 0;
    let subscribed = 0;
    const source: DraftAuth = {
      subscribe(listener) {
        active += 1;
        subscribed += 1;
        listener(world.who); // synchronously, as some sources do
        return () => void (active -= 1);
      },
    };
    let second: ReturnType<typeof createDraftEditor> | null = null;
    const first = createDraftEditor({ backend: world.backend, auth: source, autosave: still, creations: world.creations }, () => {
      second ??= createDraftEditor({ backend: world.backend, auth: source, autosave: still, creations: world.creations }, () => {});
    });
    await settled();
    assert.ok(second);
    assert.equal(subscribed, 1, "one subscription for the tab");
    first.stop();
    (second as ReturnType<typeof createDraftEditor> | null)?.stop();
    assert.equal(active, 0, "and it is let go when the last editor stops");
  });

  test("3b. create input is copied in and out: the screen changing its list in place changes nothing kept", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const t = await open(world);
    const links = [{ label: "Reel", url: "https://example.invalid/reel" }];
    (t.editor.view() as NoDraft).edit({ highlight_links: links });
    links.push({ label: "Other", url: "https://example.invalid/other" });
    const shown = (t.editor.view() as NoDraft).entered.highlight_links as unknown[];
    assert.equal(shown.length, 1);
    shown.push({ label: "Third", url: "https://example.invalid/third" });
    assert.equal(((t.editor.view() as NoDraft).entered.highlight_links as unknown[]).length, 1);
    t.editor.stop();
  });
});

describe("B2 full review findings, round 9", () => {
  /** The first save loses its answer and is not stored yet; `arrive()` stores it later, as a slow request would. */
  function delayedSave(world: DraftWorld) {
    const real = world.backend.signIn;
    let late: (() => Promise<unknown>) | null = null;
    let first = true;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name === "save_profile_draft" && first) {
          first = false;
          late = () => who.rpc(name, args);
          throw new Error("no answer yet");
        }
        return who.rpc(name, args, signal);
      } };
    };
    return { arrive: async () => void (await late?.()) };
  }

  test("2. a read of the old revision never turns an unanswered save into 'clean'; only a later revision does", async () => {
    const world = draftWorld();
    const slow = delayedSave(world);
    const t = await open(world);
    t.ready().edit({ bio: "may still land" });
    await t.ready().flush();
    t.editor.reload(); // the replacement session reads the old revision
    await settled();
    const shown = t.ready();
    assert.equal(shown.values.bio, "bio of A", "the old revision is shown");
    assert.equal(shown.earlierSaveUnconfirmed, true, "never shown as saved");
    assert.equal(t.editor.hasUnsavedWork(), true, "the close warning and leave guard hold");
    assert.equal(await prepare(t.editor), "unconfirmed");
    await slow.arrive(); // it lands
    t.editor.reload();
    await settled();
    assert.equal(t.ready().values.bio, "may still land");
    assert.equal(t.ready().earlierSaveUnconfirmed, false);
    assert.equal(await prepare(t.editor), "clean", "a revision past it rules it out");
    t.editor.stop();
  });

  test("2c. a confirmed sign-out lets go of the tab's unknown saves", async () => {
    const world = draftWorld();
    delayedSave(world);
    const t = await open(world);
    await prepare(t.editor);
    t.ready().edit({ bio: "discarded" });
    await t.ready().flush();
    assert.equal(confirm(t.editor, { discard: true }), true);
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().earlierSaveUnconfirmed, false);
    assert.equal(await prepare(t.editor), "clean");
    t.editor.stop();
  });

  test("3. a screen that throws never stops another editor's screen from hiding the account before", async () => {
    const world = draftWorld();
    const quiet = console.error;
    console.error = () => {};
    try {
      let firstSeen = 0;
      const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {
        firstSeen += 1;
        if (firstSeen > 3) throw new Error("a broken screen");
      });
      const secondViews: DraftView[] = [];
      const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (v) => secondViews.push(v));
      await settled();
      firstSeen = 10; // from now on the first screen throws on every update
      assert.equal(second.view().status, "ready");
      world.signInAs(ATHLETE_B);
      await settled();
      const last = secondViews[secondViews.length - 1];
      assert.ok(!(last.status === "ready" && (last as ReadyDraft).fields.bio === "bio of A"), "the last thing shown is not A's draft");
      assert.ok(secondViews.some((v) => v.status !== "ready"), "the second screen was told to hide");
      first.stop();
      second.stop();
    } finally {
      console.error = quiet;
    }
  });

  test("4. the save snapshot handed to the screen is a copy: clearing its list does not skip the save", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ highlight_links: [{ label: "Reel", url: "https://example.invalid/reel" }] });
    const unsaved = t.ready().save.unsaved.highlight_links as unknown[];
    assert.equal(unsaved.length, 1);
    unsaved.length = 0;
    assert.equal(await t.ready().flush(), true);
    assert.equal((world.rows.get(ATHLETE_A)!.highlight_links as unknown[]).length, 1, "the highlight was saved");
    t.editor.stop();
  });
});

/**
 * Supabase's reports are the browser's stored session (INITIAL_SESSION, the SIGNED_IN auth-js emits from storage
 * whenever the tab is shown, another tab's relayed snapshot), never an Auth server answer. Anything able to set the
 * session cookie (a sibling subdomain, script on the page) can make one name any account. Here the report and the
 * Auth server disagree: `report` tells the listeners while the backend still answers for `world.who`.
 */
describe("B2 report trust: kept work is shown or dropped only on the Auth server's word", () => {
  const PENDING = "A pending, unsaved";
  const report = (world: DraftWorld, userId: string | null) => {
    for (const listener of world.listeners) listener(userId);
  };

  test("1. after a sign-out, a report of A the Auth server does not confirm shows none of A's kept work", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(null); // an unexpected end: A's work is kept for A
    report(t.world, ATHLETE_A); // the stored session names A; the Auth server says nobody
    assert.ok(!shows(t.editor.view(), PENDING), "nothing shown on the report alone");
    await settled();
    assert.notEqual(t.editor.view().status, "ready");
    assert.ok(!shows(t.editor.view(), PENDING));
    assert.equal(t.editor.hasUnsavedWork(), false, "nothing announced either");
    // A really signs in: the Auth server agrees, and the kept work comes back.
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PENDING);
    t.editor.stop();
  });

  test("2. after a sign-out, a genuine report of A shows the kept work only once a check has confirmed A", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(null);
    const held = checks(t.world).holdBefore();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.ok(!shows(t.editor.view(), PENDING), "the check is out: nothing shown yet");
    held.open();
    await settled();
    assert.equal(t.ready().values.bio, PENDING);
    t.editor.stop();
  });

  test("3. after a sign-out, an unconfirmed report of B drops nothing of A's; a confirmed B does", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(null);
    report(t.world, ATHLETE_B); // a stored session naming B that the Auth server does not confirm
    await settled();
    assert.notEqual(t.editor.view().status, "ready");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PENDING, "A's work survived an unverified report of B");

    t.world.signInAs(null);
    t.world.signInAs(ATHLETE_B); // B really signs in
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE, "a confirmed B dropped A's kept work (isolation)");
    t.editor.stop();
  });

  test("4. an unverified report of B, then one of A, cannot show A's kept work without a check", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(null);
    report(t.world, ATHLETE_B);
    await settled(); // its check answered: nobody
    report(t.world, ATHLETE_A); // still nobody at the Auth server
    assert.ok(!shows(t.editor.view(), PENDING), "nothing shown on the report alone");
    await settled();
    assert.ok(!shows(t.editor.view(), PENDING));
    assert.notEqual(t.editor.view().status, "ready");
    t.editor.stop();
  });

  test("5. a report of B while A is verified still hides and drops A's work at once (founder decision 3)", async () => {
    const t = await open();
    t.ready().edit({ bio: PENDING });
    t.world.signInAs(ATHLETE_B);
    assert.ok(!shows(t.editor.view(), PENDING), "hidden synchronously");
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    t.editor.stop();
  });
});

describe("B2 full review findings, round 10", () => {
  /** Sign-in checks answered by hand, in the order they were made. */
  function manual() {
    const calls: { answer(who: string | null): void }[] = [];
    const reads: { answer(data: unknown, status?: number): void }[] = [];
    const inner: DraftBackend = {
      signIn: () =>
        new Promise((resolve) =>
          calls.push({
            answer: (who) =>
              resolve(
                who === null
                  ? null
                  : {
                      userId: who,
                      rpc: async () => {
                        throw new Error("the answer was lost");
                      },
                      draftRow: () => new Promise((done) => reads.push({ answer: (data, status = 200) => done({ data, error: null, status }) })),
                    }
              ),
          })
        ),
    };
    return { inner, calls, reads };
  }
  const flushed = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  test("1. a check issued before a sign-out never restores on an unverified report of the same account", async () => {
    const m = manual();
    const id = createIdentityObserver(m.inner, () => undefined);
    id.reported(ATHLETE_A);
    const old = id.backend.signIn().catch(() => undefined); // issued while A is in force
    id.reported(null); // A's session ended
    id.reported(ATHLETE_A); // the stored session names A again; the Auth server has not said so
    assert.equal(m.calls.length, 2, "the report asked for one settling check");
    m.calls[0].answer(ATHLETE_A); // the old check, answering late
    await old;
    await flushed();
    assert.equal(id.who(), null, "too old to restore: issued before the report");
    m.calls[1].answer(null); // the settling check: the Auth server says nobody
    await flushed();
    assert.equal(id.who(), null);
  });

  test("1b. the same through the editor: A's kept work is never shown by a check from before the sign-out", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const c = checks(world);
    const old = c.holdAfter();
    const verifying = t.editor.verify(); // looks at once (A), answers when released
    await tick();
    world.signInAs(null);
    const settling = c.holdBefore();
    for (const listener of world.listeners) listener(ATHLETE_A); // unverified: the Auth server still says nobody
    old.open();
    await verifying;
    await tick();
    assert.ok(!shows(t.editor.view(), "A pending"), "not reopened by the old answer");
    settling.open();
    await settled();
    assert.ok(!shows(t.editor.view(), "A pending"));
    t.editor.stop();
  });

  test("2. a settling answer that overtakes a later confirmation does not strand recovery", async () => {
    const m = manual();
    const id = createIdentityObserver(m.inner, () => undefined);
    id.reported(ATHLETE_A);
    id.reported(null);
    id.reported(ATHLETE_A); // A signs back in: settling check S
    assert.equal(m.calls.length, 1);
    const v = id.verify(); // the tab is shown again: check V
    m.calls[0].answer(null); // S looked before the sign-in finished
    await flushed();
    m.calls[1].answer(ATHLETE_A); // V confirms A, but S's answer came in after V was issued
    await v;
    await flushed();
    assert.equal(m.calls.length, 3, "one fresh check follows");
    m.calls[2].answer(ATHLETE_A);
    await flushed();
    assert.equal(id.who(), ATHLETE_A, "recovered");
  });

  test("3. every editor of a tab must use the same sign-in source", () => {
    const world = draftWorld();
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    const other: DraftAuth = { subscribe: (listener) => (listener(ATHLETE_A), () => {}) };
    assert.throws(
      () => createDraftEditor({ backend: world.backend, auth: other, autosave: still, creations: world.creations }, () => {}),
      /same sign-in source/
    );
    first.stop();
  });

  test("4. a discard confirmation from A's dialog never clears what B has typed since", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    world.offline = true;
    assert.equal(await prepare(t.editor), "unsaved"); // A's dialog opens
    world.offline = false;
    world.signInAs(ATHLETE_B); // B takes over in another tab
    await settled();
    t.ready().edit({ bio: "typed by B" });
    assert.equal(confirm(t.editor, { discard: true }), false, "A's confirmation has expired");
    assert.equal(t.ready().values.bio, "typed by B", "nothing cleared");
    assert.equal(confirm(t.editor, { discard: true }), false, "and stays refused");
    assert.equal(await prepare(t.editor), "clean", "B's own check sends B's edit");
    assert.equal(world.rows.get(ATHLETE_B)?.bio, "typed by B");
    assert.equal(confirm(t.editor), true);
    t.editor.stop();
  });

  test("5. 'not-verified' is confirmed too, and that confirmation expires if an account is verified meanwhile", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    world.who = null;
    await t.editor.verify();
    assert.equal(await prepare(t.editor), "not-verified");
    world.who = ATHLETE_A;
    await t.editor.verify(); // A is verified again: the answer no longer holds
    assert.equal(confirm(t.editor, { discard: true }), false);
    assert.equal(t.ready().values.bio, "A pending");
    // Asked and confirmed while still not verified: the kept work is cleared, and does not come back with A.
    world.who = null;
    await t.editor.verify();
    assert.equal(await prepare(t.editor), "not-verified");
    assert.equal(confirm(t.editor), true);
    world.signInAs(null);
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, PRIVATE);
    t.editor.stop();
  });

  test("6. an empty read that began before an unknown save never rules it out; a malformed one rules out nothing", async () => {
    const m = manual();
    const id = createIdentityObserver(m.inner, () => undefined);
    id.reported(ATHLETE_A);
    const checking = id.backend.signIn();
    m.calls[0].answer(ATHLETE_A);
    const who = (await checking)!;
    const oldRead = who.draftRow("draft_id, revision"); // began before the save: no draft yet
    await flushed();
    await who.rpc("save_profile_draft", { p_draft_id: "00000000-0000-4000-a000-00000000005c", p_expected_revision: 1 }).catch(() => undefined);
    assert.equal(id.writesUnsettled(ATHLETE_A), true);
    m.reads[0].answer(null);
    await oldRead;
    assert.equal(id.writesUnsettled(ATHLETE_A), true, "the old empty read says nothing about a draft made since");
    const odd = who.draftRow("draft_id, revision");
    await flushed();
    m.reads[1].answer({ revision: 7 });
    await odd;
    assert.equal(id.writesUnsettled(ATHLETE_A), true, "a row without its draft id is no evidence");
    const later = who.draftRow("draft_id, revision");
    await flushed();
    m.reads[2].answer({ draft_id: "00000000-0000-4000-a000-00000000005c", revision: 2 });
    await later;
    assert.equal(id.writesUnsettled(ATHLETE_A), false, "the draft past the save's revision rules it out");
  });

  /** Saves of `world` lose their answer: stored, but nothing comes back. Held first while `hold` is set. */
  function losingSaves(world: DraftWorld) {
    const real = world.backend.signIn;
    const state: { hold: Promise<void> | null; store: boolean } = { hold: null, store: true };
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name !== "save_profile_draft") return who.rpc(name, args, signal);
        await state.hold;
        if (state.store) await who.rpc(name, args);
        throw new Error("the answer was lost");
      } };
    };
    return state;
  }

  test("7. another open editor stops showing 'saved' when a save from the tab loses its answer", async () => {
    const world = draftWorld();
    const lost = losingSaves(world);
    lost.store = false;
    const a = await open(world);
    const b = await open(world);
    const last = () => b.views[b.views.length - 1] as ReadyDraft;
    assert.equal(last().earlierSaveUnconfirmed, false);
    a.ready().edit({ bio: "may not be saved" });
    await a.ready().flush();
    assert.equal(last().status, "ready");
    assert.equal(last().earlierSaveUnconfirmed, true, "the second screen was told");
    a.editor.stop();
    b.editor.stop();
  });

  test("8. a save retired by a switch does not come back as unconfirmed when it ends", async () => {
    const world = draftWorld();
    const lost = losingSaves(world);
    lost.store = false;
    const held = gate();
    lost.hold = held.wait;
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const flushing = t.ready().flush();
    await tick();
    world.signInAs(ATHLETE_B); // verified: A's saves are let go
    await settled();
    held.open();
    await flushing;
    await settled();
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().earlierSaveUnconfirmed, false);
    assert.equal(await prepare(t.editor), "clean");
    t.editor.stop();
  });

  test("9. a refused value that cannot be copied still leaves the save snapshot a copy", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: [() => "not a bio"] });
    t.ready().edit({ highlight_links: [{ label: "Reel", url: "https://example.invalid/reel" }] });
    const unsaved = t.ready().save.unsaved.highlight_links as unknown[];
    assert.equal(unsaved.length, 1);
    unsaved.length = 0;
    await t.ready().flush();
    assert.equal((world.rows.get(ATHLETE_A)!.highlight_links as unknown[]).length, 1, "the highlight was saved");
    t.editor.stop();
  });
});

describe("B2 full review findings, round 11", () => {
  /** Saves of `world` answer `reply` (and store nothing). */
  function savesAnswer(world: DraftWorld, reply: () => { data: unknown; error: { code?: string } | null; status: number }) {
    const real = world.backend.signIn;
    world.backend.signIn = async () => {
      const who = await real();
      return who && { ...who, async rpc(name, args, signal) {
        if (name !== "save_profile_draft") return who.rpc(name, args, signal);
        world.writes.push({ userId: who.userId, changes: args?.p_changes as Record<string, unknown> });
        return reply();
      } };
    };
  }

  test("1. retiring an account's saves tells no screen until every editor has dropped it", async () => {
    const world = draftWorld();
    savesAnswer(world, () => ({ data: null, error: null, status: 200 })); // no row: the outcome is unknown
    const views: DraftView[] = [];
    let armed = false;
    const first = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      views.push(view);
      if (armed) {
        armed = false;
        world.signInAs(ATHLETE_A); // a report of A, made in reply to the first screen update of the switch
      }
    });
    const second = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => views.push(view));
    await settled();
    (second.view() as ReadyDraft).edit({ bio: "A pending" });
    await (second.view() as ReadyDraft).flush();
    (second.view() as ReadyDraft).edit({ bio: "A pending" });
    assert.equal(second.hasUnsavedWork(), true);
    views.length = 0;
    armed = true;
    world.signInAs(ATHLETE_B);
    await settled();
    await settled();
    assert.ok(!views.some((v) => shows(v, "A pending")), "A's retained work never reached a screen after B was reported");
    first.stop();
    second.stop();
  });

  test("2. a check begun for A that ends 'not-verified' after B came and went confirms nothing", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const held = gate();
    world.holdWrites = held.wait;
    const asking = t.editor.prepareSignOut(); // A's save waits in the transport
    await tick();
    world.signInAs(ATHLETE_B); // B takes over
    await settled();
    t.ready().edit({ bio: "typed by B" });
    world.signInAs(null); // and B's session ends
    await settled();
    world.holdWrites = null;
    held.open();
    const ticket = await asking;
    assert.equal(ticket.check, "not-verified");
    assert.equal(ticket.confirm(), false, "stale: the identity changed while it was asked");
    world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(t.ready().values.bio, "typed by B", "B's kept work was not wiped");
    t.editor.stop();
  });

  test("2b. A's open dialog cannot confirm B's later answer; a confirmed answer cannot confirm twice", async () => {
    const world = draftWorld();
    const t = await open(world);
    const forA = await t.editor.prepareSignOut();
    assert.equal(forA.check, "clean");
    world.signInAs(ATHLETE_B);
    await settled();
    const forB = await t.editor.prepareSignOut();
    assert.equal(forA.confirm({ discard: true }), false, "A's answer is superseded and stale");
    assert.equal(forB.confirm(), true);
    assert.equal(forB.confirm(), false, "one use");
    assert.equal(t.editor.view().status, "signed-out");
    t.editor.stop();
  });

  test("2c. with the same account throughout, an earlier answer is superseded by a later one, and a refused one stays refused", async () => {
    const world = draftWorld();
    const t = await open(world);
    const earlier = await t.editor.prepareSignOut();
    const later = await t.editor.prepareSignOut();
    assert.equal(earlier.confirm({ discard: true }), false, "superseded");
    t.ready().edit({ bio: "typed after the answer" });
    assert.equal(later.confirm(), false, "new work: a plain confirmation refuses");
    assert.equal(await t.ready().flush(), true); // now stored: nothing would be lost
    assert.equal(later.confirm(), false, "but the refused answer is used up");
    assert.equal(t.ready().values.bio, "typed after the answer");
    t.editor.stop();
  });

  test("3. a save answered with a revision but not its draft stays unconfirmed for the tab", async () => {
    const world = draftWorld();
    savesAnswer(world, () => ({ data: { revision: 2 }, error: null, status: 200 }));
    const t = await open(world);
    t.ready().edit({ bio: "may still land" });
    await t.ready().flush();
    t.editor.reload(); // reads revision 1 afresh
    await settled();
    assert.equal(t.ready().earlierSaveUnconfirmed, true, "never shown as saved");
    assert.equal(await prepare(t.editor), "unconfirmed");
    t.editor.stop();
  });

  test("3b. only a plain zero-row read (status 200) counts as 'no draft'", async () => {
    const calls: ((who: string) => void)[] = [];
    const reads: ((data: unknown, status: number) => void)[] = [];
    const inner: DraftBackend = {
      signIn: () =>
        new Promise((resolve) =>
          calls.push((who) =>
            resolve({
              userId: who,
              rpc: async () => {
                throw new Error("the answer was lost");
              },
              draftRow: () => new Promise((done) => reads.push((data, status) => done({ data, error: null, status }))),
            })
          )
        ),
    };
    const id = createIdentityObserver(inner, () => undefined);
    id.reported(ATHLETE_A);
    const checking = id.backend.signIn();
    calls[0](ATHLETE_A);
    const who = (await checking)!;
    await who.rpc("save_profile_draft", { p_draft_id: "00000000-0000-4000-a000-00000000006e", p_expected_revision: 1 }).catch(() => undefined);
    const empty404 = who.draftRow("draft_id, revision");
    await Promise.resolve();
    reads[0](null, 204); // what the client makes of an empty 404
    await empty404;
    assert.equal(id.writesUnsettled(ATHLETE_A), true, "an empty 404 is no evidence of absence");
    const zero = who.draftRow("draft_id, revision");
    await Promise.resolve();
    reads[1](null, 200);
    await zero;
    assert.equal(id.writesUnsettled(ATHLETE_A), false, "zero rows: the draft is gone, the save can no longer land");
  });

  test("4. a save the Data API refused before running is settled, not unknown", async () => {
    for (const code of ["PGRST301", "PGRST303", "PGRST202"]) {
      const world = draftWorld();
      // Each at the status the Data API really gives it (Data API contract closure: PGRST202 is 404, not 401).
      savesAnswer(world, () => ({ data: null, error: { code }, status: code === "PGRST202" ? 404 : 401 }));
      const t = await open(world);
      t.ready().edit({ bio: "refused" });
      await t.ready().flush();
      world.signInAs(null);
      world.signInAs(ATHLETE_A);
      await settled();
      t.editor.reload();
      await settled();
      assert.equal(t.ready().earlierSaveUnconfirmed, false, `${code}: nothing can land`);
      t.editor.stop();
    }
  });

  test("5. the copy fallback keeps a list's holes, so a list of holes is refused, not saved as empty", async () => {
    const world = draftWorld();
    world.rows.get(ATHLETE_A)!.highlight_links = [{ label: "Reel", url: "https://example.invalid/reel" }];
    const t = await open(world);
    t.ready().edit({ bio: [() => "not a bio"], highlight_links: new Array(1) });
    await t.ready().flush();
    assert.equal((world.rows.get(ATHLETE_A)!.highlight_links as unknown[]).length, 1, "the stored link was not cleared");
    t.editor.stop();
  });
});

describe("B2 full review findings, round 12", () => {
  test("1. reports of B then A, made in reply to A's restore, never reopen A's retained draft before B's cleanup", async () => {
    const world = draftWorld();
    const views: DraftView[] = [];
    let armed = false;
    let repliedAt = -1;
    const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => {
      views.push(view);
      if (armed && view.status === "ready") {
        armed = false;
        repliedAt = views.length - 1;
        world.who = ATHLETE_B;
        for (const listener of world.listeners) listener(ATHLETE_B); // B signs in elsewhere
        for (const listener of world.listeners) listener(ATHLETE_A); // and a stale report of A follows
      }
    });
    await settled();
    (editor.view() as ReadyDraft).edit({ bio: "A pending" });
    world.signInAs(null); // an unexpected end: kept for A
    world.signInAs(ATHLETE_A); // A back: one settling check restores
    armed = true;
    await settled();
    await settled();
    assert.ok(repliedAt > 0, "the reports were made in reply to the restore");
    const after = views.slice(repliedAt + 1);
    assert.ok(!after.some((v) => shows(v, "A pending")), "after B was reported, A's retained work never reached the screen");
    assert.ok(!shows(editor.view(), "A pending"));
    editor.stop();
  });

  /** A Supabase client stand-in whose draft read and Auth answer are given. */
  function client(read: () => BackendResponse, user: unknown = { id: ATHLETE_A }): SupabaseLike {
    const request = (answer: () => BackendResponse) => {
      const built: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: () => built,
        abortSignal: () => built,
        then: (resolve, reject) => Promise.resolve(answer()).then(resolve, reject),
      };
      return built;
    };
    return {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token", user: { id: ATHLETE_A } } }, error: null }),
        getUser: async () => ({ data: { user: user as { id: string } }, error: null }),
      },
      rpc: () => request(() => ({ data: null, error: null, status: 200 })),
      from: () => ({ select: () => ({ eq: () => ({ limit: () => request(read) }) }) }),
    };
  }

  test("2. only a list with nothing in it reads as 'no draft'; a body-less 200 or an empty 404 is an error", async () => {
    const cases: [BackendResponse, "none" | "row" | "error"][] = [
      [{ data: [], error: null, status: 200 }, "none"],
      [{ data: [{ draft_id: "d", revision: 1 }], error: null, status: 200 }, "row"],
      [{ data: null, error: null, status: 200 }, "error"], // 200, no body
      [{ data: null, error: null, status: 204 }, "error"], // an empty 404, as the client reports it
      [{ data: [{}, {}], error: null, status: 200 }, "error"],
    ];
    for (const [read, expected] of cases) {
      const who = (await supabaseDraftBackend(client(() => read), 50, undefined, rowsAnswering(() => read)).signIn())!;
      const answer = await who.draftRow("draft_id, revision");
      const got = answer.error ? "error" : answer.data === null ? "none" : "row";
      assert.equal(got, expected, JSON.stringify(read));
    }
  });

  test("2b. a row with revision 0 is no evidence that an unknown save's draft is gone", async () => {
    let read: unknown = null;
    const inner: DraftBackend = {
      signIn: async () => ({
        userId: ATHLETE_A,
        rpc: async () => {
          throw new Error("the answer was lost");
        },
        draftRow: async () => ({ data: read, error: null, status: 200 }),
      }),
    };
    const id = createIdentityObserver(inner, () => undefined);
    id.reported(ATHLETE_A);
    const who = (await id.backend.signIn())!;
    await who.rpc("save_profile_draft", { p_draft_id: "00000000-0000-4000-a000-0000000000e1", p_expected_revision: 1 }).catch(() => undefined);
    read = { draft_id: "00000000-0000-4000-a000-0000000000a2", revision: 0 };
    await who.draftRow("draft_id, revision");
    assert.equal(id.writesUnsettled(ATHLETE_A), true);
    read = { draft_id: "00000000-0000-4000-a000-0000000000a2", revision: 1 };
    await who.draftRow("draft_id, revision");
    assert.equal(id.writesUnsettled(ATHLETE_A), false, "a real replacement rules it out");
  });

  test("3. an Auth success that names no account hides, and drops nothing", async () => {
    await assert.rejects(supabaseDraftBackend(client(() => ({ data: [], error: null, status: 200 }), {}), 50).signIn());
    const seen: string[] = [];
    const answers: unknown[] = [ATHLETE_A, undefined, ATHLETE_A];
    const inner: DraftBackend = {
      signIn: async () => ({
        userId: answers.shift() as string,
        rpc: async () => ({ data: null, error: null }),
        draftRow: async () => ({ data: null, error: null }),
      }),
    };
    const id = createIdentityObserver(inner, () => undefined, (account) => seen.push(account));
    id.reported(ATHLETE_A);
    await id.backend.signIn();
    seen.length = 0;
    await assert.rejects(id.backend.signIn());
    assert.equal(id.who(), null, "hidden");
    assert.deepEqual(seen, [], "no account seen, so nothing dropped");
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_A, "and a real answer restores");
  });

  test("3b. the same through the editor: A's unsaved work survives a malformed Auth success", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    const real = world.backend.signIn;
    world.backend.signIn = async () => {
      world.backend.signIn = real;
      const who = await real();
      return who && { ...who, userId: undefined as unknown as string };
    };
    await t.editor.verify();
    assert.notEqual(t.editor.view().status, "ready");
    await t.editor.verify();
    assert.equal(t.ready().values.bio, "A pending");
    t.editor.stop();
  });

  test("4. a list of holes is not the same as an empty list", () => {
    assert.equal(sameFields(new Array(1), []), false);
    assert.equal(sameFields([], new Array(1)), false);
    assert.equal(sameFields([1, 2], [1, 2]), true);
    assert.equal(sameFields({ a: undefined }, { b: undefined }), false);
  });
});

describe("B2 full review findings, round 13", () => {
  /** Checks answered by hand; `rows` answers draft reads. */
  function manual() {
    const calls: ((who: string | null) => void)[] = [];
    let row: unknown = null;
    const inner: DraftBackend = {
      signIn: () =>
        new Promise((resolve) =>
          calls.push((who) =>
            resolve(
              who === null
                ? null
                : {
                    userId: who,
                    rpc: async () => {
                      throw new Error("the answer was lost");
                    },
                    draftRow: async () => ({ data: row, error: null, status: 200 }),
                  }
            )
          )
        ),
    };
    return { inner, calls, setRow: (next: unknown) => (row = next) };
  }

  test("1. a repeated sign-out report outranks an older check that found B: A's kept work is not dropped", async () => {
    const m = manual();
    const seen: string[] = [];
    const id = createIdentityObserver(m.inner, () => undefined, (account) => seen.push(account));
    id.reported(ATHLETE_A);
    seen.length = 0;
    id.reported(null); // A's session ended: A's work is kept
    const old = id.backend.signIn().catch(() => undefined); // captures B's session, mid-switch
    id.reported(null); // a newer report: still nobody
    m.calls[0](ATHLETE_B);
    await old;
    assert.deepEqual(seen, [], "B's older answer is not current: nothing of A's is dropped");
    assert.equal(id.who(), ATHLETE_B, "but it still hides (fail closed)");
  });

  test("2. a report naming no valid account hides and drops nothing", async () => {
    const m = manual();
    const seen: string[] = [];
    const id = createIdentityObserver(m.inner, () => undefined, (account) => seen.push(account));
    id.reported(ATHLETE_A);
    seen.length = 0;
    id.reported("not-an-account");
    assert.deepEqual(seen, [], "no account seen");
    assert.equal(id.who(), null);
  });

  test("2b. the same through the editor: A's unsaved work survives a malformed report", async () => {
    const world = draftWorld();
    const t = await open(world);
    t.ready().edit({ bio: "A pending" });
    for (const listener of world.listeners) listener("not-an-account");
    assert.notEqual(t.editor.view().status, "ready");
    await settled();
    world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.ready().values.bio, "A pending");
    t.editor.stop();
  });

  /** A Supabase client stand-in. */
  function client(read: () => BackendResponse, getUser: () => Promise<unknown>): SupabaseLike {
    const request = (answer: () => BackendResponse) => {
      const built: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: () => built,
        abortSignal: () => built,
        then: (resolve, reject) => Promise.resolve(answer()).then(resolve, reject),
      };
      return built;
    };
    return {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "token", user: { id: ATHLETE_A } } }, error: null }),
        getUser: getUser as SupabaseLike["auth"]["getUser"],
      },
      rpc: () => request(() => ({ data: null, error: null, status: 200 })),
      from: () => ({ select: () => ({ eq: () => ({ limit: () => request(read) }) }) }),
    };
  }
  const userA = async () => ({ data: { user: { id: ATHLETE_A } }, error: null });

  test("3. a list holding anything but one row is an error, never 'no draft'", async () => {
    for (const data of [[null], [1], [[]], ["row"]]) {
      const listed = () => ({ data, error: null, status: 200 });
      const who = (await supabaseDraftBackend(client(listed, userA), 50, undefined, rowsAnswering(listed)).signIn())!;
      const answer = await who.draftRow("draft_id, revision");
      assert.ok(answer.error, JSON.stringify(data));
    }
  });

  test("4. an Auth library failure on the answer hides, offers no stored hint, and drops nothing", async () => {
    let fail = false;
    const getUser = async () => {
      if (fail) throw new TypeError("Cannot read properties of null (reading 'user')"); // auth-js on a 200 with null
      return { data: { user: { id: ATHLETE_A } }, error: null };
    };
    const seen: string[] = [];
    const id = createIdentityObserver(
      supabaseDraftBackend(client(() => ({ data: [], error: null, status: 200 }), getUser), 50),
      () => undefined,
      (account) => seen.push(account)
    );
    id.reported(ATHLETE_A);
    await id.backend.signIn();
    assert.equal(id.who(), ATHLETE_A);
    seen.length = 0;
    fail = true;
    await assert.rejects(id.backend.signIn());
    assert.equal(id.who(), null, "hidden, though the stored session names A");
    assert.deepEqual(seen, []);
  });

  test("5. a draft id that is not a UUID is no draft and no evidence", async () => {
    const m = manual();
    const id = createIdentityObserver(m.inner, () => undefined);
    id.reported(ATHLETE_A);
    const checking = id.backend.signIn();
    m.calls[0](ATHLETE_A);
    const who = (await checking)!;
    await who.rpc("save_profile_draft", { p_draft_id: "00000000-0000-4000-a000-0000000000e1", p_expected_revision: 1 }).catch(() => undefined);
    m.setRow({ draft_id: "not-a-draft", revision: 1 });
    await who.draftRow("draft_id, revision");
    assert.equal(id.writesUnsettled(ATHLETE_A), true);
    const pinned: DraftBackend = { signIn: async () => who };
    assert.equal((await fetchDraft(pinned)).status, "unavailable", "never a draft to edit");
  });

  test("6. tokens are checked with the given checker, never the browser's own Auth client", async () => {
    const browser = client(
      () => ({ data: [], error: null, status: 200 }),
      async () => {
        throw new Error("the browser's client must not check tokens");
      }
    );
    const who = await supabaseDraftBackend(browser, 50, libraryTokenCheck({ getUser: userA as SupabaseLike["auth"]["getUser"] })).signIn();
    assert.equal(who?.userId, ATHLETE_A);
  });
});

describe("B2 full review findings, round 14", () => {
  /** A token check over a stand-in `fetch` that answers `status` with `body` (or fails, for "network"). */
  const checkWith = (status: number | "network", body: string) =>
    directTokenCheck(
      async () => {
        if (status === "network") throw new TypeError("Failed to fetch");
        // Our request sends the API version, so the answer advertises it (B2-S1 review 8: it decides which field is read).
        return new Response(body, { status, headers: { "x-supabase-api-version": "2024-01-01" } });
      },
      "https://auth.example.invalid",
      "public-key"
    );
  /** A browser session that names A, checked by `checker`. */
  const backendWith = (checker: TokenCheck, limitMs = 50) =>
    supabaseDraftBackend(
      {
        auth: {
          getSession: async () => ({ data: { session: { access_token: "token", user: { id: ATHLETE_A } } }, error: null }),
          getUser: async () => {
            throw new Error("the browser's client must not check tokens");
          },
        },
        rpc: () => {
          throw new Error("unused");
        },
        from: () => {
          throw new Error("unused");
        },
      },
      limitMs,
      checker
    );

  test("1. the direct token check tells a network failure from an answer that cannot be read", async () => {
    const outcome = async (status: number | "network", body: string) => {
      const failure = await backendWith(checkWith(status, body)).signIn().then(
        (who) => (who === null ? "signed out" : `account ${who.userId === ATHLETE_A ? "A" : "?"}`),
        (error: unknown) => (storedUserOf(error) === ATHLETE_A ? "offline (hint A)" : "unreadable (no hint)")
      );
      return failure;
    };
    assert.equal(await outcome(200, JSON.stringify({ id: ATHLETE_A })), "account A");
    assert.equal(await outcome("network", ""), "offline (hint A)");
    assert.equal(await outcome(503, "busy"), "offline (hint A)");
    assert.equal(await outcome(401, "not json"), "signed out");
    assert.equal(await outcome(403, JSON.stringify({ code: "session_not_found" })), "signed out");
    assert.equal(await outcome(200, "not json"), "unreadable (no hint)");
    assert.equal(await outcome(200, ""), "unreadable (no hint)");
    assert.equal(await outcome(200, "null"), "unreadable (no hint)");
    assert.equal(await outcome(200, JSON.stringify({})), "unreadable (no hint)");
    assert.equal(await outcome(400, "not json"), "unreadable (no hint)");
    // B2-S1 (founder-approved): a documented signed-out code counts whatever the status. Until 1e2b343 a 400 carrying
    // `bad_jwt` was "not checked", which kept the stored-session hint and the draft shown.
    assert.equal(await outcome(400, JSON.stringify({ code: "bad_jwt" })), "signed out");
  });

  test("1b. an unreadable answer hides A's draft and drops nothing, on time or late", async () => {
    for (const late of [false, true]) {
      let unreadable = false;
      const checker: TokenCheck = {
        check: async (token) => {
          if (!unreadable) return checkWith(200, JSON.stringify({ id: ATHLETE_A })).check(token);
          if (late) await new Promise((resolve) => setTimeout(resolve, 30));
          return checkWith(200, "<html>proxy error</html>").check(token);
        },
      };
      const seen: string[] = [];
      const id = createIdentityObserver(backendWith(checker, 10), () => undefined, (account) => seen.push(account));
      id.reported(ATHLETE_A);
      await id.backend.signIn();
      assert.equal(id.who(), ATHLETE_A);
      seen.length = 0;
      unreadable = true;
      await assert.rejects(id.backend.signIn());
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(id.who(), null, late ? "the late unreadable answer hides" : "hidden");
      assert.deepEqual(seen, [], "nothing dropped");
    }
  });

  test("2. a Data API 401 without a code hides the draft; the save stays unknown", async () => {
    const inner: DraftBackend = {
      signIn: async () => ({
        userId: ATHLETE_A,
        rpc: async () => ({ data: null, error: { details: "Unauthorized" }, status: 401 }),
        draftRow: async () => ({ data: null, error: { details: "Unauthorized" }, status: 401 }),
      }),
    };
    const seen: string[] = [];
    const id = createIdentityObserver(inner, () => undefined, (account) => seen.push(account));
    id.reported(ATHLETE_A);
    const who = (await id.backend.signIn())!;
    seen.length = 0;
    await who.rpc("save_profile_draft", { p_draft_id: "00000000-0000-4000-a000-0000000000e1", p_expected_revision: 1 });
    assert.equal(id.who(), null, "hidden");
    assert.deepEqual(seen, [], "nothing dropped");
    assert.equal(id.writesUnsettled(ATHLETE_A), true, "no code proves the save was refused before it ran");
  });

  test("3. a save acknowledged past the largest revision the database can hold is not saved", () => {
    // (B2-S1: `settledSave` became draft-boundary.ts `parseSaveAnswer`, shared by the session and the tracker.)
    const sent = { draftId: "00000000-0000-4000-a000-0000000000e1", expectedRevision: 2_147_483_647 };
    const answer = { data: { draft_id: sent.draftId, revision: 2_147_483_648 }, error: null, status: 200 };
    assert.equal(parseSaveAnswer(sent, answer).kind, "unknown", "not saved");
    const fine = { draftId: sent.draftId, expectedRevision: 1 };
    assert.equal(parseSaveAnswer(fine, { data: { draft_id: sent.draftId, revision: 2 }, error: null, status: 200 }).kind, "saved");
  });
});
