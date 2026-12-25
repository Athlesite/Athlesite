/**
 * docs/proposals/m1-hosted-role-check.sql, the read-only question a founder asks a hosted project
 * before M1 is tried there: that it runs, that it changes nothing, and that it says no exactly
 * where the audit of db/m1/04 does. In PGlite, with roles made up here.
 *
 * NOT evidence about a hosted project. Nobody has asked one.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { BASE_SQL, CLEANUP_SQL, DESIGN_SQL, INVITATION_SQL, M1_SQL, PROJECT_STATE_SQL, PUBLISHING_SQL, STATUS_SQL } from "./m1-drafts-suite.mjs";

const M1_FILES = [M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, CLEANUP_SQL];

const CHECK_SQL = readFileSync("docs/proposals/m1-hosted-role-check.sql", "utf8");
const storage = "supabase_storage_admin";

/** What it is changed to, how that is undone, and the rows that then say no. */
const DEVIATIONS = [
  [`grant authenticated to ${storage}`, `revoke authenticated from ${storage}`, [6]],
  [`grant authenticator to ${storage} with admin option`, `revoke admin option for authenticator from ${storage}`, [6]],
  [`grant authenticator to test_group; grant test_group to ${storage}`, `revoke test_group from ${storage}; revoke authenticator from test_group`, [5, 6]],
  ["grant authenticator to test_group", "revoke authenticator from test_group", [5]],
  [`grant ${storage} to test_group`, `revoke ${storage} from test_group`, [5]],
  ["grant authenticated to test_group with inherit false", "revoke authenticated from test_group", [5]],
  ["grant migration_owner to test_group", "revoke migration_owner from test_group", [7]],
  ["create role cli_login_postgres noinherit; grant migration_owner to cli_login_postgres", "drop role cli_login_postgres", [7, 8]],
  ["create role cli_login_postgres login", "drop role cli_login_postgres", [8]],
  ["grant pg_write_all_data to test_group", "revoke pg_write_all_data from test_group", [9]],
  [`grant pg_write_all_data to ${storage}`, `revoke pg_write_all_data from ${storage}`, [9]],
  [`alter role ${storage} bypassrls`, `alter role ${storage} nobypassrls`, [10]],
  ["alter role authenticator bypassrls", "alter role authenticator nobypassrls", [10]],
  ["alter role anon bypassrls", "alter role anon nobypassrls", [10]],
  ["grant test_group to authenticated", "revoke test_group from authenticated", [11]],
  // FR1-PREFLIGHT-002. What is already there: the tables, and two functions that M1 replaces in place.
  ...["insert", "update", "delete", "truncate", "references", "trigger"].map((right) =>
    [`grant ${right} on public.athlete_profiles to test_group`, `revoke ${right} on public.athlete_profiles from test_group`, [13]]),
  ["grant update (slug) on public.athlete_profiles to test_group", "revoke update (slug) on public.athlete_profiles from test_group", [13]],
  [`grant update on public.athlete_profiles to ${storage}`, `revoke update on public.athlete_profiles from ${storage}`, [13]],
  ["grant update on public.athlete_participation to test_group", "revoke update on public.athlete_participation from test_group", [13]],
  ["grant insert on public.participation_events to test_group", "revoke insert on public.participation_events from test_group", [13]],
  ["alter table public.athlete_profiles disable row level security", "alter table public.athlete_profiles enable row level security", [14]],
  ["grant execute on function public.initialize_adult_participation(text, text, text) to test_group", "revoke execute on function public.initialize_adult_participation(text, text, text) from test_group", [15]],
];
/**
 * What may already be there under a name M1 uses, or in the schema private. 04 refuses each, and M1 takes
 * none of it away. `make` runs as the role that will own M1, or as the one it names.
 */
const ALREADY_THERE = [
  ...["insert", "update", "delete", "truncate", "references", "trigger", "update (x)"].map((right) =>
    ["create table private.old_notes (x int)", `grant ${right} on private.old_notes to test_group`, "drop table private.old_notes", [17]]),
  ["create table private.old_notes (x int) partition by list (x)", "grant update on private.old_notes to service_role", "drop table private.old_notes", [17]],
  // Everyone may run a new function, unless that is taken away.
  ["create function private.old_helper() returns int language sql as 'select 1'", "", "drop function private.old_helper()", [17]],
  ["create function public.initialize_adult_participation(text) returns text language sql as 'select $1'", "", "drop function public.initialize_adult_participation(text)", [15]],
  ["create function public.initialize_adult_participation(text, text) returns text language sql as 'select $1'",
    "revoke all on function public.initialize_adult_participation(text, text) from public; grant execute on function public.initialize_adult_participation(text, text) to service_role",
    "drop function public.initialize_adult_participation(text, text)", [15]],
  ["create function public.record_acceptance_bundle() returns int language sql as 'select 1'", "", "drop function public.record_acceptance_bundle()", [15]],
  ["create function public.commit_publication(uuid) returns int language sql as 'select 1'", "", "drop function public.commit_publication(uuid)", [15]],
  ["create function public.publisher_may_delete() returns int language sql as 'select 1'", "", "drop function public.publisher_may_delete()", [15]],
  // Somebody else's: it runs with that role's powers.
  ["reset role; create function public.initialize_adult_participation(text) returns text language sql as 'select $1'",
    "revoke all on function public.initialize_adult_participation(text) from public, anon, authenticated, service_role; alter function public.initialize_adult_participation(text) owner to test_group",
    "reset role; drop function public.initialize_adult_participation(text)", [15]],
  ["reset role; create function private.old_helper() returns int language sql as 'select 1'",
    "revoke all on function private.old_helper() from public; alter function private.old_helper() owner to test_group", "reset role; drop function private.old_helper()", [17]],
];
/** Here the check asks for more than 04: nobody else has any business in that schema. */
const STRICTER = [
  ["create table private.old_notes (x int)", "grant select on private.old_notes to test_group", "drop table private.old_notes", [17]],
  ["create table private.old_notes (x int)", "grant select (x) on private.old_notes to authenticated", "drop table private.old_notes", [17]],
  ["reset role; create table private.old_notes (x int); alter table private.old_notes owner to test_group", "", "reset role; drop table private.old_notes", [17]],
];
/** FR1-PREFLIGHT-002-B. Stricter too, and the audit of 04 has nothing against it: it goes by the name, and athletes may. */
const ONLY_ATHLETES = ["initialize_adult_participation(text)", "record_acceptance_bundle(int)", "begin_publication(text)"].map((name) => [
  `create function public.${name} returns int language sql as 'select 1'`,
  `revoke all on function public.${name} from public, anon, service_role; grant execute on function public.${name} to authenticated`,
  `drop function public.${name}`, [15]]);
/**
 * FR1-PREFLIGHT-002-A. The owner's own, granted to nobody unexpected, but under a name M1 needs free: the statement, how it
 * is undone, what row 18 must name, and the error with which M1's own files then stop.
 */
const NAME_TAKEN = [
  ["create function public.commit_publication(uuid, uuid) returns int language sql as 'select 1'", "drop function public.commit_publication(uuid, uuid)", "function public.commit_publication(uuid,uuid)", "42723"],
  ["create function private.has_visible_character(text) returns int language sql as 'select 1'; revoke all on function private.has_visible_character(text) from public", "drop function private.has_visible_character(text)", "function private.has_visible_character(text)", "42723"],
  ["create function public.publication_status(a uuid, b uuid, c int, d uuid, e int, f text) returns int language sql as 'select 1'; revoke all on function public.publication_status(uuid, uuid, int, uuid, int, text) from public", "drop function public.publication_status(uuid, uuid, int, uuid, int, text)", "function public.publication_status(uuid,uuid,integer,uuid,integer,text)", "42723"],
  // What 09 adds. F8 of the review of the publisher.
  ["create function public.sweep_mark(uuid) returns int language sql as 'select 1'; revoke all on function public.sweep_mark(uuid) from public", "drop function public.sweep_mark(uuid)", "function public.sweep_mark(uuid)", "42723"],
  ["create function private.media_present(text) returns int language sql as 'select 1'; revoke all on function private.media_present(text) from public", "drop function private.media_present(text)", "function private.media_present(text)", "42723"],
  ["create table private.media_cleanup (x int)", "drop table private.media_cleanup", "relation private.media_cleanup", "42P07"],
  ["create table public.published_media (x int)", "drop table public.published_media", "relation public.published_media", "42P07"],
  ["create view public.pilot_invites as select 1 as x", "drop view public.pilot_invites", "relation public.pilot_invites", "42P07"],
  ["create type public.publishing_switch as enum ('on')", "drop type public.publishing_switch", "type public.publishing_switch", "42710"],
  ["create sequence private.project_state", "drop sequence private.project_state", "relation private.project_state", "42P07"],
  ["create table public.old_notes (x int); create index published_media_one_live on public.old_notes (x)", "drop table public.old_notes", "relation public.published_media_one_live", "42P07"],
  ["alter table public.athlete_profiles add column revision int", "alter table public.athlete_profiles drop column revision", "column public.athlete_profiles.revision", "42701"],
  ["alter table public.athlete_profiles add constraint athlete_profiles_sizes check (true)", "alter table public.athlete_profiles drop constraint athlete_profiles_sizes", "constraint athlete_profiles_sizes on public.athlete_profiles", "42710"],
  ["create trigger count_profile_revision before update on public.athlete_profiles for each row execute function public.set_updated_at()", "drop trigger count_profile_revision on public.athlete_profiles", "trigger count_profile_revision on public.athlete_profiles", "42710"],
];
/** The right to add a schema to the database, written by hand: PGlite cannot run GRANT for the database it is in. */
const mayAddSchemas = (entry) => `update pg_database set datacl = '{=c/postgres,postgres=CTc/postgres,${entry}}' where datname = current_database();`;
/** PREFLIGHT-01 and -02 of the review of 2026-12-24: what M1 replaces, and where it creates. How it is undone, the rows, and M1's own error. */
const initialize = "public.initialize_adult_participation(text, text, text)";
const remade = (parameters, result = "text") => `drop function ${initialize}; create function public.initialize_adult_participation(${parameters}) returns ${result} language sql as $$ select ${result === "text" ? "'x'" : "1"} $$; revoke all on function ${initialize} from public`;
const NOT_AS_EXPECTED = [
  [remade("p_attestation text, p_terms_version text, p_privacy_version text"), [19], "42P13"],
  [remade("p_attestation_version text, p_terms_version text, p_privacy_version text", "int"), [19], "42P13"],
  // PREFLIGHT-01, -02 and -03 of the review of 2026-12-25. The first two passed here, and the last two were an error instead of an answer.
  [remade("p_attestation_version text, p_terms_version text, p_privacy_version text default 'x'"), [19], "42P13"],
  [`reset role; create schema private authorization migration_owner; ${mayAddSchemas("anon=c/postgres")} set role migration_owner`, [20], "42501"],
  ["reset role; create schema private authorization migration_owner; revoke create on schema private from migration_owner; set role migration_owner", [20], "42501"],
  ["reset role; create schema private authorization migration_owner; revoke usage on schema private from migration_owner; set role migration_owner", [20], "42501"],
  ["reset role; revoke usage on schema auth from migration_owner; set role migration_owner", [12], "42501"],
  ["reset role; revoke usage on schema public from migration_owner, public; set role migration_owner", [20], "42501"],
  ["reset role; create schema private authorization test_group; set role migration_owner", [20], "42501"],
  ["reset role; revoke create on schema public from migration_owner; set role migration_owner", [20], "42501"],
  [`reset role; ${mayAddSchemas("anon=c/postgres")} set role migration_owner`, [20], "42501"],
  // F7 and F8 of the review of the publisher: a role to which Storage's policies apply, and its table is somebody else's.
  ["reset role; alter table storage.objects enable row level security; alter table storage.objects owner to test_group; grant select on storage.objects to migration_owner; alter role migration_owner nobypassrls; set role migration_owner", [21], "42501"],
  ["reset role; alter table storage.objects owner to test_group; set role migration_owner", [21], "42501"],
  ["reset role; revoke usage on schema storage from migration_owner; set role migration_owner", [21], "42501"],
  [`drop function ${initialize}`, [19], null], // M1 would make it again. That it is gone is reason enough to stop.
];
/** Rights that 04 takes away itself, so they are no reason to stop. Afterwards they are. */
const REMOVED_BY_M1 = [
  "grant update on public.athlete_profiles to service_role", "grant insert (slug) on public.athlete_profiles to anon",
  "grant update on public.athlete_participation to service_role", "grant trigger on public.athlete_profiles to public",
];

describe("the read-only role check for a hosted project", () => {
  let db;
  before(async () => {
    const [platform, ...migrations] = BASE_SQL;
    db = new PGlite();
    await db.exec(platform);
    await db.exec(`
      create role migration_owner createrole bypassrls;
      ${mayAddSchemas("migration_owner=C/postgres")}
      grant create, usage on schema public to migration_owner;
      grant usage on schema auth, storage, supabase_migrations to migration_owner;
      grant select on supabase_migrations.schema_migrations to migration_owner;
      grant select, references, trigger on auth.users to migration_owner;
      alter table storage.buckets owner to migration_owner;
      alter table storage.objects owner to migration_owner;
      create role authenticator noinherit;
      grant anon, authenticated, service_role to authenticator;
      create role ${storage} noinherit createrole;
      grant authenticator to ${storage};
      create role test_group;
      set role migration_owner;
    `);
    for (const sql of migrations) await db.exec(sql);
    await db.exec("reset role");
  });
  after(() => db?.close());

  async function answers(role = "migration_owner") {
    await db.exec(`set role ${role}`);
    try {
      const rows = (await db.exec(CHECK_SQL)).flatMap((result) => result.rows);
      assert.equal(rows.length, 21);
      return rows;
    } finally {
      await db.exec("reset role");
    }
  }
  /** The numbers of the rows that say no, asked as the role that will own M1. */
  const refusedRows = async (role) => (await answers(role)).flatMap(({ ok }, at) => (ok === true ? [] : [at + 1]));
  const taken = async () => (await answers())[17].found;
  const asOwner = async (...steps) => {
    await db.exec("set role migration_owner");
    try {
      for (const sql of steps) if (sql) await db.exec(sql);
    } finally {
      await db.exec("reset role");
    }
  };
  const audit = async () =>
    (await db.query("select private.unexpected_writers() || private.unexpected_callers() as found")).rows[0].found;

  test("it only reads: one read-only transaction that is rolled back", () => {
    const code = CHECK_SQL.replace(/--.*$/gm, "").trim();
    const statements = code.split(";").map((part) => part.trim()).filter(Boolean);
    assert.equal(statements.length, 3);
    assert.deepEqual([statements[0], statements[2]], ["begin transaction read only", "rollback"]);
    assert.match(statements[1], /^with\b/);
    // Names of rights stand in quotes there, and are only compared with.
    assert.doesNotMatch(code.replace(/'(?:[^']|'')*'/g, "text"), /\b(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|call|do|copy|set_config)\b/i);
    assert.doesNotMatch(CHECK_SQL, /supabase\.(co|com)|https?:/i);
  });

  test("before M1, the membership the founder reported passes, and every other kind is a no", async () => {
    assert.deepEqual(await refusedRows(), []);
    for (const [change, undo, rows] of DEVIATIONS) {
      await db.exec(change);
      assert.deepEqual(await refusedRows(), rows, change);
      await db.exec(undo);
      assert.deepEqual(await refusedRows(), [], undo);
    }
    for (const table of ["athlete_participation", "participation_events"]) {
      await db.exec(`alter table public.${table} disable row level security`);
      assert.deepEqual(await refusedRows(), [14], table);
      await db.exec(`alter table public.${table} enable row level security`);
    }
    // What the new tables and functions would be born with.
    for (const what of ["insert on tables", "execute on functions"]) {
      for (const where of ["", " in schema public"]) {
        await db.exec(`alter default privileges for role migration_owner${where} grant ${what} to test_group`);
        assert.deepEqual(await refusedRows(), [16], what + where);
        await db.exec(`alter default privileges for role migration_owner${where} revoke ${what} from test_group`);
      }
    }
    // The platform's own default grants, which M1 takes back table by table.
    await db.exec(`alter default privileges for role migration_owner in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges for role migration_owner in schema public grant all on functions to anon, authenticated, service_role`);
    for (const grant of REMOVED_BY_M1) await db.exec(grant);
    assert.deepEqual(await refusedRows(), []);
    // Asked by a superuser it is the wrong question, and says so.
    assert.ok((await refusedRows("postgres")).includes(1));
  });

  // FR1-PREFLIGHT-002.
  test("before M1, what is already in private, or shares a name with M1's functions, is looked at", async () => {
    await db.exec("create schema private authorization migration_owner");
    assert.deepEqual(await refusedRows(), [], "an empty schema is no reason");
    for (const [make, grant, undo, rows] of [...ALREADY_THERE, ...STRICTER, ...ONLY_ATHLETES]) {
      await asOwner(make, grant);
      assert.deepEqual(await refusedRows(), rows, `${make}; ${grant}`);
      await asOwner(undo);
      assert.deepEqual(await refusedRows(), [], undo);
    }
    // Nobody else's business, so no reason: the owner's own, and a function of another name.
    await asOwner("create table private.old_notes (x int); create function private.old_helper() returns int language sql as 'select 1'; revoke all on function private.old_helper() from public",
      "create function public.something_else() returns int language sql as 'select 1'");
    assert.deepEqual(await refusedRows(), []);
    await asOwner("drop table private.old_notes; drop function private.old_helper(); drop function public.something_else()");
    await db.exec("drop schema private");
  });

  // Neither case of the review needs an unexpected grant: rows 1 to 17 have nothing against them.
  test("before M1, whatever already has a name M1 needs free is named, and M1 does stop there", async () => {
    await db.exec("create schema private authorization migration_owner");
    for (const [make, undo, what, code] of NAME_TAKEN) {
      await asOwner(make);
      assert.deepEqual([await refusedRows(), await taken()], [[18], what], make);
      // As in the next test: a superuser for this step only.
      await db.exec("alter role migration_owner superuser; begin; set local role migration_owner");
      const stopped = await (async () => { for (const sql of M1_FILES) await db.exec(sql); })().then(() => null, (error) => error);
      await db.exec("rollback; alter role migration_owner nosuperuser");
      assert.equal(stopped?.code, code, `${make}: ${stopped?.message}`);
      await asOwner(undo);
      assert.deepEqual([await refusedRows(), await taken()], [[], null], undo);
    }
    // Somebody else's, and everyone may run it: the same answer.
    await db.exec("create function public.commit_publication(uuid, uuid) returns int language sql as 'select 1'; alter function public.commit_publication(uuid, uuid) owner to test_group");
    assert.deepEqual(await refusedRows(), [18]);
    await db.exec("drop function public.commit_publication(uuid, uuid)");
    // Other arguments do not stand in the way, in the schema where nobody may run them.
    await asOwner("create function private.has_visible_character(int) returns int language sql as 'select 1'; revoke all on function private.has_visible_character(int) from public");
    assert.deepEqual(await refusedRows(), []);
    await asOwner("drop function private.has_visible_character(int)");
    // What M1 replaces in place is there today, and must be.
    assert.notEqual((await db.query("select to_regprocedure('public.initialize_adult_participation(text,text,text)') as there")).rows[0].there, null);
    await db.exec("drop schema private");
  });

  test("before M1, a function it replaces that is not as it was made, or a schema it may not add to, is named, and M1 does stop there", async () => {
    for (const [make, rows, code] of NOT_AS_EXPECTED) {
      await db.exec("begin; set local role migration_owner");
      await db.exec(make);
      // The check brings its own transaction. Here its one query runs inside this one, which is undone afterwards.
      const found = (await db.query(CHECK_SQL.replace(/--.*$/gm, "").split(";")[1])).rows.flatMap(({ ok }, at) => (ok === true ? [] : [at + 1]));
      assert.deepEqual(found, rows, make);
      if (code !== null) {
        const stopped = await (async () => { for (const sql of M1_FILES) await db.exec(sql); })().then(() => null, (error) => error);
        assert.equal(stopped?.code, code, `${make}: ${stopped?.message}`);
      }
      await db.exec("rollback");
    }
    assert.deepEqual(await refusedRows(), []);
  });

  test("the audit of 04 then agrees with every answer", async () => {
    const things = async () => new Set((await db.query(`
      select 'function ' || n.nspname || '.' || p.proname || '(' || replace(replace(oidvectortypes(p.proargtypes), ', ', ','), 'public.', '') || ')' as what
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
      union all
      -- Not the indexes PostgreSQL names for itself: it picks a free name.
      select 'relation ' || n.nspname || '.' || c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private') and not exists (select 1 from pg_constraint k where k.conindid = c.oid and k.contype in ('p', 'u'))
        -- Nor the sequence of an identity column.
        and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'i')
      union all
      select 'column public.athlete_profiles.' || a.attname from pg_attribute a
      where a.attrelid = 'public.athlete_profiles'::regclass and a.attnum > 0 and not a.attisdropped
      union all
      select 'trigger ' || t.tgname || ' on ' || n.nspname || '.' || c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace where not t.tgisinternal and t.tgrelid in ('public.athlete_profiles'::regclass, 'auth.users'::regclass)
    `)).rows.map((row) => row.what));
    const before = await things();
    // PGlite cannot grant the right to add a schema, so it is a superuser for this step only.
    // m1-publishing-postgres.test.mjs applies the files as a role that never is one.
    await db.exec("alter role migration_owner superuser");
    for (const sql of M1_FILES) {
      await db.exec(`begin; set local role migration_owner;\n${sql}\ncommit;`);
    }
    await db.exec("alter role migration_owner nosuperuser");
    assert.deepEqual(await audit(), []);
    assert.deepEqual(await refusedRows(), [3, 18], "M1 is there now");
    // So row 18 now names all that M1 made. Compared with the catalog, it leaves nothing out and invents nothing.
    // Constraints apart, whose names PostgreSQL chooses unless 04 does.
    const named = (await taken()).split(/, (?=function |relation |type |column |constraint |trigger )/);
    const isConstraint = (what) => what.startsWith("constraint ");
    assert.deepEqual(named.filter((what) => !isConstraint(what)).sort(), [...(await things())].filter((what) => !before.has(what)).sort());
    const added = [...PUBLISHING_SQL.matchAll(/add constraint (\w+)/g)].map((m) => `constraint ${m[1]} on public.athlete_profiles`);
    assert.equal(added.length, 3);
    assert.deepEqual(named.filter(isConstraint).sort(), added.sort());
    for (const [change, undo, rows] of DEVIATIONS) {
      await db.exec(change);
      assert.notDeepEqual(await audit(), [], change);
      assert.deepEqual(await refusedRows(), [3, ...rows, 18], change);
      await db.exec(undo);
      assert.deepEqual(await audit(), [], undo);
    }
    for (const [make, grant, undo, rows] of ALREADY_THERE) {
      await asOwner(make, grant);
      assert.notDeepEqual(await audit(), [], `${make}; ${grant}`);
      assert.deepEqual(await refusedRows(), [3, ...rows, 18], `${make}; ${grant}`);
      await asOwner(undo);
      assert.deepEqual(await audit(), [], undo);
    }
    for (const [make, grant, undo, rows] of ONLY_ATHLETES) {
      await asOwner(make, grant);
      assert.deepEqual(await audit(), [], `04 accepts it: ${make}`);
      assert.deepEqual(await refusedRows(), [3, ...rows, 18], `the check does not: ${make}`);
      await asOwner(undo);
    }
  });
});
