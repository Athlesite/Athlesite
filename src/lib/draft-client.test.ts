/**
 * The draft client against a scripted backend: every answer the database or the network
 * can give. The same client against the real M1 SQL is in scripts/m1-draft-client.test.mjs.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { supabaseDraftBackend } from "@/lib/draft-backend";
import {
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
  const calls: { name: string; args?: Record<string, unknown> }[] = [];
  const rpc = [...(script.rpc ?? [])];
  const rows = [...(script.rows ?? [])];
  const who = { id: script.user === undefined ? OWNER : script.user };
  const answer = (next: Answer | undefined, name: string) => {
    assert.ok(next, `unexpected call: ${name}`);
    return typeof next === "function" ? next() : Promise.resolve(next);
  };
  const port: DraftBackend = {
    userId: async () => who.id,
    rpc: (name, args) => {
      calls.push({ name, args });
      return answer(rpc.shift(), name);
    },
    draftRow: (owner, columns) => {
      calls.push({ name: "draftRow", args: { owner, columns } });
      return answer(rows.shift(), "draftRow");
    },
  };
  return { port, calls, who, sent: () => calls.filter((c) => c.name === "save_profile_draft") };
}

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
    assert.deepEqual(b.calls[0].args, { owner: OWNER, columns: DRAFT_COLUMNS });
    assert.deepEqual(DRAFT_COLUMNS.split(", "), ["draft_id", "revision", ...DRAFT_FIELD_NAMES]);
  });

  test("none, signed out and unavailable are told apart", async () => {
    assert.deepEqual(await fetchDraft(backend({ rows: [ok(null)] }).port), { status: "none", ownerUserId: OWNER });
    assert.deepEqual(await fetchDraft(backend({ user: null }).port), { status: "signed-out" });
    for (const answer of [failed(), failed("42501"), lost]) {
      assert.deepEqual(await fetchDraft(backend({ rows: [answer] }).port), { status: "unavailable" });
    }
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
    assert.deepEqual(made.calls[0], { name: "create_profile_draft", args: { p_fields: FIELDS } });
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

describe("saving", () => {
  test("sends only what changed, with the draft and revision", async () => {
    const b = backend({ rpc: [saved(4), saved(5)] });
    const s = session(b.port);
    const first = await s.save({ bio: "new" });
    assert.equal(first.status, "saved");
    assert.deepEqual(b.calls[0].args, { p_draft_id: DRAFT_ID, p_expected_revision: 3, p_changes: { bio: "new" } });
    assert.deepEqual(s.current(), { draftId: DRAFT_ID, revision: 4, fields: { ...FIELDS, bio: "new" } });
    await s.save({ city: "Here" });
    assert.equal(b.calls[1].args?.p_expected_revision, 4);
    assert.equal(s.current().fields.bio, "new");
  });

  test("a half-typed field does not stop the others", async () => {
    const b = backend({ rpc: [saved(4)] });
    const result = await session(b.port).save({ bio: "new", slug: "A B" });
    assert.equal(result.status, "saved");
    assert.deepEqual(b.calls[0].args?.p_changes, { bio: "new" });
    assert.deepEqual(result.status === "saved" && result.rejected.map((v) => v.field), ["slug"]);
  });

  test("nothing acceptable, protected fields and non-finite numbers are never sent", async () => {
    for (const changes of [{}, { slug: "A B" }, { is_published: true }, { revision: 9 }, { height_in: Infinity }]) {
      const b = backend();
      const s = session(b.port);
      assert.equal((await s.save(changes)).status, "invalid", JSON.stringify(changes));
      assert.equal(b.calls.length, 0);
      assert.equal(s.state(), "ready");
    }
  });

  test("a conflict ends the session, keeping the text", async () => {
    const b = backend({ rpc: [failed("PT409", undefined, 409)] });
    const s = session(b.port);
    assert.deepEqual(await s.save({ bio: "mine" }), { status: "stale", unsaved: { bio: "mine" } });
    assert.deepEqual(await s.save({ city: "later" }), { status: "stale", unsaved: { city: "later" } });
    assert.equal(b.sent().length, 1);
    assert.deepEqual(s.current(), DRAFT);
  });

  test("refusals write nothing, keep the text and leave the session usable", async () => {
    const cases: [Answer[], unknown][] = [
      [[failed("42501"), ok("revoked")], { status: "not-eligible", participation: "revoked" }],
      [[failed("23514", "bio:too-long")], { status: "invalid", violations: [{ field: "bio", code: "too-long" }] }],
      [[failed("23505")], { status: "refused", violations: [] }],
      [[failed("PGRST301", undefined, 401)], { status: "signed-out" }],
      [[failed("PGRST202", undefined, 404)], { status: "not-available" }],
    ];
    for (const [rpc, expected] of cases) {
      const s = session(backend({ rpc }).port);
      assert.deepEqual(await s.save({ bio: "mine" }), { ...(expected as object), unsaved: { bio: "mine" } });
      assert.equal(s.state(), "ready");
      assert.equal(s.current().revision, 3);
    }
  });

  test("an account that changed gets nothing sent", async () => {
    for (const user of [OTHER, null]) {
      const b = backend();
      b.who.id = user;
      assert.equal((await session(b.port).save({ bio: "mine" })).status, "signed-out");
      assert.equal(b.calls.length, 0);
    }
  });

  test("only one save is in the air", async () => {
    let answer: (response: BackendResponse) => void = () => {};
    const b = backend({ rpc: [() => new Promise<BackendResponse>((resolve) => (answer = resolve))] });
    const s = session(b.port);
    const first = s.save({ bio: "one" });
    assert.deepEqual(await s.save({ bio: "two" }), { status: "busy" });
    assert.equal(s.state(), "saving");
    await new Promise((resolve) => setImmediate(resolve));
    answer(saved(4));
    assert.equal((await first).status, "saved");
    assert.equal(b.sent().length, 1);
  });

  test("every unclear answer stops saving, and nothing is resent", async () => {
    const unclear: Answer[] = [
      lost, failed(), failed("", undefined, 0), failed("08006"), failed("57014"), failed("PGRST000", undefined, 503),
      failed(undefined, undefined, 409), ok(null), saved(3), saved(9), ok({ draft_id: OTHER, revision: 4 }),
    ];
    for (const [index, answer] of unclear.entries()) {
      const b = backend({ rpc: [answer] });
      const s = session(b.port);
      assert.deepEqual(await s.save({ bio: "mine" }), { status: "uncertain", unsaved: { bio: "mine" } }, `case ${index}`);
      assert.deepEqual(await s.save({ city: "later" }), { status: "uncertain", unsaved: { bio: "mine", city: "later" } });
      assert.equal(b.sent().length, 1);
      assert.equal(s.current().revision, 3);
    }
  });
});

describe("reconciling an uncertain save", () => {
  async function uncertain(...rows: Answer[]) {
    const b = backend({ rpc: [lost, saved(4)], rows });
    const s = session(b.port);
    await s.save({ bio: "mine" });
    return { b, s };
  }

  test("it had been saved", async () => {
    const { s, b } = await uncertain(row(4, { bio: "mine" }));
    const result = await s.reconcile();
    assert.equal(result.status, "saved");
    assert.equal(s.current().revision, 4);
    assert.equal(s.state(), "ready");
    assert.equal(b.sent().length, 1);
  });

  test("it had not: the choice to resend is the editor's", async () => {
    const { s, b } = await uncertain(row(3));
    assert.deepEqual(await s.reconcile(), { status: "not-saved", draft: DRAFT, unsaved: { bio: "mine" } });
    assert.equal(b.sent().length, 1, "reconcile itself sends nothing");
    assert.equal((await s.save({ bio: "mine" })).status, "saved");
    assert.equal(b.sent()[1].args?.p_expected_revision, 3);
  });

  test("something else is stored: stale", async () => {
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
      assert.deepEqual(await s.reconcile(), { status: "stale", unsaved: { bio: "mine" } }, `case ${index}`);
      assert.equal(s.state(), "stale");
    }
  });

  test("still no answer: still uncertain", async () => {
    const { s } = await uncertain(lost, failed(), row(4, { bio: "mine" }));
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await s.reconcile(), { status: "uncertain", unsaved: { bio: "mine" } });
      assert.equal(s.state(), "uncertain");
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
    assert.deepEqual(await session(backend().port).reconcile(), { status: "nothing-to-reconcile" });
  });
});

describe("the Supabase adapter", () => {
  test("asks for the owner's row of the draft table", async () => {
    const seen: unknown[] = [];
    const adapter = supabaseDraftBackend({
      auth: { getUser: async () => ({ data: { user: { id: OWNER } }, error: null }) },
      rpc: async (name, args) => (seen.push([name, args]), ok("adult_approved")),
      from: (table) => ({
        select: (columns) => ({
          eq: (column, value) => ({ maybeSingle: async () => (seen.push([table, columns, column, value]), ok(null)) }),
        }),
      }),
    });
    assert.equal(await adapter.userId(), OWNER);
    await adapter.rpc("participation_status");
    await adapter.draftRow(OWNER, "draft_id");
    assert.deepEqual(seen, [
      ["participation_status", undefined],
      ["athlete_profile_drafts", "draft_id", "owner_user_id", OWNER],
    ]);
  });

  test("an auth error is signed out", async () => {
    const adapter = supabaseDraftBackend({
      auth: { getUser: async () => ({ data: { user: { id: OWNER } }, error: new Error("expired") }) },
      rpc: async () => ok(null),
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ok(null) }) }) }),
    });
    assert.equal(await adapter.userId(), null);
  });
});

test("nothing in the app uses the client yet", () => {
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? files(join(folder, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : []
    );
  const importers = files("src").filter(
    (file) => !/draft-(client|backend)(\.test)?\.ts$/.test(file) && /draft-(client|backend)["']/.test(readFileSync(file, "utf8"))
  );
  assert.deepEqual(importers, []);
});
