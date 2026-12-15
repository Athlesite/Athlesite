/** Creating the first draft, through the editor host. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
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

  test("leaving before the request has left withdraws it", async () => {
    const t = await open();
    t.fill();
    const creating = t.form().create();
    t.editor.stop();
    await creating;
    await settled();
    assert.equal(t.world.creates.length, 0);
    assert.equal(t.world.creations.size, 0);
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
    assert.equal(t.form().entered.bio, "typed before creating");
  });

  test("signing out keeps the input for the same athlete", async () => {
    const t = await open();
    t.fill();
    t.world.signInAs(null);
    const view = t.editor.view();
    assert.equal(view.status, "signed-out");
    assert.equal(view.status === "signed-out" && view.keepingChanges, true);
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
