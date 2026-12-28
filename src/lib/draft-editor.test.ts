import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createDraftEditor, supabaseDraftAuth, type DraftView, type ReadyDraft } from "@/lib/draft-editor";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate } from "@/test-support/draft-editor-world";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** A load starts one tick after the sign-in report. */
const settled = () => tick().then(tick);
/** Saves happen only when a test flushes. */
const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };

async function open(world = draftWorld()) {
  const views: DraftView[] = [];
  const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => views.push(view));
  await settled();
  const ready = (): ReadyDraft => {
    const view = editor.view();
    assert.equal(view.status, "ready");
    return view as ReadyDraft;
  };
  return { world, editor, views, ready };
}

/** A hidden view without its action. */
const hidden = (view: DraftView) =>
  view.status === "signed-out" || view.status === "account-changed"
    ? { status: view.status, keepingChanges: view.keepingChanges }
    : view;

/** Nothing private of an account may appear in what is given to a screen. */
const shows = (view: DraftView, text: string) => JSON.stringify(view).includes(text);

describe("loading", () => {
  test("loads the signed-in athlete's draft once, however often sign-in is reported", async () => {
    const t = await open();
    assert.equal(t.ready().fields.bio, "bio of A");
    t.world.signInAs(ATHLETE_A);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.world.reads, 1);
  });

  test("signed out, no draft, not invited and unreachable are told apart", async () => {
    const out = draftWorld();
    out.who = null;
    assert.deepEqual(hidden((await open(out)).editor.view()), { status: "signed-out", keepingChanges: false });

    const none = draftWorld();
    none.rows.delete(ATHLETE_A);
    none.participation = "not_invited";
    const empty = (await open(none)).editor.view();
    assert.equal(empty.status, "no-draft");
    assert.equal(empty.status === "no-draft" && empty.participation, "not_invited");

    const down = draftWorld();
    down.offline = true;
    const t = await open(down);
    assert.deepEqual(t.editor.view(), { status: "unavailable" });
    down.offline = false;
    t.editor.reload();
    await settled();
    assert.equal(t.ready().fields.bio, "bio of A");
  });

  test("a load overtaken by another account is thrown away", async () => {
    const world = draftWorld();
    const first = gate();
    world.holdReads = first.wait;
    const t = await open(world);
    world.holdReads = null;
    world.signInAs(ATHLETE_B);
    await settled();
    first.open();
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B");
    assert.ok(!t.views.some((view) => shows(view, "bio of A")));
  });

  test("a draft answering for an account not yet reported is not shown", async () => {
    const world = draftWorld();
    const held = gate();
    world.holdReads = held.wait;
    world.who = ATHLETE_B;
    const views: DraftView[] = [];
    let report: (userId: string | null) => void = () => {};
    const editor = createDraftEditor(
      { backend: world.backend, auth: { subscribe: (listener) => ((report = listener), () => {}) }, autosave: still, creations: world.creations },
      (view) => views.push(view)
    );
    report(ATHLETE_A);
    held.open();
    await settled();
    // The load's check found B: hidden as another account's, whatever was reported.
    assert.equal(editor.view().status, "account-changed");
    assert.ok(!views.some((view) => shows(view, "bio of B")));
  });
});

describe("editing", () => {
  test("rapid edits are shown at once and saved together", async () => {
    const t = await open();
    for (const bio of ["n", "ne", "new"]) t.ready().edit({ bio });
    assert.equal(t.ready().values.bio, "new");
    assert.equal(t.ready().save.phase, "unsaved");
    assert.ok(t.editor.hasUnsavedWork());
    await t.ready().flush();
    assert.deepEqual(t.world.writes, [{ userId: ATHLETE_A, changes: { bio: "new" } }]);
    assert.equal(t.ready().save.phase, "saved");
    assert.ok(!t.editor.hasUnsavedWork());
  });

  test("refused input stays in the input", async () => {
    const t = await open();
    t.ready().edit({ bio: "x".repeat(5001) });
    assert.equal(t.ready().values.bio, "x".repeat(5001));
    assert.equal(t.ready().fields.bio, "bio of A");
    assert.equal(t.ready().save.phase, "invalid");
    assert.ok(t.editor.hasUnsavedWork());
  });

  test("a network failure keeps the text until a retry", async () => {
    const t = await open();
    t.ready().edit({ bio: "mine" });
    t.world.offline = true;
    await t.ready().flush();
    assert.equal(t.ready().save.blocked, "offline");
    assert.equal(t.ready().values.bio, "mine");
    t.world.offline = false;
    await t.ready().retry();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "mine");
  });

  test("after a conflict, reload shows what is stored", async () => {
    const t = await open();
    Object.assign(t.world.rows.get(ATHLETE_A)!, { bio: "elsewhere", revision: 2 });
    t.ready().edit({ bio: "mine" });
    await t.ready().flush();
    assert.equal(t.ready().save.phase, "conflict");
    const before = t.ready().draftKey;
    t.editor.reload();
    await settled();
    assert.equal(t.ready().fields.bio, "elsewhere");
    assert.notEqual(t.ready().draftKey, before);
  });
});

// Since the privacy correction (docs/proposals/editor-identity.md): a hidden view never says
// whether anyone has unsaved work (keepingChanges is false after a sign-out or while another
// account may be signed in). The edits themselves are still kept in memory for their owner,
// which these tests check by what comes back when the owner does.
describe("sign-out and account switching", () => {
  test("sign-out hides the draft and keeps the edit for the same athlete", async () => {
    const t = await open();
    const before = t.ready();
    before.edit({ bio: "private edit" });
    t.world.signInAs(null);
    assert.deepEqual(hidden(t.editor.view()), { status: "signed-out", keepingChanges: false });
    before.edit({ bio: "typed by nobody" });
    await before.flush();
    await before.retry();
    assert.equal(t.world.writes.length, 0);
    t.world.signInAs(ATHLETE_A);
    // The report is the browser's stored session: the kept edit comes back once the Auth server confirms A (B2
    // report trust), not on the report alone.
    assert.notEqual(t.editor.view().status, "ready");
    await settled();
    assert.equal(t.ready().values.bio, "private edit");
    await t.ready().flush();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "private edit");
  });

  test("another account sees nothing and nothing of the first reaches it; B's own draft is loaded instead (B1)", async () => {
    const t = await open();
    const old = t.ready();
    old.edit({ bio: "private edit" });
    t.views.length = 0;
    t.world.signInAs(ATHLETE_B);
    assert.notEqual(t.editor.view().status, "ready", "A's draft is gone from the screen at once");
    old.edit({ bio: "typed by B into A's form" });
    await old.flush();
    await old.retry();
    assert.equal(t.world.writes.length, 0);
    await settled();
    // A verified switch drops A's private draft from memory and loads B's, with no reload asked for.
    assert.equal(t.ready().fields.bio, "bio of B");
    assert.ok(t.views.every((view) => !shows(view, "private edit") && !shows(view, "bio of A")));
    old.edit({ bio: "late handler" });
    await old.retry();
    await t.ready().flush();
    assert.equal(t.world.writes.length, 0);
    assert.equal(t.ready().fields.bio, "bio of B");
  });

  test("a switch noticed only by a save hides the draft and drops A's unsaved edit; A's return reads the stored draft (B1)", async () => {
    const t = await open();
    t.ready().edit({ bio: "private edit" });
    t.world.who = ATHLETE_B;
    await t.ready().flush();
    assert.equal(t.editor.view().status, "account-changed");
    assert.equal(t.world.writes.length, 0);
    t.world.signInAs(ATHLETE_A);
    await settled();
    await settled();
    assert.equal(t.ready().values.bio, "bio of A", "the stored draft, read afresh; the unsaved edit was dropped when B was verified");
    assert.equal(t.editor.hasUnsavedWork(), false, "nothing claims the dropped edit, and nothing pretends it was saved");
    assert.equal(t.world.writes.length, 0);
  });

  test("a save held up across a switch is never sent to the other account", async () => {
    const t = await open();
    const held = gate();
    t.ready().edit({ bio: "private edit" });
    t.world.holdWrites = held.wait;
    const flushing = t.ready().flush();
    await settled();
    t.world.signInAs(ATHLETE_B);
    held.open();
    await flushing;
    assert.deepEqual(t.world.writes.map((write) => write.userId), [ATHLETE_A]);
    assert.equal(t.world.rows.get(ATHLETE_B)?.bio, "bio of B");
    await settled();
    assert.equal(t.ready().fields.bio, "bio of B", "B sees B's own stored draft, nothing of A");
    assert.equal(t.ready().save.phase, "saved", "and nothing of A's save outcome");
  });
});

describe("evidence that arrives before the sign-in report", () => {
  test("a sign-out found by a save hides the draft until the sign-in checks out; B found meanwhile drops A's edit (B1)", async () => {
    const t = await open();
    const old = t.ready();
    old.edit({ bio: "private edit" });
    t.world.who = null;
    // Nobody verified: the leave guard says nothing about anyone's work (B1 review), so it answers true.
    assert.equal(await old.flush(), true);
    assert.deepEqual(hidden(t.editor.view()), { status: "signed-out", keepingChanges: false });
    old.edit({ bio: "typed by nobody" });
    await old.retry();
    const view = t.editor.view() as { recheck(): Promise<void> };
    await view.recheck();
    assert.equal(t.editor.view().status, "signed-out");
    t.world.who = ATHLETE_B;
    await view.recheck();
    // Still hidden; the check found B, so it now says so, and A's unsaved edit is dropped from memory.
    assert.equal(t.editor.view().status, "account-changed");
    t.world.who = ATHLETE_A;
    await t.editor.verify();
    await settled();
    assert.equal(t.ready().values.bio, "bio of A");
    assert.equal(await t.ready().flush(), true);
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "bio of A", "the dropped edit was never written");
  });

  test("an older sign-in check cannot reopen what a newer one, or a report, has settled", async () => {
    for (const newer of ["check", "report"]) {
      const t = await open();
      t.ready().edit({ bio: "private edit" });
      t.world.who = null;
      await t.ready().flush();
      const view = t.editor.view() as { recheck(): Promise<void> };
      const signIn = t.world.backend.signIn;
      const slow = gate();
      t.world.who = ATHLETE_A;
      t.world.backend.signIn = async () => {
        const captured = await signIn();
        await slow.wait;
        return captured;
      };
      const older = view.recheck();
      await tick();
      t.world.backend.signIn = signIn;
      if (newer === "check") {
        t.world.who = ATHLETE_B;
        await view.recheck();
      } else t.world.signInAs(null);
      slow.open();
      await older;
      // Still hidden: the older answer (A) never reopens. A newer check found B, a report nobody.
      assert.equal(t.editor.view().status, newer === "check" ? "account-changed" : "signed-out", newer);
      t.editor.stop();
    }
  });

  test("a recheck kept from before does nothing once the draft is open again", async () => {
    const t = await open();
    t.ready().edit({ bio: "private edit" });
    t.world.who = null;
    await t.ready().flush();
    const view = t.editor.view() as { recheck(): Promise<void> };
    t.world.who = ATHLETE_A;
    await view.recheck();
    assert.equal(t.editor.view().status, "ready");
    let signIns = 0;
    const signIn = t.world.backend.signIn;
    t.world.backend.signIn = () => ((signIns += 1), signIn());
    await view.recheck();
    assert.equal(signIns, 0);
    t.world.who = ATHLETE_B;
    await t.ready().flush();
    assert.equal(t.editor.view().status, "account-changed");
  });

  test("a retry pressed during a save cannot reopen what that save finds", async () => {
    const t = await open();
    const view = t.ready();
    view.edit({ bio: "private edit" });
    const first = gate();
    const second = gate();
    const signIn = t.world.backend.signIn;
    let checks = 0;
    t.world.backend.signIn = async () => {
      await ((checks += 1) === 1 ? first.wait : second.wait);
      return signIn();
    };
    const flushing = view.flush();
    await tick();
    assert.equal(checks, 1, "the save is out before the retry is asked for");
    const retrying = view.retry();
    t.world.who = null;
    t.views.length = 0;
    first.open();
    await flushing;
    await tick();
    assert.equal(t.editor.view().status, "signed-out");
    second.open();
    await retrying;
    assert.ok(t.views.every((seen) => !shows(seen, "private edit")));
    assert.equal(t.editor.view().status, "signed-out");
  });

  test("a sign-out found by reading back hides the draft and keeps its edit", async () => {
    for (const how of ["no session", "rejected token"]) {
      const t = await open();
      const signIn = t.world.backend.signIn;
      let rejected = false;
      // The save's answer is lost, and what follows finds the athlete signed out.
      t.world.backend.signIn = async () => {
        const who = await signIn();
        return who && {
          ...who,
          rpc: () => Promise.reject(new Error("lost")),
          draftRow: rejected
            ? async () => ({ data: null, error: { code: "PGRST303" }, status: 401 })
            : who.draftRow,
        };
      };
      t.ready().edit({ bio: "private edit" });
      await t.ready().flush();
      assert.equal(t.ready().save.phase, "uncertain");
      if (how === "no session") t.world.who = null;
      else rejected = true;
      await t.ready().retry();
      assert.deepEqual(hidden(t.editor.view()), { status: "signed-out", keepingChanges: false }, how);
      t.world.backend.signIn = signIn;
      t.world.signInAs(ATHLETE_A);
      await tick();
      assert.equal(t.ready().values.bio, "private edit");
      assert.deepEqual(t.ready().save.unconfirmed, ["bio"]);
      t.editor.stop();
    }
  });

  test("a token rejected while asking why a save was refused hides the draft", async () => {
    const t = await open();
    const signIn = t.world.backend.signIn;
    t.world.backend.signIn = async () => {
      const who = await signIn();
      return who && {
        ...who,
        rpc: async (name) => ({
          data: null,
          error: { code: name === "participation_status" ? "PGRST303" : "42501" },
          status: 401,
        }),
      };
    };
    const old = t.ready();
    old.edit({ bio: "private edit" });
    await old.flush();
    assert.deepEqual(hidden(t.editor.view()), { status: "signed-out", keepingChanges: false });
    old.edit({ bio: "typed by nobody" });
    t.world.backend.signIn = signIn;
    t.world.signInAs(ATHLETE_A);
    // The repeated report asks for one fresh check, which finds A and restores the draft.
    await tick();
    assert.equal(t.ready().values.bio, "private edit");
    t.editor.stop();
  });

  test("participation is never another account's", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    const held = gate();
    world.holdReads = held.wait;
    const t = await open(world);
    world.who = ATHLETE_B;
    world.participation = "revoked";
    // The lookup uses the sign-in the read was made with, whatever the browser holds now; what it finds is not shown to a different account.
    let asked: string | undefined;
    const signIn = world.backend.signIn;
    world.backend.signIn = async () => {
      asked = world.who ?? undefined;
      return signIn();
    };
    held.open();
    await settled();
    // One last check of who is signed in is made right before anything is shown. It finds B, so
    // A's answer is not shown at all, and nothing is asked about B.
    assert.equal(asked, ATHLETE_B, "the last check sees the real sign-in");
    assert.deepEqual(world.asked, [ATHLETE_A], "participation was asked only as the account the read began with");
    assert.equal(t.editor.view().status, "account-changed");
  });

  test("through the real adapter, a reported switch takes effect at once", async () => {
    const world = draftWorld();
    let callback: (event: string, session: { user?: { id: string } } | null) => void = () => {};
    const auth = supabaseDraftAuth({
      auth: {
        onAuthStateChange: (given) => {
          callback = given;
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    });
    const editor = createDraftEditor({ backend: world.backend, auth, autosave: still, creations: world.creations }, () => {});
    callback("INITIAL_SESSION", { user: { id: ATHLETE_A } });
    assert.equal(world.reads, 0, "nothing is read inside the callback");
    await settled();
    await settled();
    const old = editor.view() as ReadyDraft;
    old.edit({ bio: "A typed" });
    callback("SIGNED_IN", { user: { id: ATHLETE_B } });
    old.edit({ bio: "B typed" });
    assert.notEqual(editor.view().status, "ready", "A's draft leaves the screen inside the callback");
    callback("SIGNED_IN", { user: { id: ATHLETE_A } });
    world.who = ATHLETE_A;
    await settled();
    await settled();
    assert.equal((editor.view() as ReadyDraft).values.bio, "bio of A", "A's unsaved edit was dropped when B was reported (B1)");
    assert.equal(world.writes.length, 0);
    editor.stop();
  });

  test("stopping before or during the sign-in check reads nothing", async () => {
    for (const wait of [false, true]) {
      const world = draftWorld();
      const held = gate();
      const signIn = world.backend.signIn;
      let started = false;
      world.backend.signIn = async () => {
        started = true;
        await held.wait;
        return signIn();
      };
      const editor = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
      await Promise.resolve();
      if (wait) await settled();
      assert.equal(started, wait);
      editor.stop();
      held.open();
      await settled();
      assert.equal(world.reads, 0);
    }
  });
});

describe("stopping", () => {
  test("stops listening, sends nothing later and reports nothing later", async () => {
    const t = await open();
    const old = t.ready();
    old.edit({ bio: "unsent" });
    t.editor.stop();
    const seen = t.views.length;
    assert.equal(t.world.listeners.size, 0);
    old.edit({ bio: "after" });
    await old.flush();
    await old.retry();
    t.editor.reload();
    await settled();
    assert.equal(t.world.writes.length, 0);
    assert.equal(t.views.length, seen);
  });

  test("stopping during a load reports nothing more", async () => {
    const world = draftWorld();
    const held = gate();
    world.holdReads = held.wait;
    const t = await open(world);
    t.editor.stop();
    const seen = t.views.length;
    held.open();
    await settled();
    assert.equal(t.views.length, seen);
  });
});

describe("the Supabase sign-in adapter", () => {
  test("passes each account on at once and unsubscribes", () => {
    let callback: (event: string, session: { user?: { id: string } } | null) => void = () => {};
    let unsubscribed = 0;
    const auth = supabaseDraftAuth({
      auth: {
        onAuthStateChange: (given) => {
          callback = given;
          return { data: { subscription: { unsubscribe: () => void (unsubscribed += 1) } } };
        },
      },
    });
    const seen: (string | null)[] = [];
    const stop = auth.subscribe((userId) => seen.push(userId));
    callback("INITIAL_SESSION", { user: { id: ATHLETE_A } });
    callback("SIGNED_OUT", null);
    assert.deepEqual(seen, [ATHLETE_A, null]);
    stop();
    assert.equal(unsubscribed, 1);
  });
});
