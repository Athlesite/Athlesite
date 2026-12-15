/**
 * The draft client against a scripted backend: every answer the database or the network
 * can give. The same client against the real M1 SQL is in scripts/m1-draft-client.test.mjs.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { supabaseDraftBackend, type SupabaseLike } from "@/lib/draft-backend";
import { storedUserOf,
  createDraft,
  DRAFT_COLUMNS,
  fetchDraft,
  getDraftParticipation,
  openDraftSession,
  type BackendResponse,
  type DraftBackend,
  type StoredDraft,
} from "@/lib/draft-client";
import { DRAFT_FIELD_NAMES, type DraftFields } from "@/lib/draft-fields";
import { createDefaultDesignSettings, serializeDesignSettings } from "@/lib/design-settings";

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
const failed = (code?: string, details?: string, status = 400): BackendResponse => ({
  data: null, error: { code, details }, status,
});
const row = (revision: number, changes: Partial<DraftFields> = {}, draftId = DRAFT_ID) =>
  ok({ draft_id: draftId, revision, ...FIELDS, ...changes });
const saved = (revision: number) => ok({ draft_id: DRAFT_ID, revision });

type Answer = BackendResponse | (() => Promise<BackendResponse>);

/** Each call takes the next scripted answer, and every call is recorded. */
function backend(script: { rpc?: Answer[]; rows?: Answer[]; user?: string | null } = {}) {
  const calls: { name: string; as: string; args?: Record<string, unknown> }[] = [];
  const rpc = [...(script.rpc ?? [])];
  const rows = [...(script.rows ?? [])];
  const who: { id: string | null; broken?: boolean } = { id: script.user === undefined ? OWNER : script.user };
  const answer = (next: Answer | undefined, name: string) => {
    assert.ok(next, `unexpected call: ${name}`);
    return typeof next === "function" ? next() : Promise.resolve(next);
  };
  const port: DraftBackend = {
    async signIn() {
      if (who.broken) throw new Error("auth unreachable");
      const userId = who.id;
      if (userId === null) return null;
      return {
        userId,
        rpc: (name, args) => {
          calls.push({ name, as: userId, args });
          return answer(rpc.shift(), name);
        },
        draftRow: (columns) => {
          calls.push({ name: "draftRow", as: userId, args: { columns } });
          return answer(rows.shift(), "draftRow");
        },
      };
    },
  };
  return { port, calls, who, sent: () => calls.filter((c) => c.name === "save_profile_draft") };
}

/** An answer the test releases when it chooses. */
function deferred() {
  let release: (response: BackendResponse) => void = () => {};
  const promise = new Promise<BackendResponse>((resolve) => (release = resolve));
  return { answer: () => promise, release };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const session = (port: DraftBackend) => openDraftSession(port, OWNER, DRAFT);
const lost = () => Promise.reject(new Error("socket closed"));

describe("participation", () => {
  test("every status after M1, including not_invited", async () => {
    for (const status of ["absent", "adult_approved", "revoked", "not_invited", "minor_pending"]) {
      assert.equal(await getDraftParticipation(backend({ rpc: [ok(status)] }).port), status);
    }
  });

  test("no answer is not 'absent'", async () => {
    for (const answer of [failed(), failed("42501"), ok("something_new"), ok(null), lost]) {
      assert.equal(await getDraftParticipation(backend({ rpc: [answer] }).port), null);
    }
  });
});

describe("fetching", () => {
  test("reads only the draft columns of the signed-in owner", async () => {
    const b = backend({ rows: [row(3)] });
    assert.deepEqual(await fetchDraft(b.port), { status: "found", ownerUserId: OWNER, draft: DRAFT });
    assert.deepEqual([b.calls[0].as, b.calls[0].args], [OWNER, { columns: DRAFT_COLUMNS }]);
    assert.deepEqual(DRAFT_COLUMNS.split(", "), ["draft_id", "revision", ...DRAFT_FIELD_NAMES]);
  });

  test("none, signed out and unavailable are told apart", async () => {
    assert.deepEqual(await fetchDraft(backend({ rows: [ok(null)] }).port), { status: "none", ownerUserId: OWNER });
    assert.deepEqual(await fetchDraft(backend({ user: null }).port), { status: "signed-out" });
    for (const answer of [failed(), failed("42501"), lost]) {
      assert.deepEqual(await fetchDraft(backend({ rows: [answer] }).port), { status: "unavailable" });
    }
    const unreachable = backend();
    unreachable.who.broken = true;
    assert.deepEqual(await fetchDraft(unreachable.port), { status: "unavailable" });
    assert.deepEqual(await createDraft(unreachable.port, FIELDS), { status: "unavailable" });
    assert.equal(unreachable.calls.length, 0);
  });

  test("a partial or odd row is not editable", async () => {
    const { bio: _bio, ...missing } = FIELDS;
    void _bio;
    for (const data of [{ draft_id: DRAFT_ID, revision: 3, ...missing }, { ...FIELDS }, { draft_id: DRAFT_ID, revision: 0, ...FIELDS }, "x"]) {
      assert.deepEqual(await fetchDraft(backend({ rows: [ok(data)] }).port), { status: "unavailable" });
    }
  });
});

describe("creating", () => {
  const answer = (created: boolean) => ok({ draft_id: DRAFT_ID, revision: 1, created });

  test("created, and 'exists' is not reported as stored", async () => {
    const made = backend({ rpc: [answer(true)] });
    assert.deepEqual(await createDraft(made.port, FIELDS), { status: "created", draftId: DRAFT_ID, revision: 1 });
    assert.deepEqual(made.calls[0], { name: "create_profile_draft", as: OWNER, args: { p_fields: FIELDS } });
    assert.equal((await createDraft(backend({ rpc: [answer(false)] }).port, FIELDS)).status, "exists");
  });

  test("invalid fields are never sent", async () => {
    for (const change of [{ slug: "admin" }, { bio: "x".repeat(5001) }, { height_in: Number.NaN }, { nope: 1 }]) {
      const b = backend();
      const result = await createDraft(b.port, { ...FIELDS, ...change } as DraftFields);
      assert.equal(result.status, "invalid");
      assert.equal(b.calls.length, 0);
    }
  });

  test("refusals", async () => {
    const run = (first: Answer, ...rest: Answer[]) => createDraft(backend({ rpc: [first, ...rest] }).port, FIELDS);
    assert.deepEqual(await run(failed("23505")), { status: "username-taken" });
    assert.deepEqual(await run(failed("42501"), ok("not_invited")), { status: "not-eligible", participation: "not_invited" });
    assert.deepEqual(await run(failed("42501"), lost), { status: "not-eligible", participation: null });
    assert.deepEqual(await run(failed("23514", "bio:too-long")), {
      status: "invalid", violations: [{ field: "bio", code: "too-long" }],
    });
    assert.deepEqual(await run(failed("PGRST303", undefined, 401)), { status: "signed-out" });
    assert.deepEqual(await run(failed("PGRST202", undefined, 404)), { status: "not-available" });
    assert.deepEqual(await createDraft(backend({ user: null }).port, FIELDS), { status: "signed-out" });
  });

  test("an unclear answer is unknown, and is not sent again", async () => {
    for (const unclear of [lost, failed(), failed("08006"), failed("57014"), ok(null), ok({ draft_id: DRAFT_ID })]) {
      const b = backend({ rpc: [unclear] });
      assert.deepEqual(await createDraft(b.port, FIELDS), { status: "unknown" });
      assert.equal(b.calls.length, 1);
    }
  });
});

const nothing = { unsaved: {}, held: {} };

describe("saving", () => {
  test("sends only what changed, with the draft and revision", async () => {
    const b = backend({ rpc: [saved(4), saved(5)] });
    const s = session(b.port);
    assert.equal((await s.save({ bio: "new" })).status, "saved");
    assert.deepEqual(b.calls[0].args, { p_draft_id: DRAFT_ID, p_expected_revision: 3, p_changes: { bio: "new" } });
    assert.deepEqual(s.current(), { draftId: DRAFT_ID, revision: 4, fields: { ...FIELDS, bio: "new" } });
    await s.save({ city: "Here" });
    assert.deepEqual(b.calls[1].args, { p_draft_id: DRAFT_ID, p_expected_revision: 4, p_changes: { city: "Here" } });
    assert.deepEqual(await s.save({ city: "Here" }), { status: "unchanged", ...nothing });
    assert.equal(b.sent().length, 2);
  });

  test("a half-typed field does not stop the others, and is kept", async () => {
    const b = backend({ rpc: [saved(4), saved(5)] });
    const s = session(b.port);
    const result = await s.save({ bio: "new", slug: "A B" });
    assert.equal(result.status, "saved");
    assert.deepEqual(b.calls[0].args?.p_changes, { bio: "new" });
    assert.deepEqual(result.held, { slug: "A B" });
    assert.deepEqual(result.status === "saved" && result.rejected.map((v) => v.field), ["slug"]);
    assert.deepEqual(s.outstanding().held, { slug: "A B" });
    await s.save({ slug: "good-name" });
    assert.deepEqual(s.outstanding(), nothing);
  });

  test("protected fields are never sent; refused input is held", async () => {
    for (const changes of [{ slug: "A B" }, { is_published: true }, { revision: 9 }, { height_in: Infinity }]) {
      const b = backend();
      const s = session(b.port);
      assert.equal((await s.save(changes)).status, "invalid", JSON.stringify(changes));
      assert.equal(b.calls.length, 0);
      assert.equal(s.state(), "ready");
    }
    const b = backend({ rpc: [saved(4)] });
    const result = await session(b.port).save({ bio: "kept", height_in: Number.NaN });
    assert.deepEqual(b.calls[0].args?.p_changes, { bio: "kept" });
    assert.ok(Number.isNaN(result.held.height_in));
    assert.deepEqual(await session(backend().port).save({}), { status: "unchanged", ...nothing });
  });

  test("a conflict ends the session and keeps every edit", async () => {
    const b = backend({ rpc: [failed("PT409", undefined, 409)] });
    const s = session(b.port);
    assert.deepEqual(await s.save({ bio: "mine" }), { status: "stale", unsaved: { bio: "mine" }, held: {} });
    assert.deepEqual(await s.save({ city: "later" }), { status: "stale", unsaved: { city: "later", bio: "mine" }, held: {} });
    assert.equal(b.sent().length, 1);
    assert.deepEqual(s.current(), DRAFT);
  });

  test("refusals write nothing, keep the text and leave the session usable", async () => {
    const cases: [Answer[], Record<string, unknown>][] = [
      [[failed("42501"), ok("revoked")], { status: "not-eligible", participation: "revoked" }],
      [[failed("PGRST301", undefined, 401)], { status: "signed-out" }],
      [[failed("PGRST303", undefined, 401)], { status: "signed-out" }],
      [[failed("PGRST202", undefined, 404)], { status: "not-available" }],
    ];
    for (const [rpc, expected] of cases) {
      const s = session(backend({ rpc }).port);
      assert.deepEqual(await s.save({ bio: "mine" }), { ...expected, unsaved: { bio: "mine" }, held: {} });
      assert.equal(s.state(), "ready");
      assert.equal(s.current().revision, 3);
    }
  });

  test("a field the database refuses is held, and does not block the rest", async () => {
    const b = backend({ rpc: [failed("23514", "bio:too-long"), saved(4)] });
    const s = session(b.port);
    assert.deepEqual(await s.save({ bio: "mine", city: "Here" }), {
      status: "refused", violations: [{ field: "bio", code: "too-long" }], unsaved: { city: "Here" }, held: { bio: "mine" },
    });
    assert.equal((await s.save({})).status, "saved");
    assert.deepEqual(b.sent()[1].args?.p_changes, { city: "Here" });
    assert.deepEqual(s.outstanding(), { unsaved: {}, held: { bio: "mine" } });
  });

  test("a change refused as a whole still keeps what was typed", async () => {
    for (const extra of [{ revision: 9 }, { is_published: true }, { nope: 1 }]) {
      const b = backend();
      const s = session(b.port);
      const result = await s.save({ bio: "keep this", ...extra });
      assert.equal(result.status, "invalid");
      assert.deepEqual(result.held, { bio: "keep this" });
      assert.equal(b.calls.length, 0);
    }
    const long = "x".repeat(600_000);
    assert.equal((await session(backend().port).save({ bio: long })).held.bio, long);
  });

  test("an older refusal does not replace newer text", async () => {
    const first = deferred();
    const s = session(backend({ rpc: [first.answer] }).port);
    const running = s.save({ bio: "first", city: "Here" });
    const newer = "n".repeat(6000);
    await s.save({ bio: newer });
    await tick();
    first.release(failed("23514", "bio:invalid-value"));
    const result = await running;
    assert.equal(result.held.bio, newer);
    assert.deepEqual(result.unsaved, { city: "Here" });
  });

  test("design controls are held and released one by one", async () => {
    const s = session(backend({ rpc: [saved(4), saved(5), saved(6)] }).port);
    await s.save({ design_settings: { intro: "unfinished" } });
    assert.deepEqual(s.outstanding().held, { design_settings: { intro: "unfinished" } });
    await s.save({ design_settings: { hidden: ["film"] } });
    assert.deepEqual(s.outstanding().held, { design_settings: { intro: "unfinished" } });
    await s.save({ design_settings: { layout: { cover: "no-such-cover" } } });
    assert.deepEqual(s.outstanding().held, {
      design_settings: { intro: "unfinished", layout: { cover: "no-such-cover" } },
    });
    await s.save({ design_settings: { intro: false } });
    assert.deepEqual(s.outstanding().held, { design_settings: { layout: { cover: "no-such-cover" } } });
    await s.save({ design_settings: { layout: { cover: "" } } });
    assert.deepEqual(s.outstanding().held, {});
  });

  test("an account that changed, signed out or cannot be checked gets nothing sent", async () => {
    for (const [user, broken, status] of [[OTHER, false, "account-changed"], [null, false, "signed-out"], [OWNER, true, "unavailable"]] as const) {
      const b = backend();
      b.who.id = user;
      b.who.broken = broken;
      const s = session(b.port);
      assert.deepEqual(await s.save({ bio: "mine" }), { status, unsaved: { bio: "mine" }, held: {} });
      assert.equal(s.state(), "ready");
      assert.equal(b.calls.length, 0);
    }
  });

  test("edits made while a save is in the air are kept and sent next", async () => {
    const first = deferred();
    const b = backend({ rpc: [first.answer, saved(5)] });
    const s = session(b.port);
    const running = s.save({ bio: "one" });
    assert.deepEqual(await s.save({ bio: "two" }), { status: "busy", unsaved: { bio: "two" }, held: {} });
    await s.save({ city: "Here" });
    assert.equal(s.state(), "saving");
    await tick();
    first.release(saved(4));
    const done = await running;
    assert.equal(done.status, "saved");
    assert.deepEqual(done.unsaved, { city: "Here", bio: "two" });
    assert.equal(b.sent().length, 1, "nothing goes out on its own");
    await s.save({});
    assert.deepEqual(b.sent()[1].args, { p_draft_id: DRAFT_ID, p_expected_revision: 4, p_changes: { city: "Here", bio: "two" } });
  });

  test("changing a value back while it is in the air is still an edit", async () => {
    const first = deferred();
    const b = backend({ rpc: [first.answer] });
    const s = session(b.port);
    const running = s.save({ bio: "typo" });
    await s.save({ bio: "old" });
    await tick();
    first.release(saved(4));
    assert.deepEqual((await running).unsaved, { bio: "old" });
  });

  test("every unclear answer stops saving, and nothing is resent", async () => {
    const unclear: Answer[] = [
      lost, failed(), failed("", undefined, 0), failed("08006"), failed("57014"), failed("PGRST000", undefined, 503),
      failed(undefined, undefined, 409), ok(null), saved(3), saved(9), ok({ draft_id: OTHER, revision: 4 }),
    ];
    for (const [index, answer] of unclear.entries()) {
      const b = backend({ rpc: [answer] });
      const s = session(b.port);
      assert.deepEqual(await s.save({ bio: "mine" }), { status: "uncertain", unsaved: { bio: "mine" }, held: {} }, `case ${index}`);
      assert.deepEqual(await s.save({ city: "later" }), { status: "uncertain", unsaved: { city: "later", bio: "mine" }, held: {} });
      assert.equal(b.sent().length, 1);
      assert.equal(s.current().revision, 3);
    }
  });
});

describe("reconciling an uncertain save", () => {
  async function uncertain(...rows: Answer[]) {
    const b = backend({ rpc: [lost, saved(4), saved(5)], rows });
    const s = session(b.port);
    await s.save({ bio: "mine" });
    return { b, s };
  }

  test("it had been saved", async () => {
    const { s, b } = await uncertain(row(4, { bio: "mine" }));
    assert.deepEqual(await s.reconcile(), {
      status: "saved", draft: { draftId: DRAFT_ID, revision: 4, fields: { ...FIELDS, bio: "mine" } }, ...nothing,
    });
    assert.equal(s.state(), "ready");
    assert.equal(b.sent().length, 1);
  });

  test("it had not: the choice to resend is the editor's", async () => {
    const { s, b } = await uncertain(row(3));
    assert.deepEqual(await s.reconcile(), { status: "not-saved", draft: DRAFT, unsaved: { bio: "mine" }, held: {} });
    assert.equal(b.sent().length, 1, "reconcile itself sends nothing");
    assert.equal((await s.save({})).status, "saved");
    assert.equal(b.sent()[1].args?.p_expected_revision, 3);
  });

  test("a design change made while uncertain does not undo the earlier one", async () => {
    const design = serializeDesignSettings(createDefaultDesignSettings());
    const hidden = { ...design, intro: false };
    const b = backend({ rpc: [lost, saved(5)], rows: [row(4, { design_settings: hidden })] });
    const s = session(b.port);
    await s.save({ design_settings: { intro: false } });
    await s.save({ design_settings: { hidden: ["film"] } });
    const settled = await s.reconcile();
    assert.equal(settled.status, "saved");
    const both = { ...hidden, hidden: ["film"] };
    assert.deepEqual(settled.unsaved, { design_settings: both });
    await s.save({});
    assert.deepEqual(b.sent()[1].args?.p_changes, { design_settings: both });
  });

  test("something else is stored: stale, with the edits", async () => {
    const stored: Answer[] = [
      row(4, { bio: "theirs" }),
      row(4, { bio: "mine", city: "Elsewhere" }),
      // Looks the same on the page, but is not what was sent.
      row(4, { bio: "mine", height_in: 0 }),
      row(4, { bio: "mine" }, OTHER),
      ok(null),
    ];
    for (const [index, answer] of stored.entries()) {
      const { s } = await uncertain(answer);
      assert.deepEqual(await s.reconcile(), { status: "stale", unsaved: { bio: "mine" }, held: {} }, `case ${index}`);
      assert.equal(s.state(), "stale");
    }
  });

  test("another account's answer decides nothing", async () => {
    // Only one row: nothing is read for the other account.
    const { s, b } = await uncertain(row(4, { bio: "mine" }));
    b.who.id = OTHER;
    assert.equal((await s.reconcile()).status, "account-changed");
    assert.equal(s.state(), "uncertain");
    b.who.id = OWNER;
    assert.equal((await s.reconcile()).status, "saved");
  });

  test("still no answer: still uncertain", async () => {
    const { s } = await uncertain(lost, failed(), row(4, { bio: "mine" }));
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await s.reconcile(), { status: "uncertain", unsaved: { bio: "mine" }, held: {} });
    }
    assert.equal((await s.reconcile()).status, "saved");
  });

  test("two reconciles at once share one read", async () => {
    const { s, b } = await uncertain(row(4, { bio: "mine" }));
    const [first, second] = await Promise.all([s.reconcile(), s.reconcile()]);
    assert.equal(first, second);
    assert.equal(first.status, "saved");
    assert.equal(b.calls.filter((c) => c.name === "draftRow").length, 1);
  });

  test("nothing to reconcile", async () => {
    assert.deepEqual(await session(backend().port).reconcile(), { status: "nothing-to-reconcile", ...nothing });
  });
});

describe("the Supabase adapter", () => {
  type Failure = { name?: string; status?: number } | null;
  function fake(options: { sessionError?: Failure; userError?: Failure; token?: string | null } = {}) {
    const seen: unknown[] = [];
    let token = options.token === undefined ? "token-of-a" : options.token;
    const signals: AbortSignal[] = [];
    const request = (what: unknown) => {
      const built: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: (name, value) => (seen.push([what, name, value]), built),
        abortSignal: (signal) => (signals.push(signal), built),
        then: (resolve, reject) => Promise.resolve(ok(null)).then(resolve, reject),
      };
      return built;
    };
    const client: SupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: token ? { access_token: token } : null }, error: options.sessionError ?? null }),
        getUser: async (given) => (seen.push(["getUser", given]), {
          data: { user: { id: OWNER } }, error: options.userError ?? null,
        }),
      },
      rpc: (name, args) => request([name, args]),
      from: (table) => ({
        select: (columns) => ({ eq: (column, value) => ({ maybeSingle: () => request([table, columns, column, value]) }) }),
      }),
    };
    return { client, seen, signals, signInAs: (next: string) => (token = next) };
  }

  test("a withdrawn request is stopped by the same signal as the time limit", async () => {
    const { client, signals } = fake();
    const who = await supabaseDraftBackend(client).signIn();
    const withdraw = new AbortController();
    await who!.rpc("create_profile_draft", {}, withdraw.signal);
    await who!.rpc("create_profile_draft", {});
    const [withdrawable, plain] = signals;
    assert.equal(withdrawable.aborted, false);
    withdraw.abort();
    assert.equal(withdrawable.aborted, true, "withdrawing stops the request");
    assert.equal(plain.aborted, false, "a request nobody withdrew is not affected");
  });

  test("withdrawing still works where AbortSignal.any does not exist", async () => {
    const original = AbortSignal.any;
    try {
      (AbortSignal as { any?: unknown }).any = undefined;
      const { client, signals } = fake();
      const who = await supabaseDraftBackend(client).signIn();
      const withdraw = new AbortController();
      await who!.rpc("create_profile_draft", {}, withdraw.signal);
      assert.equal(signals[0].aborted, false);
      withdraw.abort();
      assert.equal(signals[0].aborted, true);
      const gone = new AbortController();
      gone.abort();
      await who!.rpc("create_profile_draft", {}, gone.signal);
      assert.equal(signals[1].aborted, true, "already withdrawn means not sent");
    } finally {
      (AbortSignal as { any?: unknown }).any = original;
    }
  });

  test("a check the Auth server cannot finish reports the account of the stored session, unverified", async () => {
    const stored = "0a0b0c0d-1111-4222-8333-944455556666";
    const client = {
      auth: {
        getSession: async () => ({ data: { session: { access_token: "t", user: { id: stored } } }, error: null }),
        getUser: async () => ({ data: { user: null }, error: { status: 503 } }),
      },
      rpc: () => { throw new Error("unused"); },
      from: () => { throw new Error("unused"); },
    } as unknown as SupabaseLike;
    const failure = await supabaseDraftBackend(client).signIn().then(() => null, (error: unknown) => error);
    assert.equal(storedUserOf(failure), stored);
    const thrown = { ...client, auth: { ...client.auth, getUser: () => Promise.reject(new Error("network")) } } as unknown as SupabaseLike;
    const second = await supabaseDraftBackend(thrown).signIn().then(() => null, (error: unknown) => error);
    assert.equal(storedUserOf(second), stored);
  });

  test("every request carries the token that was checked, even after another sign-in", async () => {
    const { client, seen, signInAs } = fake();
    const who = await supabaseDraftBackend(client).signIn();
    assert.equal(who?.userId, OWNER);
    signInAs("token-of-b");
    await who?.rpc("create_profile_draft", { p_fields: 1 });
    await who?.draftRow("draft_id");
    assert.deepEqual(seen, [
      ["getUser", "token-of-a"],
      [["create_profile_draft", { p_fields: 1 }], "Authorization", "Bearer token-of-a"],
      [["athlete_profile_drafts", "draft_id", "owner_user_id", OWNER], "Authorization", "Bearer token-of-a"],
    ]);
  });

  test("no request or sign-in check waits for ever", async () => {
    const { client, signals } = fake();
    const who = await supabaseDraftBackend(client, 5).signIn();
    await who?.rpc("save_profile_draft", {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(signals.map((signal) => signal.aborted), [true]);

    const silent = fake().client;
    silent.auth.getUser = () => new Promise(() => {});
    await assert.rejects(supabaseDraftBackend(silent, 5).signIn());
  });

  test("a save that never answers is aborted and left unknown; a silent session check sends nothing", async () => {
    const never = fake().client;
    let calls = 0;
    never.rpc = () => {
      calls += 1;
      let signal: AbortSignal;
      const built: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: () => built,
        abortSignal: (given) => ((signal = given), built),
        then: (resolve, reject) =>
          new Promise<BackendResponse>((done) =>
            signal.addEventListener("abort", () => done({ data: null, error: { code: "" }, status: 0 }))
          ).then(resolve, reject),
      };
      return built;
    };
    const session = openDraftSession(supabaseDraftBackend(never, 5), OWNER, { draftId: DRAFT_ID, revision: 1, fields: FIELDS });
    // AbortSignal.timeout does not keep the process alive by itself.
    const alive = setTimeout(() => {}, 1000);
    assert.equal((await session.save({ bio: "hung" })).status, "uncertain");
    assert.equal((await session.save({ city: "x" })).status, "uncertain");
    never.from = () => {
      const stored: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: () => stored,
        abortSignal: () => stored,
        then: (resolve, reject) =>
          Promise.resolve(ok({ draft_id: DRAFT_ID, revision: 1, ...FIELDS })).then(resolve, reject),
      };
      return { select: () => ({ eq: () => ({ maybeSingle: () => stored }) }) };
    };
    assert.equal((await session.reconcile()).status, "not-saved");
    assert.equal(calls, 1);
    clearTimeout(alive);

    const stalled = fake().client;
    stalled.auth.getSession = () => new Promise(() => {});
    const deaf = fake().client;
    deaf.rpc = () => {
      const built: ReturnType<SupabaseLike["rpc"]> = {
        setHeader: () => built,
        abortSignal: () => built,
        then: (resolve, reject) => new Promise<BackendResponse>(() => {}).then(resolve, reject),
      };
      return built;
    };
    const ignored = openDraftSession(supabaseDraftBackend(deaf, 5), OWNER, { draftId: DRAFT_ID, revision: 1, fields: FIELDS });
    assert.equal((await ignored.save({ bio: "hung" })).status, "uncertain");

    let writes = 0;
    stalled.rpc = () => ((writes += 1), fake().client.rpc("x"));
    const unsent = openDraftSession(supabaseDraftBackend(stalled, 5), OWNER, { draftId: DRAFT_ID, revision: 1, fields: FIELDS });
    assert.equal((await unsent.save({ bio: "kept" })).status, "unavailable");
    assert.deepEqual([unsent.state(), unsent.outstanding().unsaved, writes], ["ready", { bio: "kept" }, 0]);
  });

  test("signed out and unreachable are told apart", async () => {
    for (const options of [{ token: null }, { userError: { status: 401 } }, { userError: { status: 403 } }, { userError: { name: "AuthSessionMissingError", status: 400 } }]) {
      assert.equal(await supabaseDraftBackend(fake(options).client).signIn(), null);
    }
    for (const options of [{ userError: { status: 0 } }, { userError: { status: 503 } }, { sessionError: { status: 500 } }]) {
      await assert.rejects(supabaseDraftBackend(fake(options).client).signIn());
    }
  });
});

test("nothing in the app uses the client yet", () => {
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? files(join(folder, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : []
    );
  // The draft layer may use itself. Anything else that imports it has connected it.
  const layer = /(draft-(client|backend|autosave|editor|create|identity)(\.test)?\.ts|use-draft-editor(\.interaction\.test)?\.tsx?|draft-editor-world\.ts)$/;
  const importers = files("src").filter(
    (file) => !layer.test(file) && /draft-(client|backend|autosave|editor|create|identity)["']/.test(readFileSync(file, "utf8"))
  );
  assert.deepEqual(importers, []);
});
