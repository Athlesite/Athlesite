/**
 * Behavior of db/m1/02_private_drafts.sql with one connection. Run by:
 *
 *  - m1-drafts-sql.test.mjs: PGlite, everywhere;
 *  - m1-drafts-postgres.test.mjs: a real PostgreSQL 17 server, in CI, which adds
 *    everything that needs two connections.
 *
 * The database is built from the real base migrations, over small stand-ins for what
 * Supabase provides. Neither place is Supabase; see db/m1/README.md.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DESIGN_SETTINGS_VERSION } from "@/lib/design-settings";
import { DRAFT_FIELD_NAMES } from "@/lib/draft-fields";
import { BASE_BEFORE_07 as BASE, DESIGN_BEFORE_07 as DEFAULT_DESIGN, PRIVILEGED_KEYS } from "../db/m1/draft-fields.cases.mjs";

/** The 11 migrations production has. Listed, so a guardian file is never picked up. */
const BASE_MIGRATIONS = [
  "20260825000001_create_athlete_profiles",
  "20260825000002_create_athlete_media_storage",
  "20260911000001_restrict_anon_profile_columns",
  "20260928000001_add_published_profile_rpc",
  "20260928000002_scope_media_reads_to_referenced_hero",
  "20260928000003_restrict_profile_table_reads",
  "20260929000001_harden_set_updated_at_search_path",
  "20261008000001_create_athlete_participation",
  "20261008000002_create_participation_events",
  "20261008000003_create_participation_functions",
  "20261012000001_phase1b_participation_enforcement",
];

/** What Supabase provides, including its habit of granting new objects to every role. */
const PLATFORM = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public
    grant all on functions to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key,
    email varchar(255),
    email_confirmed_at timestamptz,
    deleted_at timestamptz
  );
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

  create schema storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table storage.buckets (
    id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text, name text
  );
  alter table storage.objects enable row level security;
  grant all on storage.objects to anon, authenticated, service_role;
  create function storage.foldername(name text) returns text[] language sql immutable
    as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
  insert into supabase_migrations.schema_migrations (version, name) values
    ${BASE_MIGRATIONS.map((file) => `('${file.slice(0, 14)}', '${file.slice(15)}')`).join(", ")};
`;

/** Applied in order, each in its own transaction. */
export const BASE_SQL = [
  PLATFORM,
  ...BASE_MIGRATIONS.map((name) => readFileSync(`supabase/migrations/${name}.sql`, "utf8")),
];
export const M1_SQL = ["01_draft_field_validation", "02_private_drafts", "03_reserve_studio_lab_slug"]
  .map((name) => readFileSync(`db/m1/${name}.sql`, "utf8"))
  .join("\n");
/** Applied after M1_SQL. Separate, because other suites build a database without publishing. */
export const PUBLISHING_SQL = readFileSync("db/m1/04_publishing.sql", "utf8");
/** Applied after PUBLISHING_SQL. */
export const INVITATION_SQL = readFileSync("db/m1/05_end_unclaimed_invitation.sql", "utf8");
/** Applied after INVITATION_SQL. It leaves the project in the cutover that END_INSTALL then ends. */
export const PROJECT_STATE_SQL = readFileSync("db/m1/06_project_state.sql", "utf8");
/**
 * Applied after PROJECT_STATE_SQL: the design settings of the approved Studio. It only replaces functions, so it can also go straight onto
 * M1_SQL where publishing is not needed (never before PUBLISHING_SQL, which creates one of them). The suites of 01 to 06
 * do not load it: they send the design of before it, which it must keep accepting.
 */
export const DESIGN_SQL = readFileSync("db/m1/07_design_settings.sql", "utf8");
/** Applied after DESIGN_SQL, and only where publishing is: how the publisher asks what became of an attempt. */
export const STATUS_SQL = readFileSync("db/m1/08_publication_status.sql", "utf8");
/** Applied after STATUS_SQL: what the publisher may do with published photos, and cleanup, which is off. */
export const CLEANUP_SQL = readFileSync("db/m1/09_photo_cleanup.sql", "utf8");
export const END_INSTALL = "do $$ begin perform private.clear_cutover('m1-install'); end $$;";

/**
 * TESTS ONLY: an open deletion and nothing else, so that a check of the record can be told from a
 * check of the invitation, which open_account_deletion ends too. No product or founder path does
 * this, and 06 refuses it from anyone who does not claim, as here, to be one of the functions of 05.
 */
export const openRecordOnly = (uid) => `do $$ begin
  perform set_config('athlesite.account_deletion', 'change', true);
  insert into public.account_deletions (owner_user_id) values ('${uid}')
  on conflict (owner_user_id) do update set closed_at = null;
  perform set_config('athlesite.account_deletion', '', true);
end $$`;

/**
 * TESTS ONLY: records as closed, to see what follows once a deletion is finished. No function closes
 * one yet, and 06 refuses every write that does. So this switches that one guard off for its own
 * transaction, which only the owner of the table can do. It is not a procedure for anyone.
 */
export const closeRecordOnly = (where, set = "closed_at = clock_timestamp()") => `do $$
declare
  v_guarded boolean := exists (
    select 1 from pg_trigger where tgrelid = 'public.account_deletions'::regclass and tgname = 'guard_account_deletion'
  );
begin
  if v_guarded then
    alter table public.account_deletions disable trigger guard_account_deletion;
  end if;
  update public.account_deletions set ${set} where ${where};
  if v_guarded then
    alter table public.account_deletions enable always trigger guard_account_deletion;
  end if;
end $$`;

const VERSIONS = "'v1', 'v1', 'v1'";
const json = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

/** SQL for the calls an athlete makes. */
export const calls = {
  attest: (versions = VERSIONS) => `public.initialize_adult_participation(${versions})`,
  accept: (versions) => `public.record_acceptance_bundle(${versions})`,
  status: () => "public.participation_status()",
  create: (fields) => `public.create_profile_draft(${json(fields)})`,
  save: (draft, changes) =>
    `public.save_profile_draft(${draft.draft_id ? `'${draft.draft_id}'` : "null"}, ${draft.revision}, ${json(changes)})`,
  unpublish: () => "public.unpublish_own_profile()",
};

/** A complete draft for one athlete. */
export const fieldsFor = (uid, slug, changes = {}) => ({
  ...BASE,
  slug,
  hero_photo_path: `${uid}/hero/abc.jpg`,
  ...changes,
});

/** Everything a test does with one connection, as the database owner or as a client. */
export function actor(session) {
  const rows = async (select, parameters) => (await session.query(select, parameters)).rows;
  const call = async (expression) => (await rows(`select ${expression} as answer`))[0].answer;

  /** Runs `work` as a signed-in athlete, or as any role, then returns to the owner. */
  async function as(identity, work) {
    const { role = "authenticated", uid = "" } =
      typeof identity === "string" ? { uid: identity } : identity;
    await session.run(`select set_config('request.jwt.claim.sub', '${uid}', false)`);
    await session.run(`set role ${role}`);
    try {
      return await work();
    } finally {
      await session.run("reset role");
      await session.run("select set_config('request.jwt.claim.sub', '', false)");
    }
  }
  const callAs = (identity, expression) => as(identity, () => call(expression));
  /** 'opened' or 'already_open': 02 answers with that alone, 05 with an object that holds it. */
  const openDeletion = async (uid) => {
    const answer = await call(`private.open_account_deletion('${uid}')`);
    return answer.deletion ?? answer;
  };

  async function user(email = `${randomUUID()}@example.com`, { confirmed = true } = {}) {
    const uid = randomUUID();
    await session.run(
      `insert into auth.users (id, email, email_confirmed_at)
       values ('${uid}', '${email}', ${confirmed ? "now()" : "null"})`
    );
    return { uid, email };
  }
  const invite = (email) =>
    session.run(`insert into public.pilot_invites (email) values ('${email}')`);

  /** An invited adult who has attested. */
  async function athlete() {
    const who = await user();
    await invite(who.email);
    assert.equal(await callAs(who.uid, calls.attest()), "initialized");
    return who;
  }
  async function athleteWithDraft(changes) {
    const who = await athlete();
    const slug = `a${who.uid.replaceAll("-", "").slice(0, 20)}`;
    const draft = await callAs(who.uid, calls.create(fieldsFor(who.uid, slug, changes)));
    return { ...who, slug, draft };
  }

  const one = async (table, uid) =>
    (await rows(`select to_jsonb(t) as row from public.${table} t where owner_user_id = '${uid}'`))[0]
      ?.row;
  const draftOf = (uid) => one("athlete_profile_drafts", uid);
  const liveOf = (uid) => one("athlete_profiles", uid);

  /** Stands in for publishing, which does not exist yet. */
  async function publish(uid) {
    await session.run(
      `update public.athlete_profiles
       set is_published = true, bio = 'public bio', hero_photo_path = '${uid}/hero/public.jpg'
       where owner_user_id = '${uid}'`
    );
    return liveOf(uid);
  }
  const publicPage = (slug) =>
    as({ role: "anon" }, () =>
      rows("select * from public.get_published_profile_by_slug($1)", [slug])
    );

  return {
    ...session, run: (sql) => session.run(sql), rows, call, as, callAs, openDeletion, user, invite,
    athlete, athleteWithDraft, draftOf, liveOf, publish, publicPage,
  };
}

/** `open` builds a database from BASE_SQL and M1_SQL and returns one connection. */
export function privateDraftSuite(open) {
  let db;
  let close;
  before(async () => {
    const session = await open();
    close = session.close;
    db = actor({ query: session.query, run: session.run });
  });
  after(() => close?.());

  const refused = (promise, code) => assert.rejects(promise, { code });

  describe("creating a draft", () => {
    test("stores every field, at revision 1, and reserves only the username", async () => {
      const { uid } = await db.athlete();
      const fields = fieldsFor(uid, "full-draft", {
        first_name: "O'Neil", position: "Guard", height_in: 74, weight_lb: 0, bio: "Hello",
        hero_photo_zoom: 1.25, profile_photo_path: `${uid}/profile/me.png`, nil_open: true,
        highlight_links: [{ label: "Game", url: "https://example.com/a" }],
        recruiting_status: "open", design_settings: { ...DEFAULT_DESIGN, look: "portrait" },
      });
      const created = await db.callAs(uid, calls.create(fields));
      assert.equal(created.created, true);
      assert.equal(created.revision, 1);

      const draft = await db.draftOf(uid);
      for (const name of DRAFT_FIELD_NAMES) assert.deepEqual(draft[name], fields[name], name);
      assert.equal(draft.draft_id, created.draft_id);
      assert.equal(draft.revision, 1);
      assert.equal(draft.design_settings_version, DESIGN_SETTINGS_VERSION);

      const live = await db.liveOf(uid);
      assert.equal(live.slug, "full-draft");
      assert.equal(live.is_published, false);
      for (const name of ["first_name", "position", "bio"]) assert.equal(live[name], "", name);
      for (const name of ["height_in", "hero_photo_path", "profile_photo_path"]) {
        assert.equal(live[name], null, name);
      }
      assert.deepEqual(live.highlight_links, []);
      assert.deepEqual(await db.publicPage("full-draft"), []);
    });

    test("creating again changes nothing", async () => {
      const { uid, slug, draft } = await db.athleteWithDraft();
      const before = [await db.draftOf(uid), await db.liveOf(uid)];
      const again = await db.callAs(uid, calls.create(fieldsFor(uid, "other-name", { bio: "x" })));
      assert.deepEqual(again, { ...draft, created: false });
      assert.deepEqual([await db.draftOf(uid), await db.liveOf(uid)], before);
      assert.equal(before[1].slug, slug);
    });

    test("a missing half is restored and the other half is not touched", async () => {
      const { uid, slug, draft } = await db.athleteWithDraft();
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      const stored = await db.draftOf(uid);
      const restored = await db.callAs(uid, calls.create(fieldsFor(uid, "ignored")));
      assert.deepEqual(restored, { ...draft, created: false });
      assert.deepEqual(await db.draftOf(uid), stored);
      assert.equal((await db.liveOf(uid)).slug, slug);

      const live = await db.publish(uid);
      await db.as(uid, () => db.run("delete from public.athlete_profile_drafts"));
      const replaced = await db.callAs(uid, calls.create(fieldsFor(uid, "new-wish")));
      assert.equal(replaced.created, true);
      assert.notEqual(replaced.draft_id, draft.draft_id);
      assert.deepEqual(await db.liveOf(uid), live);
    });

    test("restoring the live row needs a username that is still acceptable and free", async () => {
      const taken = await db.athleteWithDraft();
      const { uid, draft } = await db.athleteWithDraft();
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      const restore = () => db.callAs(uid, calls.create(fieldsFor(uid, "sent-but-unused")));
      for (const [slug, code] of [["admin", "23514"], [taken.slug, "23505"]]) {
        await db.run(
          `update public.athlete_profile_drafts set slug = '${slug}' where owner_user_id = '${uid}'`
        );
        await assert.rejects(restore(), (error) => {
          assert.equal(error.code, code);
          // Only PGlite passes the detail on.
          if (slug === "admin" && "detail" in error) assert.equal(error.detail, "slug:reserved-slug");
          return true;
        });
        assert.equal(await db.liveOf(uid), undefined);
      }
      // The way out: save another username first.
      await db.callAs(uid, calls.save(draft, { slug: "free-again" }));
      await restore();
      assert.equal((await db.liveOf(uid)).slug, "free-again");
    });

    test("a refused create leaves no draft and no reservation", async () => {
      const taken = await db.athleteWithDraft();
      const { uid } = await db.athlete();
      const good = fieldsFor(uid, "wanted-name");
      const { bio: _bio, ...incomplete } = good;
      void _bio;
      const attempts = [
        [{ ...good, slug: "admin" }, "23514"],
        [{ ...good, slug: "No Spaces" }, "23514"],
        [{ ...good, bio: "x".repeat(5001) }, "23514"],
        [{ ...good, hero_photo_path: `${taken.uid}/hero/abc.jpg` }, "23514"],
        [{ ...good, design_settings: {} }, "23514"],
        [incomplete, "23514"],
        [null, "23514"],
        [[], "23514"],
        [{ ...good, slug: taken.slug }, "23505"],
        ...PRIVILEGED_KEYS.map((key) => [{ ...good, [key]: "x" }, "23514"]),
      ];
      for (const [fields, code] of attempts) {
        await refused(db.callAs(uid, calls.create(fields)), code);
        assert.equal(await db.draftOf(uid), undefined);
        assert.equal(await db.liveOf(uid), undefined);
      }
      assert.equal((await db.callAs(uid, calls.create(good))).created, true);
    });
  });

  describe("saving a draft", () => {
    test("every field can be saved alone, and nothing else changes", async () => {
      const { uid, draft } = await db.athleteWithDraft();
      const changes = {
        slug: "renamed-draft", height_in: 70, weight_lb: 180, hero_photo_position_x: 0.1,
        hero_photo_position_y: 0.2, hero_photo_zoom: 1.5, hero_photo_path: `${uid}/hero/b.png`,
        profile_photo_path: `${uid}/profile/b.png`, recruiting_status: "not_open", nil_open: true,
        highlight_links: [{ label: "", url: "youtu.be/dQw4w9WgXcQ" }],
        design_settings: { ...DEFAULT_DESIGN, look: "editorial", palette: "clay" },
      };
      let revision = draft.revision;
      for (const name of DRAFT_FIELD_NAMES) {
        const before = await db.draftOf(uid);
        const value = changes[name] ?? `new ${name}`;
        assert.notDeepEqual(before[name], value, name);
        const saved = await db.callAs(uid, calls.save({ ...draft, revision }, { [name]: value }));
        revision += 1;
        assert.deepEqual(saved, { draft_id: draft.draft_id, revision });
        const after = await db.draftOf(uid);
        assert.ok(after.updated_at > before.updated_at);
        assert.deepEqual(after, {
          ...before, [name]: value, revision, updated_at: after.updated_at,
        });
      }
    });

    test("fields that may be empty can be cleared, and 70.0 is a whole number", async () => {
      const { uid, draft } = await db.athleteWithDraft({ height_in: 70, weight_lb: 150 });
      const cleared = { height_in: null, weight_lb: null, hero_photo_path: null, bio: "" };
      await db.callAs(uid, calls.save(draft, cleared));
      const { height_in, weight_lb, hero_photo_path, bio } = await db.draftOf(uid);
      assert.deepEqual({ height_in, weight_lb, hero_photo_path, bio }, cleared);
      await db.callAs(
        uid,
        `public.save_profile_draft('${draft.draft_id}', 2, '{"height_in": 70.0}'::jsonb)`
      );
      assert.equal((await db.draftOf(uid)).height_in, 70);
    });

    test("a stale, future, missing or foreign revision is refused and changes nothing", async () => {
      const other = await db.athleteWithDraft();
      const { uid, draft } = await db.athleteWithDraft();
      await db.callAs(uid, calls.save(draft, { bio: "second" }));
      const stored = await db.draftOf(uid);
      const attempts = [
        draft, { ...draft, revision: 3 }, { ...draft, revision: null },
        { draft_id: null, revision: 2 }, { draft_id: randomUUID(), revision: 2 },
        { ...other.draft },
      ];
      for (const attempt of attempts) {
        await refused(db.callAs(uid, calls.save(attempt, { bio: "lost" })), "PT409");
      }
      assert.deepEqual(await db.draftOf(uid), stored);
      assert.equal((await db.draftOf(other.uid)).bio, "");
    });

    test("a replaced draft does not accept a save meant for the old one", async () => {
      const { uid, slug, draft } = await db.athleteWithDraft();
      await db.as(uid, () => db.run("delete from public.athlete_profile_drafts"));
      await refused(db.callAs(uid, calls.save(draft, { bio: "x" })), "PT409");
      const replaced = await db.callAs(uid, calls.create(fieldsFor(uid, slug)));
      assert.equal(replaced.revision, draft.revision);
      await refused(db.callAs(uid, calls.save(draft, { bio: "x" })), "PT409");
    });

    test("one bad field refuses the whole save", async () => {
      const { uid, draft } = await db.athleteWithDraft();
      const stored = await db.draftOf(uid);
      const bad = [
        {}, null, [], { bio: null }, { bio: 5 }, { height_in: 70.5 }, { slug: "login" },
        { highlight_links: [{ label: "x", url: "javascript:alert(1)" }] },
        { highlight_links: [{ label: "x", url: "http://example.com" }] },
        { design_settings: { ...DEFAULT_DESIGN, accent: "red;}" } },
        { hero_photo_path: `${uid}/profile/abc.jpg` }, { nope: 1 },
        ...PRIVILEGED_KEYS.map((key) => ({ [key]: "x" })),
      ];
      for (const changes of bad) {
        const sent = changes && !Array.isArray(changes) && Object.keys(changes).length > 0
          ? { first_name: "Changed", ...changes } : changes;
        await refused(db.callAs(uid, calls.save(draft, sent)), "23514");
      }
      assert.deepEqual(await db.draftOf(uid), stored);
    });

    test("a stored value that no longer passes does not block other edits", async () => {
      const { uid, draft } = await db.athleteWithDraft();
      await db.run(
        `update public.athlete_profile_drafts set slug = 'admin' where owner_user_id = '${uid}'`
      );
      await db.callAs(uid, calls.save(draft, { bio: "fine" }));
      assert.equal((await db.draftOf(uid)).bio, "fine");
    });
  });

  describe("the published page", () => {
    test("no draft operation changes it", async () => {
      const { uid, slug, draft } = await db.athleteWithDraft();
      const live = await db.publish(uid);
      const page = await db.publicPage(slug);
      assert.equal(page.length, 1);
      assert.equal(Object.keys(page[0]).length, 18);

      await db.callAs(uid, calls.save(draft, {
        slug: "moved-away", bio: "private", hero_photo_path: `${uid}/hero/private.jpg`,
      }));
      await refused(db.callAs(uid, calls.save(draft, { bio: "stale" })), "PT409");
      await db.callAs(uid, calls.create(fieldsFor(uid, slug, { bio: "again" })));
      await db.as(uid, () => db.run("delete from public.athlete_profile_drafts"));
      await db.callAs(uid, calls.create(fieldsFor(uid, slug, { bio: "rebuilt" })));

      assert.deepEqual(await db.liveOf(uid), live);
      assert.deepEqual(await db.publicPage(slug), page);
      assert.deepEqual(await db.publicPage("moved-away"), []);
      for (const [path, expected] of [["private", false], ["public", true]]) {
        const answer = await db.callAs(
          { role: "anon" }, `public.is_publicly_referenced_media('${uid}/hero/${path}.jpg')`
        );
        assert.equal(answer, expected);
      }
    });

    test("clients cannot write the live table, and can still unpublish and delete", async () => {
      const { uid, slug } = await db.athleteWithDraft();
      await db.publish(uid);
      await db.as(uid, async () => {
        await refused(db.run("update public.athlete_profiles set bio = 'x'"), "42501");
        await refused(
          db.run(`insert into public.athlete_profiles (owner_user_id, slug) values ('${uid}', 'x')`),
          "42501"
        );
      });
      assert.equal(await db.callAs(uid, calls.unpublish()), true);
      assert.deepEqual(await db.publicPage(slug), []);
      await db.as(uid, () => db.run("delete from public.athlete_profiles"));
      assert.equal(await db.liveOf(uid), undefined);
    });
  });

  describe("who can reach a draft", () => {
    test("only its owner can read or delete it", async () => {
      const a = await db.athleteWithDraft();
      const b = await db.athleteWithDraft();
      const seen = (who) =>
        db.as(who, () => db.rows("select owner_user_id from public.athlete_profile_drafts"));
      assert.deepEqual(await seen(a.uid), [{ owner_user_id: a.uid }]);
      assert.deepEqual(await seen(b.uid), [{ owner_user_id: b.uid }]);
      assert.deepEqual(await seen({ role: "authenticated" }), []);
      await refused(seen({ role: "anon" }), "42501");
      await refused(seen({ role: "service_role" }), "42501");

      await db.as(b.uid, () => db.run("delete from public.athlete_profile_drafts"));
      assert.ok(await db.draftOf(a.uid));
      assert.equal(await db.draftOf(b.uid), undefined);
    });

    test("no client writes any table directly", async () => {
      const { uid } = await db.athleteWithDraft();
      for (const role of ["anon", "authenticated", "service_role"]) {
        await db.as({ role, uid }, async () => {
          const statements = [
            "update public.athlete_profile_drafts set revision = 9",
            `insert into public.athlete_profile_drafts (owner_user_id, slug, design_settings)
             values ('${uid}', 'x', '{}')`,
            "truncate public.athlete_profile_drafts",
            ...["pilot_invites", "account_deletions"].flatMap((table) => [
              `select * from public.${table}`,
              `delete from public.${table}`,
              `update public.${table} set owner_user_id = null`,
              `insert into public.${table} default values`,
              `truncate public.${table}`,
            ]),
          ];
          for (const statement of statements) await refused(db.run(statement), "42501");
        });
      }
    });

    test("a signed-out caller, or one with no identity, is refused", async () => {
      const draft = { draft_id: randomUUID(), revision: 1 };
      for (const expression of [calls.create(BASE), calls.save(draft, { bio: "x" })]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          await refused(db.callAs({ role }, expression), "42501");
        }
      }
    });
  });

  describe("who may have a draft", () => {
    test("uninvited, unattested, minor, declined, deleted and revoked are refused", async () => {
      const uninvited = await db.user();
      const unattested = await db.user();
      await db.invite(unattested.email);

      // Attested before invitations existed, so never claimed one.
      const unclaimed = await db.user();
      await db.run(`insert into public.athlete_participation
        (owner_user_id, bracket, status, attestation_version, terms_version, privacy_version)
        values ('${unclaimed.uid}', 'adult', 'approved', ${VERSIONS})`);

      const minors = [];
      for (const status of ["approved", "declined", "revoked"]) {
        const minor = await db.athlete();
        await db.run(`update public.athlete_participation set
          bracket = 'minor', status = '${status}', attestation_version = null,
          terms_version = null, privacy_version = null, guardian_email = 'g@example.com',
          request_generation = 1, requested_at = now(), expires_at = now(), decided_at = now(),
          guardian_copy_version = 'v1', request_terms_version = 'v1', request_privacy_version = 'v1'
          where owner_user_id = '${minor.uid}'`);
        minors.push(minor);
      }

      const softDeleted = await db.athlete();
      await db.run(`update auth.users set deleted_at = now() where id = '${softDeleted.uid}'`);
      const gone = await db.athlete();
      await db.run(`delete from auth.users where id = '${gone.uid}'`);
      const revoked = await db.athlete();
      await db.call(`private.revoke_pilot_invite('${revoked.email}')`);

      for (const who of [uninvited, unattested, unclaimed, ...minors, softDeleted, gone, revoked]) {
        await refused(db.callAs(who.uid, calls.create(fieldsFor(who.uid, "never-made"))), "42501");
        assert.equal(await db.draftOf(who.uid), undefined);
        assert.equal(await db.liveOf(who.uid), undefined);
        for (const name of ["retention", "publication"]) {
          assert.equal(await db.callAs(who.uid, `public.participation_allows_${name}()`), false);
        }
      }
    });

    test("losing eligibility stops saves, not reading, unpublishing or deleting", async () => {
      const { uid, email, slug, draft } = await db.athleteWithDraft();
      await db.publish(uid);
      assert.equal(await db.callAs(uid, "public.participation_allows_retention()"), true);
      assert.equal(await db.call(`private.revoke_pilot_invite(' ${email.toUpperCase()} ')`), "revoked");
      assert.deepEqual(await db.publicPage(slug), []);
      const stored = await db.draftOf(uid);

      await refused(db.callAs(uid, calls.save(draft, { bio: "x" })), "42501");
      await refused(db.callAs(uid, calls.create(fieldsFor(uid, slug))), "42501");
      assert.deepEqual(await db.draftOf(uid), stored);
      assert.equal(await db.callAs(uid, calls.status()), "revoked");
      assert.equal(await db.callAs(uid, calls.attest()), "refused");
      assert.equal(await db.callAs(uid, calls.accept("'v2', 'v2', 'v2'")), "refused");
      assert.equal(await db.callAs(uid, calls.unpublish()), true);
      assert.equal(await db.call(`private.revoke_pilot_invite('${email}')`), "already_revoked");

      await db.as(uid, async () => {
        assert.equal((await db.rows("select 1 as n from public.athlete_profile_drafts")).length, 1);
        await db.run("delete from public.athlete_profile_drafts");
        await db.run("delete from public.athlete_profiles");
      });
      assert.equal(await db.draftOf(uid), undefined);
      assert.equal(await db.liveOf(uid), undefined);
    });
  });

  describe("claiming an invitation", () => {
    const inviteOf = async (email) =>
      (await db.rows("select owner_user_id, revoked_at from public.pilot_invites where email = $1", [email]))[0];
    const events = async (uid) =>
      (await db.rows("select event_type from public.participation_events where owner_user_id = $1", [uid]))
        .map((row) => row.event_type);

    test("claim, retry and a newer bundle", async () => {
      const { uid, email } = await db.user(`Mixed.${randomUUID()}@Example.com`);
      assert.equal(await db.callAs(uid, calls.status()), "not_invited");
      assert.equal(await db.callAs(uid, calls.attest()), "refused");
      await db.invite(email.toLowerCase());
      assert.equal(await db.callAs(uid, calls.status()), "absent");
      assert.equal(await db.callAs(uid, calls.attest("'v1', ' ', 'v1'")), "refused");
      assert.equal((await inviteOf(email.toLowerCase())).owner_user_id, null);

      assert.equal(await db.callAs(uid, calls.attest()), "initialized");
      assert.equal((await inviteOf(email.toLowerCase())).owner_user_id, uid);
      assert.equal(await db.callAs(uid, calls.status()), "adult_approved");
      assert.equal(await db.callAs(uid, calls.attest()), "already_initialized");
      assert.equal(
        await db.callAs(uid, calls.attest("'v2', 'v1', 'v1'")),
        "already_initialized_acceptance_outdated"
      );
      assert.deepEqual(await events(uid), ["adult_attested"]);
      assert.equal(await db.callAs(uid, calls.accept("'v2', 'v1', 'v1'")), "recorded");
      assert.equal(await db.callAs(uid, calls.accept(VERSIONS)), "already_recorded");
      assert.deepEqual(await events(uid), ["adult_attested", "acceptance_recorded"]);
    });

    test("an unconfirmed address, a look-alike or a used invitation claims nothing", async () => {
      const unconfirmed = await db.user(undefined, { confirmed: false });
      await db.invite(unconfirmed.email);
      assert.equal(await db.callAs(unconfirmed.uid, calls.status()), "not_invited");
      assert.equal(await db.callAs(unconfirmed.uid, calls.attest()), "refused");

      // U+212A KELVIN SIGN lower-cases to "k" in many locales.
      await db.invite("kelvin@example.com");
      const alike = await db.user("Kelvin@example.com");
      assert.equal(await db.callAs(alike.uid, calls.attest()), "refused");

      const first = await db.athlete();
      const second = await db.user(first.email);
      assert.equal(await db.callAs(second.uid, calls.status()), "not_invited");
      assert.equal(await db.callAs(second.uid, calls.attest()), "refused");
      assert.equal((await inviteOf(first.email)).owner_user_id, first.uid);
    });

    test("a revoked invitation cannot be claimed, or escaped with another address", async () => {
      const early = await db.user();
      await db.invite(early.email);
      assert.equal(await db.call(`private.revoke_pilot_invite('${early.email}')`), "revoked");
      assert.equal(await db.callAs(early.uid, calls.status()), "revoked");
      assert.equal(await db.callAs(early.uid, calls.attest()), "refused");

      const late = await db.athlete();
      await db.call(`private.revoke_pilot_invite('${late.email}')`);
      const fresh = `${randomUUID()}@example.com`;
      await db.invite(fresh);
      await db.run(`update auth.users set email = '${fresh}' where id = '${late.uid}'`);
      assert.equal(await db.callAs(late.uid, calls.attest()), "refused");
      assert.equal((await inviteOf(fresh)).owner_user_id, null);
      await refused(db.call("private.revoke_pilot_invite('nobody@example.com')"), "P0002");
    });

    test("a minor's record is refused and the invitation stays free", async () => {
      const { uid, email } = await db.user();
      await db.invite(email);
      await db.run(`insert into public.athlete_participation
        (owner_user_id, bracket, status, guardian_email, token_hash, request_generation,
         requested_at, expires_at, guardian_copy_version, request_terms_version, request_privacy_version)
        values ('${uid}', 'minor', 'pending', 'g@example.com', '\\x00', 1,
         now(), now() + interval '1 day', 'v1', 'v1', 'v1')`);
      assert.equal(await db.callAs(uid, calls.status()), "minor_pending");
      assert.equal(await db.callAs(uid, calls.attest()), "refused");
      assert.equal((await inviteOf(email)).owner_user_id, null);
    });

    test("a claimed invitation cannot be edited by hand", async () => {
      const { uid, email } = await db.athlete();
      const free = `${randomUUID()}@example.com`;
      await db.invite(free);
      const where = `where email = '${email}'`;
      for (const statement of [
        `delete from public.pilot_invites ${where}`,
        `update public.pilot_invites set owner_user_id = null ${where}`,
        `update public.pilot_invites set owner_user_id = '${randomUUID()}' ${where}`,
        `update public.pilot_invites set email = 'new@example.com' ${where}`,
        `update public.pilot_invites set revoked_at = now() ${where}`,
        `update public.pilot_invites set owner_user_id = '${randomUUID()}' where email = '${free}'`,
        `insert into public.pilot_invites (email, owner_user_id) values ('z@example.com', '${randomUUID()}')`,
      ]) {
        await refused(db.run(statement), "42501");
      }
      await db.call(`private.revoke_pilot_invite('${email}')`);
      await refused(db.run(`update public.pilot_invites set revoked_at = null ${where}`), "42501");
      assert.equal((await inviteOf(email)).owner_user_id, uid);

      // An unclaimed one is the founders' to edit.
      await db.run(`update public.pilot_invites set revoked_at = now() where email = '${free}'`);
      await db.run(`update public.pilot_invites set revoked_at = null where email = '${free}'`);
      await db.run(`delete from public.pilot_invites where email = '${free}'`);
      await refused(db.invite("Upper@example.com"), "23514");
      await refused(db.invite(" space@example.com"), "23514");
    });
  });

  describe("deleting an account", () => {
    test("opening one stops everything, and the fence outlives the account", async () => {
      const { uid, email, slug, draft } = await db.athleteWithDraft();
      await db.publish(uid);
      assert.equal(await db.openDeletion(uid), "opened");
      assert.equal(await db.openDeletion(uid), "already_open");
      assert.deepEqual(await db.publicPage(slug), []);
      assert.equal(await db.callAs(uid, calls.status()), "revoked");
      await refused(db.callAs(uid, calls.save(draft, { bio: "x" })), "42501");
      assert.equal(await db.callAs(uid, calls.attest()), "refused");
      assert.ok(await db.draftOf(uid), "opening a deletion must not delete by itself");

      await db.run(`delete from auth.users where id = '${uid}'`);
      assert.equal(await db.draftOf(uid), undefined);
      assert.equal(await db.liveOf(uid), undefined);
      // A token issued earlier still names the deleted account.
      await refused(db.callAs(uid, calls.create(fieldsFor(uid, slug))), "42501");
      const open = await db.rows(
        "select closed_at from public.account_deletions where owner_user_id = $1", [uid]
      );
      assert.deepEqual(open, [{ closed_at: null }]);

      // The same person signing up again does not get the old invitation back.
      const again = await db.user(email);
      assert.equal(await db.callAs(again.uid, calls.attest()), "refused");
    });

    // Opening a deletion also revokes the invitation, which would hide a missing fence.
    // These two cases have no revoked invitation, so only the open record can refuse.
    test("the open record is enough by itself", async () => {
      const waiting = await db.user();
      await db.invite(waiting.email);
      assert.equal(await db.openDeletion(waiting.uid), "opened");
      assert.equal(await db.callAs(waiting.uid, calls.status()), "revoked");
      assert.equal(await db.callAs(waiting.uid, calls.attest()), "refused");

      const { uid, draft } = await db.athleteWithDraft();
      await db.run(openRecordOnly(uid));
      await refused(db.callAs(uid, calls.save(draft, { bio: "x" })), "42501");
      assert.equal(await db.callAs(uid, "public.participation_allows_retention()"), false);
      assert.equal(await db.callAs(uid, calls.accept("'v2', 'v2', 'v2'")), "refused");
    });

    test("opening a closed deletion opens it again", async () => {
      const { uid, email } = await db.user();
      await db.invite(email);
      await db.call(`private.open_account_deletion('${uid}')`);
      await db.run(closeRecordOnly(`owner_user_id = '${uid}'`, "opened_at = '2000-01-01', closed_at = now()"));
      assert.equal(await db.openDeletion(uid), "opened");
      // The wait for late uploads is counted from this time, so it must not be the old one.
      const [record] = await db.rows(
        `select closed_at, opened_at > now() - interval '1 hour' as recent
         from public.account_deletions where owner_user_id = $1`, [uid]
      );
      assert.deepEqual(record, { closed_at: null, recent: true });
      assert.equal(await db.callAs(uid, calls.attest()), "refused");
    });

    test("one can be opened after the Auth user is already gone", async () => {
      const { uid } = await db.athlete();
      await db.run(`delete from auth.users where id = '${uid}'`);
      assert.equal(await db.openDeletion(uid), "opened");
    });

    test("an unknown or missing account is refused", async () => {
      await refused(db.call(`private.open_account_deletion('${randomUUID()}')`), "P0002");
      await refused(db.call("private.open_account_deletion(null)"), "22004");
    });
  });

  describe("permissions", () => {
    const CLIENT_FUNCTIONS = [
      "create_profile_draft", "initialize_adult_participation", "participation_allows_publication",
      "participation_allows_retention", "participation_status", "record_acceptance_bundle",
      "save_profile_draft",
    ];

    test("grants are exactly the intended ones", async () => {
      const tables = await db.rows(`
        select c.relname::text as name, c.relrowsecurity as rls, r.role,
          array(select p from unnest(array['select', 'insert', 'update', 'delete', 'truncate',
                  'references', 'trigger']) as p
                where has_table_privilege(r.role, c.oid, p)) as granted
        from pg_class c cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        where c.oid in ('public.athlete_profile_drafts'::regclass,
          'public.pilot_invites'::regclass, 'public.account_deletions'::regclass)`);
      assert.equal(tables.length, 9);
      for (const { name, rls, role, granted } of tables) {
        assert.equal(rls, true, name);
        const own = name === "athlete_profile_drafts" && role === "authenticated";
        assert.deepEqual(granted, own ? ["select", "delete"] : [], `${role} ${name}`);
      }
      const live = await db.rows(`
        select p, has_table_privilege('authenticated', 'public.athlete_profiles', p) as granted
        from unnest(array['select', 'insert', 'update', 'delete']) as p`);
      assert.deepEqual(live.filter((row) => row.granted).map((row) => row.p), ["select", "delete"]);
    });

    test("only the client functions can be called, by signed-in users only", async () => {
      const functions = await db.rows(`
        select p.proname::text as name, p.pronamespace::regnamespace::text as schema, r.role,
          p.prosecdef as definer, p.proconfig as config,
          has_function_privilege(r.role, p.oid, 'execute') as execute
        from pg_proc p cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        where p.pronamespace = 'private'::regnamespace
          or (p.pronamespace = 'public'::regnamespace and p.proname = any ($1::text[]))`,
        [`{${CLIENT_FUNCTIONS.join(",")}}`]);
      const isPublic = (row) => row.schema === "public";
      assert.equal(functions.filter(isPublic).length, CLIENT_FUNCTIONS.length * 3);
      for (const row of functions) {
        assert.equal(row.execute, isPublic(row) && row.role === "authenticated", `${row.role} ${row.name}`);
        // The second runs for whoever changes an address, and cannot be called: see the line above.
        assert.equal(row.definer, isPublic(row) || row.name === "shut_out_changed_address", row.name);
        assert.deepEqual(row.config, ['search_path=""'], row.name);
      }
    });

    test("no client function takes a user id", async () => {
      const rows = await db.rows(`
        select proname::text as name, pg_get_function_identity_arguments(oid) as arguments
        from pg_proc where pronamespace = 'public'::regnamespace
          and proname in ('create_profile_draft', 'save_profile_draft') order by proname`);
      assert.deepEqual(rows, [
        { name: "create_profile_draft", arguments: "p_fields jsonb" },
        {
          name: "save_profile_draft",
          arguments: "p_draft_id uuid, p_expected_revision integer, p_changes jsonb",
        },
      ]);
    });
  });
}
