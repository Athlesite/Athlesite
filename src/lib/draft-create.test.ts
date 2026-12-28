/** Creating the first draft, through the editor host. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { startCreation } from "@/lib/draft-create";
import { createDraftEditor, type DraftView, type NoDraft } from "@/lib/draft-editor";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate } from "@/test-support/draft-editor-world";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settled = () => tick().then(tick).then(tick);
const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };

function newcomer() {
  const world = draftWorld();
  world.rows.delete(ATHLETE_A);
  return world;
}

async function open(world = newcomer()) {
  const views: DraftView[] = [];
  const editor = createDraftEditor(
    { backend: world.backend, auth: world.auth, autosave: still, creations: world.creations },
    (view) => views.push(view)
  );
  await settled();
  const form = (): NoDraft => {
    const view = editor.view();
    assert.equal(view.status, "no-draft");
    return view as NoDraft;
  };
  const fill = (slug = "new-athlete") => form().edit({ slug, bio: "typed before creating" });
  const status = () => editor.view().status;
  const bio = () => {
    const view = editor.view();
    assert.equal(view.status, "ready");
    return view.status === "ready" ? view.fields.bio : "";
  };
  return { world, editor, views, form, fill, status, bio };
}

const entered = (view: DraftView) => ("entered" in view ? view.entered : undefined);
const shows = (view: DraftView, text: string) => JSON.stringify(view).includes(text);

describe("creating a draft", () => {
  test("what was typed becomes the draft, which then loads", async () => {
    const t = await open();
    assert.equal(t.form().canCreate, true);
    t.fill();
    assert.equal(t.form().entered.bio, "typed before creating");
    assert.ok(t.editor.hasUnsavedWork());
    assert.equal(t.world.creates.length, 0);
    await t.form().create();
    await settled();
    assert.equal(t.bio(), "typed before creating");
    assert.equal(t.world.creates.length, 1);
    assert.ok(!t.editor.hasUnsavedWork());
  });

  test("rapid clicks send one request", async () => {
    const t = await open();
    t.fill();
    const hold = gate();
    t.world.holdWrites = hold.wait;
    const view = t.form();
    const first = view.create();
    assert.equal(t.status(), "creating");
    await view.create();
    await view.create();
    view.edit({ bio: "too late" });
    hold.open();
    await first;
    await settled();
    assert.equal(t.world.creates.length, 1);
    assert.equal(t.bio(), "typed before creating");
  });

  test("a remount during a create joins it instead of sending another", async () => {
    const first = await open();
    first.fill();
    const hold = gate();
    first.world.holdWrites = hold.wait;
    const creating = first.form().create();
    await tick();
    first.editor.stop();
    const second = await open(first.world);
    assert.equal(second.status(), "creating");
    hold.open();
    await creating;
    await settled();
    assert.equal(second.bio(), "typed before creating");
    assert.equal(first.world.creates.length, 1);
  });

  test("leaving before the request has left withdraws it, and keeps the text for the same account", async () => {
    const t = await open();
    t.fill();
    const creating = t.form().create();
    t.editor.stop();
    await creating;
    await settled();
    assert.equal(t.world.creates.length, 0, "nothing was sent");
    // The input stays on record, never lost silently: the next editor for A gets it back.
    assert.equal(t.world.creations.get(ATHLETE_A)?.outcome?.status, "cancelled");
    const again = await open(t.world);
    assert.equal(again.form().entered.bio, "typed before creating");
    assert.deepEqual(again.form().problem, { kind: "not-sent" }, "the athlete is told nothing was sent");
    again.editor.stop();
  });
});

describe("withdrawn creates (independent review)", () => {
  test("a withdrawn retry never hides an earlier attempt whose outcome is unknown", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "delay";
    await t.form().create();
    await settled();
    assert.equal(t.form().problem?.kind, "not-confirmed");
    // A retries and leaves before the request goes out.
    const retry = t.form().create();
    t.editor.stop();
    await retry;
    await settled();
    assert.equal(t.world.creates.length, 0);
    const again = await open(t.world);
    assert.equal(again.form().problem?.kind, "not-confirmed", "the first may still land: not 'not sent'");
    assert.equal(again.form().entered.bio, "typed before creating");
    again.editor.stop();
  });

  test("a create withdrawn by a switch shows nothing of A to B; A's typed input is dropped with it (B1)", async () => {
    const world = newcomer();
    world.rows.delete(ATHLETE_B);
    const t = await open(world);
    t.fill();
    const creating = t.form().create();
    world.signInAs(ATHLETE_B);
    await creating;
    await settled();
    assert.equal(world.creates.length, 0);
    const forB = t.editor.view();
    assert.ok(!shows(forB, "typed before creating"));
    assert.ok(!shows(forB, "not-sent"));
    assert.equal(world.creations.get(ATHLETE_A), undefined, "no record of A's input is left in the tab");
    world.signInAs(ATHLETE_A);
    await settled();
    assert.deepEqual(t.form().entered, {}, "B was verified in between: A's input is gone, not kept for A");
    assert.equal(t.form().problem, null, "and no message about it could tell B anything");
    t.editor.stop();
  });

  test("a create aborted after it left is unknown, never not-sent", async () => {
    const world = newcomer();
    const real = world.backend.signIn;
    let left = 0;
    world.backend.signIn = async () => {
      const who = await real();
      return who && {
        ...who,
        rpc(name, args, signal) {
          if (name !== "create_profile_draft") return who.rpc(name, args, signal);
          // It has left: the server may store it. Then the answer never comes, until aborted.
          left += 1;
          return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
        },
      };
    };
    const t = await open(world);
    t.fill();
    const creating = t.form().create();
    await settled();
    assert.equal(left, 1, "the request left");
    t.editor.stop();
    await creating;
    await settled();
    const record = world.creations.get(ATHLETE_A);
    assert.equal(record?.outcome?.status, "unknown", "aborted after leaving: unknown, not cancelled");
    assert.equal(record?.unconfirmed, true);
    const again = await open(world);
    assert.equal(again.form().problem?.kind, "not-confirmed");
    again.editor.stop();
  });
});

describe("failures", () => {
  test("refusals keep the input and can be tried again", async () => {
    for (const [code, kind] of [["23505", "username-taken"], ["PGRST202", "not-available"], ["42501", "not-eligible"]]) {
      const t = await open();
      t.fill();
      t.world.createFault = code;
      await t.form().create();
      assert.equal(t.form().problem?.kind, kind);
      assert.equal(t.form().entered.bio, "typed before creating");
      await t.form().create();
      await settled();
      assert.equal(t.status(), "ready", code);
    }
  });

  test("invalid input and an unreachable server send nothing", async () => {
    const t = await open();
    t.form().edit({ slug: "NO SPACES ALLOWED" });
    await t.form().create();
    assert.equal(t.form().problem?.kind, "invalid");
    t.fill();
    t.world.offline = true;
    await t.form().create();
    assert.equal(t.form().problem?.kind, "offline");
    assert.equal(t.world.creates.length, 0);
  });

  test("not invited cannot create", async () => {
    const world = newcomer();
    world.participation = "not_invited";
    const t = await open(world);
    assert.deepEqual([t.form().canCreate, t.form().participation], [false, "not_invited"]);
  });
});

describe("unknown outcomes", () => {
  test("the answer was lost but the draft is there: it opens, without a second create", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "lose-answer";
    await t.form().create();
    await settled();
    assert.equal(t.bio(), "typed before creating");
    assert.equal(t.world.creates.length, 1);
    assert.equal(t.world.creations.size, 0);
  });

  test("nothing is there: nothing is resent, and the athlete may create again", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "delay";
    await t.form().create();
    await settled();
    assert.equal(t.form().problem?.kind, "not-confirmed");
    assert.equal(t.world.creates.length, 0);
    await t.form().create();
    await settled();
    assert.equal(t.bio(), "typed before creating");
    t.world.arrive?.();
    assert.equal(t.world.rows.get(ATHLETE_A)?.bio, "typed before creating");
    assert.equal(t.world.rows.get(ATHLETE_A)?.revision, 1);
  });

  test("the first lands late after the text changed: a conflict that keeps the new text", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "delay";
    await t.form().create();
    t.form().edit({ bio: "changed since" });
    t.world.arrive?.();
    await t.form().create();
    await settled();
    assert.equal(t.status(), "draft-exists");
    assert.equal(entered(t.editor.view())?.bio, "changed since");
    const view = t.editor.view();
    if (view.status === "draft-exists") view.open();
    await settled();
    assert.equal(t.bio(), "typed before creating");
  });

  test("the read-back fails too: only reading is offered", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "lose-answer";
    const draftRow = t.world.backend.signIn;
    let failReads = true;
    t.world.backend.signIn = async () => {
      const who = await draftRow();
      return who && {
        ...who,
        draftRow: (columns) => (failReads ? Promise.reject(new Error("down")) : who.draftRow(columns)),
      };
    };
    await t.form().create();
    assert.equal(t.status(), "create-unconfirmed");
    failReads = false;
    const view = t.editor.view();
    if (view.status === "create-unconfirmed") await view.check();
    await settled();
    assert.equal(t.bio(), "typed before creating");
    assert.equal(t.world.creates.length, 1);
  });

  test("a remount after an unknown outcome restores the input and says so", async () => {
    const first = await open();
    first.fill();
    first.world.createFault = "delay";
    await first.form().create();
    first.editor.stop();
    const second = await open(first.world);
    assert.equal(second.form().problem?.kind, "not-confirmed");
    assert.equal(second.form().entered.bio, "typed before creating");
    assert.equal(first.world.creates.length, 0);
  });
});

describe("accounts", () => {
  test("another account sees none of the input, and old actions send nothing", async () => {
    const t = await open();
    t.world.rows.delete(ATHLETE_B);
    t.fill();
    const old = t.form();
    t.views.length = 0;
    t.world.signInAs(ATHLETE_B);
    await old.create();
    old.edit({ bio: "typed by B into A's form" });
    await settled();
    assert.deepEqual(t.form().entered, {});
    await old.create();
    assert.ok(t.views.every((view) => !shows(view, "typed before creating")));
    assert.equal(t.world.creates.length, 0);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.deepEqual(t.form().entered, {}, "B was verified in between: A's input was dropped (B1)");
  });

  test("signing out keeps the input for the same athlete", async () => {
    const t = await open();
    t.fill();
    t.world.signInAs(null);
    const view = t.editor.view();
    assert.equal(view.status, "signed-out");
    assert.equal(view.status === "signed-out" && view.keepingChanges, false);
    assert.ok(!shows(view, "typed before creating"));
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.form().entered.bio, "typed before creating");
  });

  test("a switch before the request leaves is never written to the other account", async () => {
    for (const reported of [true, false]) {
      const t = await open();
      t.world.rows.delete(ATHLETE_B);
      t.fill();
      // Reported: after the athlete's token was read. Unreported: before it was.
      if (!reported) t.world.who = ATHLETE_B;
      const creating = t.form().create();
      if (reported) t.world.signInAs(ATHLETE_B);
      await creating;
      await settled();
      assert.equal(t.world.creates.length, 0);
      assert.ok(!shows(t.editor.view(), "typed before creating"), String(reported));
    }
  });

  test("a token already read is used for its own account only", async () => {
    const t = await open();
    t.fill();
    const creating = t.form().create();
    t.world.who = ATHLETE_B;
    await creating;
    await settled();
    assert.deepEqual(t.world.creates.map((create) => create.userId), [ATHLETE_A]);
  });

  test("a sign-out found by creating hides the form until the sign-in checks out", async () => {
    const t = await open();
    t.fill();
    t.world.who = null;
    await t.form().create();
    assert.equal(t.status(), "signed-out");
    t.world.who = ATHLETE_A;
    const view = t.editor.view();
    if (view.status === "signed-out") await view.recheck();
    await settled();
    assert.equal(t.form().entered.bio, "typed before creating");
    assert.equal(t.world.creates.length, 0);
  });

  test("an answer arriving after a switch changes nothing for the new account", async () => {
    const t = await open();
    t.fill();
    const hold = gate();
    t.world.holdWrites = hold.wait;
    const creating = t.form().create();
    await tick();
    t.world.signInAs(ATHLETE_B);
    await settled();
    t.views.length = 0;
    hold.open();
    await creating;
    await settled();
    assert.equal(t.bio(), "bio of B");
    assert.ok(t.views.every((view) => !shows(view, "typed before creating")));
  });
});

/** The findings of the independent review, one sequence each. */
describe("review findings", () => {
  const form = (view: DraftView) => {
    assert.equal(view.status, "no-draft");
    return view as NoDraft;
  };

  test("leaving or switching after the sign-in was read, just before the request, sends nothing", async () => {
    for (let hops = 0; hops < 12; hops += 1) {
      for (const leave of ["stop", "switch"]) {
        const t = await open();
        // Counted as the request is made, not when the database gets to it.
        let requests = 0;
        const signIn = t.world.backend.signIn;
        t.world.backend.signIn = async () => {
          const who = await signIn();
          return who && {
            ...who,
            rpc: (name, args) => {
              if (name === "create_profile_draft") requests += 1;
              return who.rpc(name, args);
            },
          };
        };
        t.fill();
        const creating = t.form().create();
        for (let i = 0; i < hops; i += 1) await Promise.resolve();
        const before = requests;
        if (leave === "stop") t.editor.stop();
        else t.world.signInAs(ATHLETE_B);
        await creating;
        await settled();
        assert.equal(requests, before, `${leave} after ${hops}`);
      }
    }
  });

  test("a late first create does not take newer text with it on the next load", async () => {
    const t = await open();
    t.fill();
    t.world.createFault = "delay";
    await t.form().create();
    t.form().edit({ bio: "second" });
    t.world.signInAs(null);
    t.world.arrive?.();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.status(), "draft-exists");
    assert.equal(entered(t.editor.view())?.bio, "second");
  });

  test("an editor that joins another's create keeps its own different text", async () => {
    for (const lose of [false, true]) {
      const world = newcomer();
      const first = await open(world);
      const second = await open(world);
      first.form().edit({ slug: "new-athlete", bio: "from the first" });
      second.form().edit({ slug: "new-athlete", bio: "from the second" });
      if (lose) world.createFault = "lose-answer";
      const hold = gate();
      world.holdWrites = hold.wait;
      const one = first.form().create();
      const two = second.form().create();
      hold.open();
      await Promise.all([one, two]);
      await settled();
      assert.equal(world.creates.length, 1);
      assert.equal(first.status(), "ready");
      assert.equal(second.status(), "draft-exists");
      assert.equal(entered(second.editor.view())?.bio, "from the second");
    }
  });

  test("a remount during a create shows no text until the sign-in is checked after the wait, then keeps it through a refusal", async () => {
    const first = await open();
    first.fill();
    const hold = gate();
    first.world.holdWrites = hold.wait;
    first.world.createFault = "23505";
    const creating = first.form().create();
    await tick();
    first.editor.stop();
    const second = await open(first.world);
    assert.equal(second.status(), "creating");
    assert.ok(!shows(second.editor.view(), "typed before creating"), "not shown before the account is confirmed");
    hold.open();
    await creating;
    await settled();
    assert.equal(second.form().problem?.kind, "username-taken");
    assert.equal(second.form().entered.bio, "typed before creating");
  });

  test("a retry that writes nothing leaves the earlier create unconfirmed", async () => {
    const first = await open();
    first.fill();
    first.world.createFault = "delay";
    await first.form().create();
    first.world.createFault = "23505";
    await first.form().create();
    first.editor.stop();
    const second = await open(first.world);
    assert.equal(second.form().problem?.kind, "not-confirmed");
    assert.equal(second.form().entered.bio, "typed before creating");
  });

  test("actions kept from an earlier state do nothing", async () => {
    const t = await open();
    t.fill();
    const before = t.form();
    t.world.createFault = "delay";
    await before.create();
    await before.create();
    before.edit({ bio: "from an old screen" });
    assert.equal(t.world.creates.length, 0);
    assert.equal(t.form().entered.bio, "typed before creating");
  });

  test("an old form recheck cannot reload over a draft opened since", async () => {
    const t = await open();
    t.fill();
    t.world.who = null;
    await t.form().create();
    const view = t.editor.view();
    assert.equal(view.status, "signed-out");
    const signIn = t.world.backend.signIn;
    const slow = gate();
    t.world.who = ATHLETE_A;
    t.world.backend.signIn = async () => {
      const captured = await signIn();
      await slow.wait;
      return captured;
    };
    const older = view.status === "signed-out" ? view.recheck() : Promise.resolve();
    t.world.backend.signIn = signIn;
    t.editor.reload();
    await settled();
    await form(t.editor.view()).create();
    const draft = t.editor.view();
    assert.equal(draft.status, "ready");
    if (draft.status === "ready") draft.edit({ bio: "unsaved in the new draft" });
    slow.open();
    await older;
    await settled();
    assert.equal(t.bio(), "unsaved in the new draft");
  });

  test("a slow read does not forget a create that is still out", async () => {
    const world = newcomer();
    const first = await open(world);
    first.fill();
    world.createFault = "delay";
    await first.form().create();
    const other = await open(world);
    const hold = gate();
    world.holdWrites = hold.wait;
    const again = first.form().create();
    world.rows.set(ATHLETE_A, { ...world.rows.get(ATHLETE_B)!, draft_id: "00000000-0000-4000-a000-000000000e15" });
    other.editor.reload();
    await settled();
    assert.equal(world.creations.get(ATHLETE_A)?.running != null, true);
    hold.open();
    await again;
  });
});

describe("second review findings", () => {
  test("an answer that arrives before a remount looks still reaches it, with the input", async () => {
    for (const code of ["23505", "exists"]) {
      const first = await open();
      first.fill();
      const hold = gate();
      first.world.holdWrites = hold.wait;
      if (code !== "exists") first.world.createFault = code;
      const creating = first.form().create();
      await tick();
      first.editor.stop();
      const editor = createDraftEditor(
        { backend: first.world.backend, auth: first.world.auth, autosave: still, creations: first.world.creations },
        () => {}
      );
      // Answered before the new editor's load has started.
      if (code === "exists") first.world.rows.set(ATHLETE_A, { ...first.world.rows.get(ATHLETE_B)!, draft_id: "00000000-0000-4000-a000-0000000000c7" });
      hold.open();
      await creating;
      await settled();
      const view = editor.view();
      assert.equal(view.status, code === "exists" ? "draft-exists" : "no-draft");
      assert.equal(entered(view)?.bio, "typed before creating");
      if (view.status === "no-draft") assert.equal(view.problem?.kind, "username-taken");
      editor.stop();
    }
  });

  test("a number that is not finite is never taken as stored", async () => {
    const world = newcomer();
    const t = await open(world);
    t.form().edit({ slug: "new-athlete", height_in: Number.NaN });
    await t.form().create();
    assert.equal(t.form().problem?.kind, "invalid");
    const other = await open(world);
    other.form().edit({ slug: "new-athlete" });
    await other.form().create();
    t.world.signInAs(null);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.status(), "draft-exists");
  });

  test("a token rejected during the eligibility lookup does not leave the form open", async () => {
    const t = await open();
    t.fill();
    const signIn = t.world.backend.signIn;
    t.world.backend.signIn = async () => {
      const who = await signIn();
      return who && {
        ...who,
        rpc: async () => ({ data: null, error: { code: "PGRST303" }, status: 401 }),
      };
    };
    t.editor.reload();
    await settled();
    assert.equal(t.status(), "signed-out");
    assert.ok(!shows(t.editor.view(), "typed before creating"));
  });

  test("opening the existing draft does not take another editor's input back", async () => {
    const world = newcomer();
    const a = await open(world);
    a.fill();
    const read = gate();
    world.holdReads = read.wait;
    a.editor.reload();
    await tick();
    const b = await (async () => {
      world.holdReads = null;
      const made = await open(world);
      made.form().edit({ slug: "new-athlete", bio: "from B" });
      return made;
    })();
    const write = gate();
    world.holdWrites = write.wait;
    const creating = b.form().create();
    world.rows.set(ATHLETE_A, { ...world.rows.get(ATHLETE_B)!, draft_id: "00000000-0000-4000-a000-0000000000c7", bio: "from elsewhere" });
    read.open();
    await settled();
    const view = a.editor.view();
    assert.equal(view.status, "draft-exists");
    if (view.status === "draft-exists") view.open();
    await settled();
    write.open();
    await creating;
    await settled();
    assert.equal(a.bio(), "from elsewhere");
  });
});

describe("third review findings", () => {
  test("reload cannot lift a block, even when the check then fails", async () => {
    for (const found of ["another account", "nobody"]) {
      const t = await open();
      t.fill();
      t.world.who = found === "nobody" ? null : ATHLETE_B;
      await t.form().create();
      const hiddenAs = t.status();
      t.world.offline = true;
      t.views.length = 0;
      t.editor.reload();
      await settled();
      assert.equal(t.status(), hiddenAs, found);
      assert.ok(t.views.every((view) => !shows(view, "typed before creating")));
      t.world.offline = false;
      t.world.who = ATHLETE_A;
      t.editor.reload();
      await settled();
      // Nobody (a sign-out or a blip): kept for A. Another account verified: dropped (B1).
      assert.equal(t.form().entered.bio, found === "nobody" ? "typed before creating" : undefined, found);
    }
  });

  test("a definite refusal is not later called unconfirmed, unless an earlier attempt still is", async () => {
    for (const earlier of [false, true]) {
      const t = await open();
      t.fill();
      if (earlier) {
        t.world.createFault = "delay";
        await t.form().create();
      }
      t.world.createFault = "23505";
      await t.form().create();
      assert.equal(t.form().problem?.kind, "username-taken");
      t.world.offline = true;
      t.editor.reload();
      await settled();
      assert.equal(t.status(), earlier ? "create-unconfirmed" : "unavailable");
    }
  });
});

describe("third review findings", () => {
  /** A backend whose create waits, like the library does for an access token, and records its signal. */
  function slowCreates(world: ReturnType<typeof newcomer>) {
    const real = world.backend;
    const token = gate();
    const signals: (AbortSignal | undefined)[] = [];
    const left: string[] = [];
    world.backend = {
      async signIn() {
        const who = await real.signIn();
        if (!who) return who;
        return {
          ...who,
          async rpc(name, args, signal) {
            if (name === "create_profile_draft") {
              signals.push(signal);
              await token.wait;
              if (signal?.aborted) throw new Error("aborted before it left");
              left.push(name);
            }
            return who.rpc(name, args, signal);
          },
        };
      },
    };
    return { token, signals, left };
  }

  test("another account's input is never shown on a remount, whatever the last report said", async () => {
    const first = await open();
    first.fill("a-slug");
    const hold = gate();
    first.world.holdWrites = hold.wait;
    const creating = first.form().create();
    await tick();
    first.editor.stop();
    // The browser holds B's session, but the last report to this editor still says A. (One sign-in source per tab,
    // round 10: the tab's own source reports A, then B signs in without a report reaching the editor.)
    const seen: DraftView[] = [];
    const editor = createDraftEditor(
      { backend: first.world.backend, auth: first.world.auth, autosave: still, creations: first.world.creations },
      (view) => seen.push(view)
    );
    await Promise.resolve();
    first.world.who = ATHLETE_B;
    await settled();
    for (const view of [...seen, editor.view()]) assert.ok(!shows(view, "typed before creating"), "while the create is out");
    hold.open();
    await creating;
    await settled();
    for (const view of [...seen, editor.view()]) assert.ok(!shows(view, "typed before creating"), "after it answers");
    // B was VERIFIED by the new editor's check: A's record, and the input it held, are gone from the tab (B1).
    assert.equal(first.world.creations.get(ATHLETE_A), undefined, "nothing of A's input is kept once B is verified");
    editor.stop();
    // Control: once A is signed in again, the same record gives A the text.
    first.world.who = ATHLETE_A;
    const control = createDraftEditor(
      { backend: first.world.backend, auth: first.world.auth, autosave: still, creations: first.world.creations },
      () => {}
    );
    await settled();
    // The create had left before the switch, so the database may have stored it: if it did, A reads it back as a stored draft.
    const stored = first.world.rows.get(ATHLETE_A);
    assert.equal(shows(control.view(), "typed before creating"), stored !== undefined && stored.bio === "typed before creating", "only what is stored comes back");
    control.stop();
  });

  test("a create withdrawn while the library waits for its token never leaves", async () => {
    const world = newcomer();
    const slow = slowCreates(world);
    const t = await open(world);
    t.fill();
    const creating = t.form().create();
    await tick();
    assert.equal(slow.signals.length, 1);
    assert.equal(slow.signals[0]?.aborted, false);
    t.editor.stop();
    assert.equal(slow.signals[0]?.aborted, true, "stopping the editor withdraws the request");
    slow.token.open();
    await creating;
    await settled();
    assert.deepEqual(slow.left, []);
    assert.equal(world.creates.length, 0);
    assert.equal(world.rows.has(ATHLETE_A), false);
  });

  test("a switch of account withdraws it too", async () => {
    const world = newcomer();
    const slow = slowCreates(world);
    const t = await open(world);
    t.fill();
    const creating = t.form().create();
    await tick();
    world.signInAs(ATHLETE_B);
    await tick();
    assert.equal(slow.signals[0]?.aborted, true);
    slow.token.open();
    await creating;
    await settled();
    assert.equal(world.creates.filter((c) => c.userId === ATHLETE_A).length, 0);
    t.editor.stop();
  });

  test("a create whose answer never came is stopped, so a late copy cannot leave behind the retry", async () => {
    const world = newcomer();
    const slow = slowCreates(world);
    world.createFault = "delay";
    const t = await open(world);
    t.fill();
    slow.token.open();
    await t.form().create();
    await settled();
    assert.equal(slow.signals[0]?.aborted, true, "an unknown outcome stops the request that produced it");
    assert.equal(t.form().problem?.kind, "not-confirmed");
    t.editor.stop();
  });

  test("an older read cannot take a newer create's input and answer", async () => {
    const world = newcomer();
    const real = world.backend;
    const pause = gate();
    let pausing = false;
    world.backend = {
      async signIn() {
        const who = await real.signIn();
        if (!who) return who;
        return {
          ...who,
          async rpc(name, args, signal) {
            if (name === "participation_status" && pausing) {
              pausing = false;
              await pause.wait;
            }
            return who.rpc(name, args, signal);
          },
        };
      },
    };
    // Editor 1 reloads, reads "no draft" and stops at the eligibility lookup.
    const one = await open(world);
    // It has input of its own, so its read would normally take the record when it finishes.
    (one.editor.view() as NoDraft).edit({ slug: "one", bio: "editor one input" });
    pausing = true;
    one.editor.reload();
    await settled();
    // Editor 2 submits other input, goes away, and the create is refused.
    const two = createDraftEditor(
      { backend: world.backend, auth: world.auth, autosave: still, creations: world.creations },
      () => {}
    );
    await settled();
    const form = two.view() as NoDraft;
    assert.equal(form.status, "no-draft");
    form.edit({ slug: "two", bio: "editor two input" });
    const hold = gate();
    world.holdWrites = hold.wait;
    world.createFault = "23505";
    const creating = form.create();
    await tick();
    two.stop();
    hold.open();
    await creating;
    await settled();
    assert.equal(world.creations.get(ATHLETE_A)?.entered.bio, "editor two input");
    // Editor 1 resumes. It must not consume what editor 2 left.
    pause.open();
    await settled();
    const record = world.creations.get(ATHLETE_A);
    assert.equal(record?.entered.bio, "editor two input", "the input is still on record");
    assert.equal(record?.outcome?.status, "username-taken", "and so is the answer");
    const three = createDraftEditor(
      { backend: world.backend, auth: world.auth, autosave: still, creations: world.creations },
      () => {}
    );
    await settled();
    const view = three.view();
    assert.equal(entered(view)?.bio, "editor two input");
    if (view.status === "no-draft") assert.equal(view.problem?.kind, "username-taken");
    three.stop();
    one.editor.stop();
  });
  test("the sign-in switching during the wait is still caught before any text shows", async () => {
    const first = await open();
    first.fill();
    const hold = gate();
    first.world.holdWrites = hold.wait;
    const creating = first.form().create();
    await tick();
    first.editor.stop();
    const seen: DraftView[] = [];
    const editor = createDraftEditor(
      { backend: first.world.backend, auth: first.world.auth, autosave: still, creations: first.world.creations },
      (view) => seen.push(view)
    );
    await settled();
    // B signs in after the editor started waiting and before any report of it.
    first.world.who = ATHLETE_B;
    hold.open();
    await creating;
    await settled();
    for (const view of [...seen, editor.view()]) assert.ok(!shows(view, "typed before creating"));
    editor.stop();
  });

  test("an editor with its own text neither takes nor deletes a record another editor left", async () => {
    const world = newcomer();
    const one = await open(world);
    one.fill("one");
    (one.editor.view() as NoDraft).edit({ bio: "editor one text" });
    const two = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    const form = two.view() as NoDraft;
    form.edit({ slug: "two", bio: "editor two text" });
    const hold = gate();
    world.holdWrites = hold.wait;
    world.createFault = "23505";
    const creating = form.create();
    await tick();
    two.stop();
    hold.open();
    await creating;
    await settled();
    one.editor.reload();
    await settled();
    const mine = one.form();
    assert.equal(mine.entered.bio, "editor one text", "it keeps its own text");
    assert.equal(mine.problem, null, "and is not given another editor's refusal");
    assert.equal(world.creations.get(ATHLETE_A)?.entered.bio, "editor two text", "the other record is still on record");
    assert.equal(world.creations.get(ATHLETE_A)?.outcome?.status, "username-taken");
    one.editor.stop();
    const three = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(entered(three.view())?.bio, "editor two text", "a later editor can still recover it");
    three.stop();
  });

  test("no listener stays on the turn's signal after an attempt is over", async () => {
    const world = newcomer();
    const controller = new AbortController();
    let live = 0;
    const signal = controller.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, fn: EventListener, options?: unknown) => (live++, add(type, fn, options as never))) as never;
    signal.removeEventListener = ((type: string, fn: EventListener, options?: unknown) => (live--, remove(type, fn, options as never))) as never;
    for (let i = 0; i < 4; i++) {
      world.createFault = "23505";
      await startCreation(world.creations, world.backend, ATHLETE_A, { slug: "x" }, () => true, signal);
      assert.equal(live, 0, "attempt " + (i + 1));
    }
  });

  test("the account is checked once more right before a draft is shown, so a late report cannot expose it", async () => {
    const world = draftWorld();
    const held = gate();
    world.holdReads = held.wait;
    const seen: DraftView[] = [];
    const editor = createDraftEditor(
      { backend: world.backend, auth: world.auth, autosave: still, creations: world.creations },
      (view) => seen.push(view)
    );
    await settled();
    // B signs in while A's read is out, and nobody has reported it yet.
    world.who = ATHLETE_B;
    held.open();
    await settled();
    for (const view of [...seen, editor.view()]) assert.ok(!shows(view, "bio of A"), "A's draft is not shown");
    assert.equal(editor.view().status, "account-changed");
    editor.stop();
  });

  test("joining another editor's create does not take its text or its answer", async () => {
    const world = newcomer();
    const one = await open(world);
    const form1 = one.form();
    form1.edit({ slug: "one", bio: "text from one" });
    const two = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    const form2 = two.view() as NoDraft;
    form2.edit({ slug: "two", bio: "text from two" });
    const hold = gate();
    world.holdWrites = hold.wait;
    world.createFault = "23505";
    const first = form1.create();
    await tick();
    const second = form2.create();
    await tick();
    one.editor.stop();
    hold.open();
    await first;
    await second;
    await settled();
    const record = world.creations.get(ATHLETE_A);
    assert.equal(record?.entered.bio, "text from one", "the submitting editor's text is still on record");
    assert.equal(record?.outcome?.status, "username-taken", "and so is its answer");
    const three = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(entered(three.view())?.bio, "text from one");
    three.stop();
    two.stop();
  });

  test("opening an existing draft does not delete another editor's newer record", async () => {
    const world = newcomer();
    const one = await open(world);
    one.fill();
    const two = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    const form2 = two.view() as NoDraft;
    form2.edit({ slug: "two", bio: "text from two" });
    // A draft appears. Editor 1 reloads into "a draft is already there".
    world.rows.set(ATHLETE_A, { ...world.rows.get(ATHLETE_B)!, draft_id: "00000000-0000-4000-a000-0000000000a9" });
    one.editor.reload();
    await settled();
    const exists = one.editor.view();
    assert.equal(exists.status, "draft-exists");
    // Editor 2 submits from its still-open form, goes away, and leaves an answer and its text.
    const hold = gate();
    world.holdWrites = hold.wait;
    const sending = form2.create();
    await tick();
    two.stop();
    hold.open();
    await sending;
    await settled();
    assert.equal(world.creations.get(ATHLETE_A)?.entered.bio, "text from two");
    if (exists.status === "draft-exists") exists.open();
    await settled();
    assert.equal(world.creations.get(ATHLETE_A)?.entered.bio, "text from two", "opening the draft leaves it");
    const three = createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, () => {});
    await settled();
    assert.equal(entered(three.view())?.bio, "text from two", "a later editor can still recover it");
    three.stop();
    one.editor.stop();
  });

  test("a refusal does not bring A's text back to a browser that is now B's", async () => {
    const world = newcomer();
    const one = await open(world);
    one.fill();
    const hold = gate();
    world.holdWrites = hold.wait;
    world.createFault = "23505";
    const seen: DraftView[] = [];
    const form = one.form();
    const sending = form.create();
    await tick();
    // B signs in; the editor has not been told.
    world.who = ATHLETE_B;
    one.views.length = 0;
    hold.open();
    await sending;
    await settled();
    for (const view of [...one.views, one.editor.view(), ...seen]) assert.ok(!shows(view, "typed before creating"), "no text for B");
    one.editor.stop();
  });

  test("a reload during a create shows no text at all while it is out", async () => {
    const world = newcomer();
    const one = await open(world);
    one.fill();
    const hold = gate();
    world.holdWrites = hold.wait;
    const sending = one.form().create();
    await tick();
    world.who = ATHLETE_B;
    one.views.length = 0;
    one.editor.reload();
    await settled();
    for (const view of [...one.views, one.editor.view()]) assert.ok(!shows(view, "typed before creating"));
    hold.open();
    await sending;
    await settled();
    one.editor.stop();
  });

  test("what a check finds counts even when a reload has put something newer on screen", async () => {
    const world = newcomer();
    const real = world.backend;
    let gated: ReturnType<typeof gate> | null = null;
    world.backend = {
      async signIn() {
        if (gated) {
          const hold = gated;
          gated = null;
          await hold.wait;
        }
        return real.signIn();
      },
    };
    const t = await open(world);
    t.fill();
    world.createFault = "delay";
    await t.form().create();
    await settled();
    assert.equal(t.form().problem?.kind, "not-confirmed");
    // The retry is refused; the check that follows is held, and the browser is B's by the time it answers.
    world.createFault = "23505";
    const hold = gate();
    world.holdWrites = hold.wait;
    const retry = t.form().create();
    await tick();
    gated = gate();
    const answer = gated;
    hold.open();
    await tick();
    await tick();
    world.offline = true;
    t.editor.reload();
    await settled();
    world.offline = false;
    world.who = ATHLETE_B;
    t.views.length = 0;
    answer.open();
    await retry;
    await settled();
    for (const view of [...t.views, t.editor.view()]) assert.ok(!shows(view, "typed before creating"), "no text once the check says B");
    t.editor.stop();
  });

  test("a late check that finds B also hides a draft a reload has opened since", async () => {
    const world = newcomer();
    const real = world.backend;
    let gated: ReturnType<typeof gate> | null = null;
    world.backend = {
      async signIn() {
        if (gated) {
          const hold = gated;
          gated = null;
          await hold.wait;
        }
        return real.signIn();
      },
    };
    const t = await open(world);
    t.fill();
    world.createFault = "delay";
    await t.form().create();
    await settled();
    world.createFault = "23505";
    const hold = gate();
    world.holdWrites = hold.wait;
    const retry = t.form().create();
    await tick();
    gated = gate();
    const answer = gated;
    hold.open();
    await tick();
    await tick();
    // The first create lands, and a reload opens the stored draft as A.
    world.arrive?.();
    t.editor.reload();
    await settled();
    assert.equal(t.status(), "ready");
    // B signs in; the editor has not been told; the held check now answers.
    world.who = ATHLETE_B;
    t.views.length = 0;
    answer.open();
    await retry;
    await settled();
    assert.equal(t.status(), "account-changed");
    for (const view of [...t.views, t.editor.view()]) assert.ok(!shows(view, "typed before creating"), "A's draft is hidden");
    t.editor.stop();
  });
});
