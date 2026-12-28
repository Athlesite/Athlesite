/** The autosave controller over a real draft session, with a scripted backend and clock. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createAutosave, type AutosaveOptions, type AutosaveSnapshot } from "@/lib/draft-autosave";
import {
  openDraftSession,
  type BackendResponse,
  type DraftBackend,
  type StoredDraft,
} from "@/lib/draft-client";
import type { DraftFields } from "@/lib/draft-fields";
import { createDefaultDesignSettings, serializeDesignSettings } from "@/lib/design-settings";
import { documentedStatus } from "@/test-support/data-api-statuses";

const OWNER = "3f2b8c1e-5d47-4a90-9e6b-0c1d2e3f4a5b";
const OTHER = "9d1c7b6a-1111-4222-8333-444455556666";
const DRAFT_ID = "0a0b0c0d-1111-4222-8333-944455556666";

const FIELDS: DraftFields = {
  slug: "test-athlete", first_name: "Test", last_name: "Athlete", sport: "", position: "", class_year: "",
  school_or_team: "", city: "", state: "", height_in: null, weight_lb: null, bio: "old",
  hero_photo_position_x: 0.5, hero_photo_position_y: 0, hero_photo_zoom: 1, hero_photo_path: null,
  profile_photo_path: null, highlight_links: [], recruiting_status: "undecided", recruiting_contact: "",
  recruiting_notes: "", social_instagram: "", social_twitter: "", social_tiktok: "", social_hudl: "",
  social_youtube: "", social_website: "", nil_open: false, nil_contact: "", nil_interests: "",
  design_settings: serializeDesignSettings(createDefaultDesignSettings()),
};
const DRAFT: StoredDraft = { draftId: DRAFT_ID, revision: 3, fields: FIELDS };

const ok = (data: unknown): BackendResponse => ({ data, error: null, status: 200 });
/** An error answer, at the status the Data API really gives `code` (Data API contract closure: every code used to come at 400). */
const failed = (code?: string, details?: string): BackendResponse => ({ data: null, error: { code, details }, status: documentedStatus(code) });
const row = (revision: number, changes: Partial<DraftFields> = {}) =>
  ok({ draft_id: DRAFT_ID, revision, ...FIELDS, ...changes });
const saved = (revision: number) => ok({ draft_id: DRAFT_ID, revision });

type Answer = BackendResponse | (() => Promise<BackendResponse>);
const lost: Answer = () => Promise.reject(new Error("socket closed"));

function deferred() {
  let release: (response: BackendResponse) => void = () => {};
  const promise = new Promise<BackendResponse>((resolve) => (release = resolve));
  return { answer: () => promise, release };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

function setup(script: { rpc?: Answer[]; rows?: Answer[] } = {}, options: AutosaveOptions = {}) {
  const rpc = [...(script.rpc ?? [])];
  const rows = [...(script.rows ?? [])];
  const who: { id: string | null; broken?: boolean; hold?: Promise<void> } = { id: OWNER };
  const sent: { revision: unknown; changes: unknown }[] = [];
  let reads = 0;
  const answer = (next: Answer | undefined, name: string) => {
    assert.ok(next, `unexpected call: ${name}`);
    return typeof next === "function" ? next() : Promise.resolve(next);
  };
  const backend: DraftBackend = {
    async signIn() {
      if (who.hold) await who.hold;
      if (who.broken) throw new Error("auth unreachable");
      const userId = who.id;
      if (userId === null) return null;
      return {
        userId,
        rpc: (name, args) => {
          if (name === "save_profile_draft") sent.push({ revision: args?.p_expected_revision, changes: args?.p_changes });
          return answer(rpc.shift(), name);
        },
        draftRow: () => ((reads += 1), answer(rows.shift(), "draftRow")),
      };
    },
  };

  let now = 0;
  let timers: { at: number; run: () => void; id: number }[] = [];
  let ids = 0;
  const clock = {
    set: (run: () => void, ms: number) => (timers.push({ at: now + ms, run, id: (ids += 1) }), ids),
    clear: (handle: unknown) => void (timers = timers.filter((timer) => timer.id !== handle)),
  };
  async function advance(ms: number) {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      timers = timers.filter((timer) => timer.id !== next.id);
      now = next.at;
      next.run();
      await settled();
    }
    now = until;
    await settled();
  }

  const session = openDraftSession(backend, OWNER, DRAFT);
  const seen: AutosaveSnapshot[] = [];
  const autosave = createAutosave(session, OWNER, {
    pauseMs: 1000, maxWaitMs: 5000, recheckMs: [0, 2000], timers: clock, onChange: (s) => seen.push(s), ...options,
  });
  return { autosave, session, advance, sent, who, seen, reads: () => reads, timers: () => timers.length };
}

describe("when a save begins", () => {
  test("after a pause, once, with the latest text", async () => {
    const t = setup({ rpc: [saved(4)] });
    for (const bio of ["n", "ne", "new"]) {
      t.autosave.edit({ bio });
      await t.advance(999);
    }
    assert.equal(t.sent.length, 0);
    assert.equal(t.autosave.snapshot().phase, "unsaved");
    await t.advance(1);
    assert.deepEqual(t.sent, [{ revision: 3, changes: { bio: "new" } }]);
    assert.equal(t.autosave.snapshot().phase, "saved");
    assert.equal(t.timers(), 0);
  });

  test("typing that never pauses is still saved after the longest wait", async () => {
    const t = setup({ rpc: [saved(4)] });
    for (let i = 1; i <= 10; i += 1) {
      t.autosave.edit({ bio: "x".repeat(i) });
      await t.advance(500);
    }
    assert.equal(t.sent.length, 1);
    assert.deepEqual(t.sent[0].changes, { bio: "x".repeat(10) });
  });

  test("only one at a time; later edits follow with the new revision", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer, saved(5)] });
    t.autosave.edit({ bio: "one" });
    await t.advance(1000);
    t.autosave.edit({ bio: "two" });
    t.autosave.edit({ city: "Here" });
    await t.advance(20_000);
    assert.equal(t.sent.length, 1);
    assert.equal(t.autosave.snapshot().phase, "saving");
    assert.deepEqual(t.autosave.snapshot().unsaved.city, "Here");
    first.release(saved(4));
    await settled();
    await t.advance(1000);
    assert.deepEqual(t.sent[1], { revision: 4, changes: { city: "Here", bio: "two" } });
    assert.equal(t.autosave.snapshot().phase, "saved");
  });

  test("changing a value back before the pause sends nothing", async () => {
    const t = setup();
    t.autosave.edit({ bio: "typo" });
    t.autosave.edit({ bio: "old" });
    await t.advance(20_000);
    assert.equal(t.sent.length, 0);
    assert.equal(t.autosave.snapshot().phase, "saved");
  });
});

describe("unknown outcomes", () => {
  test("read back, found, and only then are later edits sent", async () => {
    const t = setup({ rpc: [lost, saved(5)], rows: [row(4, { bio: "mine" })] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    assert.equal(t.reads(), 1);
    assert.equal(t.autosave.snapshot().phase, "saved");
    t.autosave.edit({ city: "Here" });
    await t.advance(1000);
    assert.deepEqual(t.sent[1], { revision: 4, changes: { city: "Here" } });
  });

  test("not found: blocked until the athlete asks, however much they type", async () => {
    const t = setup({ rpc: [lost, saved(4)], rows: [row(3)] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    assert.deepEqual([t.autosave.snapshot().phase, t.autosave.snapshot().blocked], ["blocked", "not-confirmed"]);
    t.autosave.edit({ city: "Here" });
    await t.advance(60_000);
    await t.autosave.flush();
    assert.equal(t.sent.length, 1, "nothing was resent");
    await t.autosave.retry();
    assert.deepEqual(t.sent[1], { revision: 3, changes: { city: "Here", bio: "mine" } });
    assert.equal(t.autosave.snapshot().phase, "saved");
  });

  test("changed back after a lost save: not called saved until a save takes the revision", async () => {
    const t = setup({ rpc: [lost, saved(4)], rows: [row(3)] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.edit({ bio: "old" });
    assert.equal(t.autosave.snapshot().blocked, "not-confirmed");
    assert.deepEqual(t.autosave.snapshot().unsaved, { bio: "old" });
    await t.autosave.retry();
    assert.deepEqual(t.sent[1], { revision: 3, changes: { bio: "old" } });
    assert.equal(t.autosave.snapshot().phase, "saved");
  });

  test("reads are repeated, then wait to be asked; nothing is sent", async () => {
    const t = setup({ rpc: [lost], rows: [lost, lost, row(4, { bio: "mine" })] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    await t.advance(60_000);
    assert.equal(t.reads(), 2);
    assert.equal(t.autosave.snapshot().phase, "uncertain");
    t.autosave.edit({ city: "Here" });
    assert.equal(t.sent.length, 1);
    await t.autosave.retry();
    assert.equal(t.reads(), 3);
    assert.equal(t.autosave.snapshot().phase, "unsaved");
  });
});

describe("stopping", () => {
  test("a conflict keeps the text and sends no more", async () => {
    const t = setup({ rpc: [failed("PT409")] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.edit({ city: "Here" });
    await t.advance(60_000);
    await t.autosave.retry();
    const shown = t.autosave.snapshot();
    assert.equal(shown.phase, "conflict");
    assert.deepEqual(shown.unsaved, { city: "Here", bio: "mine" });
    assert.equal(t.sent.length, 1);
  });

  test("not invited and revoked block with the reason", async () => {
    for (const participation of ["not_invited", "revoked"]) {
      const t = setup({ rpc: [failed("42501"), ok(participation)] });
      t.autosave.edit({ bio: "mine" });
      await t.advance(1000);
      t.autosave.edit({ bio: "more" });
      await t.advance(60_000);
      const shown = t.autosave.snapshot();
      assert.deepEqual([shown.phase, shown.blocked, shown.participation], ["blocked", "not-eligible", participation]);
      assert.equal(t.sent.length, 1);
    }
  });

  test("offline sends nothing and resumes when asked", async () => {
    const t = setup({ rpc: [saved(4)] });
    t.who.broken = true;
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    assert.equal(t.autosave.snapshot().blocked, "offline");
    await t.advance(60_000);
    t.who.broken = false;
    await t.autosave.retry();
    assert.equal(t.autosave.snapshot().phase, "saved");
    assert.equal(t.sent.length, 1);
  });

  test("a refused field is shown, and the rest is still saved", async () => {
    const t = setup({ rpc: [failed("23514", "bio:too-long"), saved(4)] });
    t.autosave.edit({ bio: "mine", city: "Here" });
    await t.advance(1000);
    await t.advance(1000);
    const shown = t.autosave.snapshot();
    assert.equal(shown.phase, "invalid");
    assert.deepEqual(shown.held, { bio: "mine" });
    assert.deepEqual(shown.problems, [{ field: "bio", code: "too-long" }]);
    assert.deepEqual(t.sent[1].changes, { city: "Here" });
  });

  test("malformed input is never called saved, until a later value answers it", async () => {
    for (const bad of [{ design_settings: null }, "nonsense" as unknown as Record<string, unknown>]) {
      const t = setup({ rpc: [saved(4)] });
      t.autosave.edit(bad);
      assert.equal(t.autosave.snapshot().phase, "invalid");
      assert.equal(t.autosave.snapshot().problems.length, 1);
      t.autosave.edit({ design_settings: { intro: false } });
      await t.advance(1000);
      assert.deepEqual([t.autosave.snapshot().phase, t.autosave.snapshot().problems], ["saved", []]);
    }
  });

  test("an unreadable layout still holds back the look change that came with it", async () => {
    const look = "editorial";
    assert.notEqual(createDefaultDesignSettings().look, look);
    const alone = setup();
    alone.autosave.edit({ design_settings: { look } });
    assert.equal(alone.autosave.snapshot().phase, "unsaved");
    const t = setup();
    t.autosave.edit({ design_settings: { look, layout: null } });
    await t.advance(20_000);
    const shown = t.autosave.snapshot();
    assert.deepEqual(shown.held, { design_settings: { look } });
    assert.equal(shown.phase, "invalid");
    assert.equal(t.sent.length, 0);
  });

  test("malformed design input is reported and leaves held controls alone", async () => {
    const t = setup();
    t.autosave.edit({ design_settings: { intro: "unfinished", layout: { cover: "none-such" } } });
    for (const bad of ["x", null, 5, [], { layout: "x" }, { layout: null }]) {
      t.autosave.edit({ design_settings: bad });
      assert.deepEqual(t.autosave.snapshot().held, {
        design_settings: { intro: "unfinished", layout: { cover: "none-such" } },
      }, JSON.stringify(bad));
    }
    t.autosave.edit("nonsense" as unknown as Record<string, unknown>);
    assert.equal(t.autosave.snapshot().phase, "invalid");
    assert.equal(t.sent.length, 0);
  });
});

describe("accounts", () => {
  test("another account sees nothing, sends nothing and cannot type into the draft", async () => {
    const t = setup({ rpc: [saved(4)] });
    t.autosave.edit({ bio: "private" });
    t.autosave.authChanged(OTHER);
    t.autosave.edit({ bio: "theirs" });
    await t.advance(60_000);
    await t.autosave.flush();
    await t.autosave.retry();
    const shown = t.autosave.snapshot();
    assert.deepEqual([shown.phase, shown.blocked, shown.unsaved, shown.held], ["blocked", "account-changed", {}, {}]);
    assert.equal(t.sent.length, 0);
    t.autosave.authChanged(OWNER);
    await t.advance(1000);
    assert.deepEqual(t.sent[0].changes, { bio: "private" });
  });

  test("signing out stops; the owner signing back in resumes", async () => {
    const t = setup({ rpc: [saved(4)] });
    t.autosave.edit({ bio: "mine" });
    t.autosave.authChanged(null);
    await t.advance(60_000);
    assert.equal(t.autosave.snapshot().blocked, "signed-out");
    assert.equal(t.sent.length, 0);
    t.autosave.authChanged(OWNER);
    await t.advance(1000);
    assert.equal(t.autosave.snapshot().phase, "saved");
  });

  test("signing back in never resends an unconfirmed save", async () => {
    const t = setup({ rpc: [lost], rows: [row(3)] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.authChanged(null);
    assert.equal(t.autosave.snapshot().blocked, "signed-out");
    t.autosave.authChanged(OWNER);
    await t.advance(60_000);
    assert.equal(t.autosave.snapshot().blocked, "not-confirmed");
    assert.equal(t.sent.length, 1);
  });

  test("a switch while a save is in flight: the answer changes nothing for the other account", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer, saved(5)] });
    t.autosave.edit({ bio: "one" });
    await t.advance(1000);
    t.autosave.edit({ city: "Here" });
    t.autosave.authChanged(OTHER);
    first.release(saved(4));
    await t.advance(60_000);
    assert.equal(t.sent.length, 1);
    assert.deepEqual(t.autosave.snapshot().unsaved, {});
    t.autosave.authChanged(OWNER);
    await t.advance(1000);
    assert.deepEqual(t.sent[1], { revision: 4, changes: { city: "Here" } });
  });

  test("a switch the controller was not told about sends nothing and hides the draft", async () => {
    const t = setup({ rpc: [saved(4)] });
    t.autosave.edit({ bio: "private" });
    t.who.id = OTHER;
    await t.advance(1000);
    t.autosave.edit({ bio: "theirs" });
    const shown = t.autosave.snapshot();
    assert.deepEqual([shown.blocked, shown.unsaved, shown.held], ["account-changed", {}, {}]);
    assert.equal(t.sent.length, 0);
    t.who.id = OWNER;
    t.autosave.authChanged(OWNER);
    await t.advance(1000);
    assert.deepEqual(t.sent[0].changes, { bio: "private" });
  });

  test("a read-back answered by another account hides the draft", async () => {
    const t = setup({ rpc: [lost], rows: [row(3)] }, { recheckMs: [500] });
    t.autosave.edit({ bio: "private" });
    await t.advance(1000);
    t.who.id = OTHER;
    await t.advance(500);
    assert.deepEqual([t.autosave.snapshot().blocked, t.autosave.snapshot().unsaved], ["account-changed", {}]);
  });

  test("leaving or switching while the sign-in is being checked withdraws the save", async () => {
    for (const leave of ["dispose", "switch"]) {
      const t = setup();
      let release = () => {};
      t.who.hold = new Promise<void>((resolve) => (release = resolve));
      t.autosave.edit({ bio: "mine" });
      await t.advance(1000);
      if (leave === "dispose") assert.deepEqual(t.autosave.dispose().unconfirmed, []);
      else t.autosave.authChanged(OTHER);
      release();
      await t.advance(60_000);
      assert.equal(t.sent.length, 0, leave);
    }
  });

  test("an older sign-in failure does not overrule the owner coming back", async () => {
    const t = setup({ rpc: [saved(4)] });
    let release = () => {};
    t.who.hold = new Promise<void>((resolve) => (release = resolve));
    t.who.id = null;
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.authChanged(OWNER);
    release();
    await settled();
    assert.equal(t.autosave.snapshot().blocked, null);
    t.who.hold = undefined;
    t.who.id = OWNER;
    await t.advance(1000);
    assert.equal(t.autosave.snapshot().phase, "saved");
  });
});

describe("refusals and conflicts around other edits", () => {
  test("another account is noticed on read-back even when the read would fail", async () => {
    for (const answer of [lost, failed(), ok({ nonsense: true })]) {
      const t = setup({ rpc: [lost], rows: [answer] }, { recheckMs: [500] });
      t.autosave.edit({ bio: "private" });
      await t.advance(1000);
      t.who.id = OTHER;
      await t.advance(500);
      t.autosave.edit({ bio: "theirs" });
      assert.deepEqual([t.autosave.snapshot().blocked, t.autosave.snapshot().unsaved], ["account-changed", {}]);
      assert.equal(t.reads(), 0);
    }
  });

  test("a refused replacement leaves the earlier lost save unconfirmed", async () => {
    const t = setup({ rpc: [lost, failed("23514", "bio:too-long"), saved(4)], rows: [row(3)] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.edit({ bio: "replacement" });
    await t.autosave.retry();
    let shown = t.autosave.snapshot();
    assert.deepEqual([shown.blocked, shown.unconfirmed, shown.held], ["not-confirmed", ["bio"], { bio: "replacement" }]);
    t.autosave.edit({ bio: "old" });
    await t.advance(60_000);
    shown = t.autosave.snapshot();
    assert.deepEqual([shown.phase, shown.unsaved], ["blocked", { bio: "old" }]);
    assert.equal(t.sent.length, 2, "no write without being asked");
    await t.autosave.retry();
    assert.deepEqual(t.sent[2], { revision: 3, changes: { bio: "old" } });
    assert.equal(t.autosave.snapshot().phase, "saved");
  });

  test("a refusal about a value since replaced leaves nothing marked invalid", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer, saved(4)] });
    t.autosave.edit({ bio: "first" });
    await t.advance(1000);
    t.autosave.edit({ bio: "second" });
    first.release(failed("23514", "bio:too-long"));
    await settled();
    await t.advance(1000);
    assert.deepEqual([t.autosave.snapshot().phase, t.autosave.snapshot().problems], ["saved", []]);
  });

  test("an older refusal does not clear a newer problem with the input", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer, saved(4)] });
    t.autosave.edit({ bio: "first" });
    await t.advance(1000);
    t.autosave.edit({ bio: "second" });
    t.autosave.edit("nonsense" as unknown as Record<string, unknown>);
    first.release(failed("23514", "bio:too-long"));
    await settled();
    await t.advance(1000);
    const shown = t.autosave.snapshot();
    assert.deepEqual([shown.phase, shown.problems], ["invalid", [{ field: "", code: "wrong-type" }]]);
    assert.equal(t.sent.length, 2);
  });

  test("a conflict keeps an edit that takes the save back, found either way", async () => {
    for (const direct of [true, false]) {
      const first = deferred();
      const t = setup({ rpc: [direct ? first.answer : lost], rows: [row(4, { bio: "theirs" })] }, { recheckMs: [500] });
      t.autosave.edit({ bio: "new" });
      await t.advance(1000);
      t.autosave.edit({ bio: "old" });
      if (direct) first.release(failed("PT409"));
      await settled();
      await t.advance(500);
      const left = t.autosave.dispose();
      assert.deepEqual(left.unsaved, { bio: "old" }, String(direct));
    }
  });

  test("leaving and returning before the sign-in is checked still withdraws that save", async () => {
    const t = setup({ rpc: [saved(4)] });
    let release = () => {};
    t.who.hold = new Promise<void>((resolve) => (release = resolve));
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.authChanged(OTHER);
    t.autosave.authChanged(OWNER);
    release();
    await settled();
    assert.equal(t.sent.length, 0);
    t.who.hold = undefined;
    await t.advance(1000);
    assert.equal(t.sent.length, 1);
    assert.equal(t.autosave.snapshot().phase, "saved");
  });
});

describe("a retry pressed while a request is out", () => {
  test("does not resend what that request turns out not to have stored", async () => {
    const read = deferred();
    const t = setup({ rpc: [lost], rows: [read.answer] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    const retrying = t.autosave.retry();
    read.release(row(3));
    await retrying;
    await t.advance(60_000);
    assert.equal(t.autosave.snapshot().blocked, "not-confirmed");
    assert.equal(t.sent.length, 1);
  });
});

describe("a read-back that finds nobody signed in", () => {
  test("blocks as signed out, keeps the edit, and reads again when the owner returns", async () => {
    for (const how of ["no session", "rejected token"]) {
      const rows = how === "no session" ? [row(4, { bio: "mine" })] : [failed("PGRST303"), row(4, { bio: "mine" })];
      const t = setup({ rpc: [lost], rows }, { recheckMs: [500] });
      t.autosave.edit({ bio: "mine" });
      await t.advance(1000);
      if (how === "no session") t.who.id = null;
      await t.advance(500);
      const shown = t.autosave.snapshot();
      assert.deepEqual([shown.blocked, shown.unconfirmed], ["signed-out", ["bio"]], how);
      t.who.id = OWNER;
      t.autosave.authChanged(OWNER, true); // a sign-in report: the read-back schedule starts afresh
      await t.advance(500);
      assert.equal(t.autosave.snapshot().phase, "saved", how);
      assert.equal(t.sent.length, 1);
    }
  });

  test("B1 review 6: a return found by the editor's own checks does not renew the read-backs", async () => {
    const t = setup({ rpc: [lost], rows: [row(4, { bio: "mine" })] }, { recheckMs: [500] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.who.id = null;
    await t.advance(500); // the one read-back finds nobody
    t.who.id = OWNER;
    t.autosave.authChanged(OWNER); // restored by a check, not a report
    await t.advance(5000);
    assert.equal(t.autosave.snapshot().phase, "uncertain", "no new read-back was bought by the restore");
    await t.autosave.retry(); // the athlete's choice reads again
    assert.equal(t.autosave.snapshot().phase, "saved");
    assert.equal(t.sent.length, 1, "never sent again");
  });
});

describe("a token rejected while asking why a save was refused", () => {
  test("blocks as signed out, not as ineligible, and keeps the edit", async () => {
    for (const code of ["PGRST301", "PGRST303"]) {
      const t = setup({ rpc: [failed("42501"), failed(code)] });
      t.autosave.edit({ bio: "mine" });
      await t.advance(1000);
      const shown = t.autosave.snapshot();
      assert.deepEqual([shown.blocked, shown.unsaved], ["signed-out", { bio: "mine" }], code);
    }
  });
});

describe("review findings", () => {
  test("a block found behind a sign-out is not lifted by a retry asked for before it", async () => {
    const read = deferred();
    const t = setup({ rpc: [lost, saved(4)], rows: [read.answer] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    t.autosave.authChanged(null);
    const retrying = t.autosave.retry();
    read.release(row(3));
    await retrying;
    t.autosave.authChanged(OWNER);
    await t.advance(60_000);
    assert.equal(t.autosave.snapshot().blocked, "not-confirmed");
    assert.equal(t.sent.length, 1);
  });

  test("every refused field keeps its input, past the reporting limit", async () => {
    const t = setup();
    const names = Object.keys(FIELDS).filter((name) => name !== "design_settings");
    assert.ok(names.length > 20);
    t.autosave.edit(Object.fromEntries(names.map((name) => [name, { not: "allowed" }])));
    assert.deepEqual(Object.keys(t.autosave.snapshot().held).sort(), names.sort());
  });

  test("an undefined value releases nothing", async () => {
    const t = setup();
    t.autosave.edit({ design_settings: { intro: "unfinished" } });
    const before = t.autosave.snapshot();
    for (const nothing of [
      { design_settings: { intro: undefined } },
      { design_settings: { layout: { cover: undefined } } },
      { design_settings: undefined },
    ]) {
      t.autosave.edit(nothing);
      const shown = t.autosave.snapshot();
      assert.deepEqual([shown.phase, shown.held, shown.problems], ["invalid", before.held, before.problems]);
    }
    assert.equal(t.sent.length, 0);
  });
});

describe("leaving", () => {
  test("flush sends now", async () => {
    const t = setup({ rpc: [saved(4)] });
    t.autosave.edit({ bio: "mine" });
    assert.equal((await t.autosave.flush()).phase, "saved");
    assert.equal(t.sent.length, 1);
  });

  test("leaving during a save keeps an edit that takes it back", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer] });
    t.autosave.edit({ bio: "new" });
    await t.advance(1000);
    t.autosave.edit({ bio: "old" });
    const left = t.autosave.dispose();
    assert.deepEqual([left.unsaved, left.unconfirmed], [{ bio: "old" }, ["bio"]]);
  });

  test("typing does not put off a read that is due", async () => {
    const t = setup({ rpc: [lost], rows: [lost, row(4, { bio: "mine" })] });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    for (let i = 0; i < 5; i += 1) {
      t.autosave.edit({ city: "x".repeat(i + 1) });
      await t.advance(500);
    }
    assert.equal(t.reads(), 2);
  });

  test("dispose returns what was not saved, and nothing happens afterwards", async () => {
    const first = deferred();
    const t = setup({ rpc: [first.answer] });
    t.autosave.edit({ bio: "one" });
    await t.advance(1000);
    t.autosave.edit({ city: "Here" });
    const left = t.autosave.dispose();
    assert.equal(left.phase, "closed");
    assert.deepEqual(left.unsaved, { city: "Here", bio: "one" });
    const notified = t.seen.length;
    first.release(saved(4));
    t.autosave.edit({ bio: "after" });
    t.autosave.authChanged(OWNER);
    await t.advance(60_000);
    await t.autosave.retry();
    await t.autosave.flush();
    assert.equal(t.sent.length, 1);
    assert.equal(t.seen.length, notified);
    assert.equal(t.timers(), 0);
    assert.equal(t.autosave.snapshot().phase, "closed");
  });

  test("a fault in the listener does not stop saving", async () => {
    const t = setup({ rpc: [saved(4)] }, { onChange: () => { throw new Error("screen broke"); } });
    t.autosave.edit({ bio: "mine" });
    await t.advance(1000);
    assert.equal(t.autosave.snapshot().phase, "saved");
  });
});

describe("B1 review 7: sends that never reach the database are capped", () => {
  test("three withdrawn sends in a row stop sending until the athlete retries", async () => {
    let saves = 0;
    const session = {
      current: () => DRAFT,
      state: () => "ready" as const,
      outstanding: () => ({ unsaved: { bio: "mine" }, held: {} }),
      unconfirmed: () => [],
      edit: () => [],
      save: async () => (saves += 1, { status: "cancelled" as const, unsaved: { bio: "mine" }, held: {} }),
      reconcile: async () => ({ status: "nothing-to-reconcile" as const, unsaved: {}, held: {} }),
    };
    const queue: (() => void)[] = [];
    const timers = { set: (run: () => void) => (queue.push(run), queue.length), clear: () => undefined };
    const autosave = createAutosave(session as never, OWNER, { timers, pauseMs: 1, maxWaitMs: 1 });
    autosave.edit({ bio: "mine" });
    for (let i = 0; i < 20 && queue.length > 0; i += 1) {
      queue.shift()!();
      await settled();
    }
    assert.equal(saves, 3, "it stopped after three");
    assert.equal(autosave.snapshot().blocked, "offline");
    // A return from outside (a report, a recheck, the tab shown) tries again, like the athlete's retry.
    autosave.authChanged(OWNER, true);
    for (let i = 0; i < 5 && queue.length > 0; i += 1) {
      queue.shift()!();
      await settled();
    }
    assert.ok(saves > 3, "sending resumed");
    autosave.dispose();
  });
});
