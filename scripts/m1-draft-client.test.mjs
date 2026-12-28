/**
 * The app's draft client against the real M1 SQL, in PGlite: the base migrations plus
 * db/m1. Shows that function names, arguments, columns and error codes agree. It does
 * not show how the Data API words them; only a hosted project can.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { SECTION_KEYS } from "@/lib/design-settings";
import { createAutosave } from "@/lib/draft-autosave";
import { newDraftFields, startCreation } from "@/lib/draft-create";
import { createDraft, fetchDraft, getDraftParticipation, openDraftSession } from "@/lib/draft-client";
import { actor, BASE_SQL, calls, DESIGN_SQL, fieldsFor as storedBefore07, M1_SQL } from "./m1-drafts-suite.mjs";
import { DEFAULT_DESIGN } from "../db/m1/draft-fields.cases.mjs";
import { documentedStatus } from "@/test-support/data-api-statuses";

/** The application always sends a design written out in full. */
const fieldsFor = (uid, slug, changes) => storedBefore07(uid, slug, { design_settings: DEFAULT_DESIGN, ...changes });

let pg;
let db;
before(async () => {
  pg = new PGlite();
  for (const sql of [...BASE_SQL, M1_SQL, DESIGN_SQL]) await pg.exec(sql);
  db = actor({ query: (s, p) => pg.query(s, p), run: (s) => pg.exec(s) });
});
after(() => pg?.close());

const literal = (value) =>
  typeof value === "number" ? String(value)
    : `'${(typeof value === "string" ? value : JSON.stringify(value)).replaceAll("'", "''")}'`;

/**
 * What the Data API does, as far as the client can tell. `drop` loses one answer after the
 * call ran; `delay` loses it before, and `arrive` lets that request land later.
 */
function backendFor(uid) {
  const faults = { drop: null, delay: null, arrive: null };
  const run = async (work) => {
    try {
      return { data: await db.as(uid, work), error: null, status: 200 };
    } catch (error) {
      // The status PostgREST gives the SQL error (Data API contract closure: this used to be 400 for every code, which the
      // contract no longer accepts as the database's refusal). The calls run as an authenticated user, so 42501 is 403.
      return { data: null, error: { code: error.code, details: error.detail }, status: documentedStatus(error.code) };
    }
  };
  const who = {
    userId: uid,
    async rpc(name, args = {}) {
      const list = Object.entries(args).map(([key, value]) => `${key} => ${literal(value)}`).join(", ");
      const call = () => run(() => db.call(`public.${name}(${list})`));
      if (faults.delay === name) {
        faults.delay = null;
        faults.arrive = call;
        throw new Error("no answer yet");
      }
      const response = await call();
      if (faults.drop === name) {
        faults.drop = null;
        throw new Error("the answer was lost");
      }
      return response;
    },
    draftRow: (columns) =>
      run(async () => {
        const quoted = columns.split(", ").map((c) => `"${c}"`).join(", ");
        const rows = await db.rows(
          `select to_jsonb(t) as row from (select ${quoted} from public.athlete_profile_drafts where owner_user_id = ${literal(uid)}) t`
        );
        return rows[0]?.row ?? null;
      }),
  };
  return { port: { signIn: async () => who }, faults };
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

test("every design setting of the Studio is saved and read back as chosen", async () => {
  const { uid } = await db.athlete();
  const { port } = backendFor(uid);
  await createDraft(port, newDraftFields({ slug: slugFor(uid) }));
  const { draft } = await fetchDraft(port);
  const session = openDraftSession(port, uid, draft);
  const order = [...SECTION_KEYS].reverse();
  const chosen = { ...draft.fields.design_settings, look: "highlight", motion: "off", order, hidden: ["details"] };
  chosen.layout = { ...chosen.layout, cover: "sideline", shade: false };
  assert.equal((await session.save({ design_settings: chosen })).status, "saved");
  assert.deepEqual((await fetchDraft(port)).draft.fields.design_settings, chosen);
  // One control at a time, as the Studio sends it: nothing else moves.
  assert.equal((await session.save({ design_settings: { layout: { shade: true } } })).status, "saved");
  assert.deepEqual((await fetchDraft(port)).draft.fields.design_settings, { ...chosen, layout: { ...chosen.layout, shade: true } });
});

test("a new draft from a username alone is accepted and reads back as sent", async () => {
  const { uid } = await db.athlete();
  const { port } = backendFor(uid);
  const sent = startCreation(new Map(), port, uid, { slug: slugFor(uid) }, () => true);
  assert.equal((await sent).status, "created");
  assert.deepEqual((await fetchDraft(port)).draft.fields, newDraftFields({ slug: slugFor(uid) }));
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

test("a request that lands after reconciling overwrites nothing", async () => {
  const { uid } = await db.athlete();
  const { port, faults } = backendFor(uid);
  await createDraft(port, fieldsFor(uid, slugFor(uid)));
  const session = openDraftSession(port, uid, (await fetchDraft(port)).draft);

  faults.delay = "save_profile_draft";
  assert.equal((await session.save({ bio: "slow" })).status, "uncertain");
  assert.equal((await session.reconcile()).status, "not-saved");
  assert.equal((await faults.arrive()).data.revision, 2);
  assert.equal((await session.save({ city: "after" })).status, "stale");
  const stored = (await fetchDraft(port)).draft;
  assert.deepEqual([stored.fields.bio, stored.fields.city, stored.revision], ["slow", "", 2]);
});

test("autosave: after taking back an unconfirmed edit, the late request cannot restore it", async () => {
  const { uid } = await db.athlete();
  const { port, faults } = backendFor(uid);
  await createDraft(port, fieldsFor(uid, slugFor(uid), { bio: "kept" }));
  const autosave = createAutosave(openDraftSession(port, uid, (await fetchDraft(port)).draft), uid, {
    recheckMs: [],
    timers: { set: () => 0, clear: () => {} },
  });

  faults.delay = "save_profile_draft";
  autosave.edit({ bio: "regretted" });
  assert.equal((await autosave.flush()).phase, "uncertain");
  assert.equal((await autosave.retry()).blocked, "not-confirmed");
  autosave.edit({ bio: "kept" });
  assert.equal((await autosave.retry()).phase, "saved");

  assert.equal((await faults.arrive()).error.code, "PT409");
  assert.equal((await fetchDraft(port)).draft.fields.bio, "kept");
});

test("design changes made around a lost answer both survive", async () => {
  const { uid } = await db.athlete();
  const { port, faults } = backendFor(uid);
  await createDraft(port, fieldsFor(uid, slugFor(uid)));
  const session = openDraftSession(port, uid, (await fetchDraft(port)).draft);

  faults.drop = "save_profile_draft";
  await session.save({ design_settings: { intro: false } });
  await session.save({ design_settings: { hidden: ["film"] } });
  assert.equal((await session.reconcile()).status, "saved");
  assert.equal((await session.save({})).status, "saved");
  const { design_settings } = (await fetchDraft(port)).draft.fields;
  assert.deepEqual([design_settings.intro, design_settings.hidden], [false, ["film"]]);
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
