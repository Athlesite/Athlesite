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
import { BASE_SQL, INVITATION_SQL, M1_SQL, PROJECT_STATE_SQL, PUBLISHING_SQL } from "./m1-drafts-suite.mjs";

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

  /** The numbers of the rows that say no, asked as the role that will own M1. */
  async function refusedRows(role = "migration_owner") {
    await db.exec(`set role ${role}`);
    try {
      const answers = (await db.exec(CHECK_SQL)).flatMap(({ rows }) => rows);
      assert.equal(answers.length, 17);
      return answers.flatMap(({ ok }, at) => (ok === true ? [] : [at + 1]));
    } finally {
      await db.exec("reset role");
    }
  }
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
    for (const [make, grant, undo, rows] of [...ALREADY_THERE, ...STRICTER]) {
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

  test("the audit of 04 then agrees with every answer", async () => {
    // PGlite cannot grant the right to add a schema, so it is a superuser for this step only.
    // m1-publishing-postgres.test.mjs applies the files as a role that never is one.
    await db.exec("alter role migration_owner superuser");
    for (const sql of [M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL]) {
      await db.exec(`begin; set local role migration_owner;\n${sql}\ncommit;`);
    }
    await db.exec("alter role migration_owner nosuperuser");
    assert.deepEqual(await audit(), []);
    assert.deepEqual(await refusedRows(), [3], "M1 is there now");
    for (const [change, undo, rows] of DEVIATIONS) {
      await db.exec(change);
      assert.notDeepEqual(await audit(), [], change);
      assert.deepEqual(await refusedRows(), [3, ...rows], change);
      await db.exec(undo);
      assert.deepEqual(await audit(), [], undo);
    }
    for (const [make, grant, undo, rows] of ALREADY_THERE) {
      await asOwner(make, grant);
      assert.notDeepEqual(await audit(), [], `${make}; ${grant}`);
      assert.deepEqual(await refusedRows(), [3, ...rows], `${make}; ${grant}`);
      await asOwner(undo);
      assert.deepEqual(await audit(), [], undo);
    }
  });
});
