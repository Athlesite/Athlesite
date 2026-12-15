/**
 * The app's draft client against the real M1 SQL, in PGlite: the base migrations plus
 * db/m1. Shows that function names, arguments, columns and error codes agree. It does
 * not show how the Data API words them; only a hosted project can.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { createDraft, fetchDraft, getDraftParticipation, openDraftSession } from "@/lib/draft-client";
import { actor, BASE_SQL, calls, fieldsFor, M1_SQL } from "./m1-drafts-suite.mjs";

let pg;
let db;
before(async () => {
  pg = new PGlite();
  for (const sql of [...BASE_SQL, M1_SQL]) await pg.exec(sql);
  db = actor({ query: (s, p) => pg.query(s, p), run: (s) => pg.exec(s) });
});
after(() => pg?.close());

const literal = (value) =>
  typeof value === "number" ? String(value)
    : `'${(typeof value === "string" ? value : JSON.stringify(value)).replaceAll("'", "''")}'`;

/** What the Data API does, as far as the client can tell. `drop` loses one answer. */
function backendFor(uid) {
  const faults = { drop: null };
  const run = async (work) => {
    try {
      return { data: await db.as(uid, work), error: null, status: 200 };
    } catch (error) {
      return { data: null, error: { code: error.code, details: error.detail }, status: 400 };
    }
  };
  const port = {
    userId: async () => uid,
    async rpc(name, args = {}) {
      const list = Object.entries(args).map(([key, value]) => `${key} => ${literal(value)}`).join(", ");
      const response = await run(() => db.call(`public.${name}(${list})`));
      if (faults.drop === name) {
        faults.drop = null;
        throw new Error("the answer was lost");
      }
      return response;
    },
    draftRow: (owner, columns) =>
      run(async () => {
        const quoted = columns.split(", ").map((c) => `"${c}"`).join(", ");
        const rows = await db.rows(
          `select to_jsonb(t) as row from (select ${quoted} from public.athlete_profile_drafts where owner_user_id = ${literal(owner)}) t`
        );
        return rows[0]?.row ?? null;
      }),
  };
  return { port, faults };
}

const slugFor = (uid) => `c${uid.replaceAll("-", "").slice(0, 20)}`;

test("create, fetch and save agree with the database", async () => {
  const { uid } = await db.athlete();
  const { port } = backendFor(uid);
  assert.equal(await getDraftParticipation(port), "adult_approved");
  assert.equal((await fetchDraft(port)).status, "none");

  const fields = fieldsFor(uid, slugFor(uid), { height_in: 70, bio: "first" });
  assert.equal((await createDraft(port, fields)).status, "created");
  assert.equal((await createDraft(port, fields)).status, "exists");

  const read = await fetchDraft(port);
  assert.equal(read.status, "found");
  assert.deepEqual(read.draft.fields, fields);

  const session = openDraftSession(port, uid, read.draft);
  const result = await session.save({ bio: "second", height_in: null, nil_open: true, hero_photo_zoom: 1.25 });
  assert.equal(result.status, "saved");
  assert.deepEqual((await fetchDraft(port)).draft, session.current());
});

test("two sessions: the older one is refused and writes nothing", async () => {
  const { uid } = await db.athlete();
  const { port } = backendFor(uid);
  await createDraft(port, fieldsFor(uid, slugFor(uid)));
  const { draft } = await fetchDraft(port);
  const one = openDraftSession(port, uid, draft);
  const two = openDraftSession(port, uid, draft);
  assert.equal((await one.save({ bio: "one" })).status, "saved");
  assert.equal((await two.save({ bio: "two" })).status, "stale");
  assert.equal((await fetchDraft(port)).draft.fields.bio, "one");
});

test("a lost answer is reconciled, whether or not the save happened", async () => {
  const { uid } = await db.athlete();
  const { port, faults } = backendFor(uid);
  await createDraft(port, fieldsFor(uid, slugFor(uid)));
  const session = openDraftSession(port, uid, (await fetchDraft(port)).draft);

  faults.drop = "save_profile_draft";
  assert.equal((await session.save({ bio: "arrived" })).status, "uncertain");
  assert.equal((await session.reconcile()).status, "saved");
  assert.equal(session.current().revision, 2);
  assert.equal((await session.save({ city: "next" })).status, "saved");
});

test("not invited, revoked and a taken username", async () => {
  const stranger = await db.user();
  const outsider = backendFor(stranger.uid).port;
  const refused = await createDraft(outsider, fieldsFor(stranger.uid, slugFor(stranger.uid)));
  assert.deepEqual(refused, { status: "not-eligible", participation: "not_invited" });

  const first = await db.athlete();
  await createDraft(backendFor(first.uid).port, fieldsFor(first.uid, "taken-name"));
  const second = await db.athlete();
  const taken = await createDraft(backendFor(second.uid).port, fieldsFor(second.uid, "taken-name"));
  assert.equal(taken.status, "username-taken");

  const { port } = backendFor(first.uid);
  const session = openDraftSession(port, first.uid, (await fetchDraft(port)).draft);
  await db.call(`private.revoke_pilot_invite('${first.email}')`);
  const result = await session.save({ bio: "late" });
  assert.equal(result.status, "not-eligible");
  assert.equal(result.participation, "revoked");
  assert.equal(await db.callAs(first.uid, calls.status()), "revoked");
});
