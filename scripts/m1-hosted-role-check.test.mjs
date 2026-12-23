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
  ["grant pg_write_all_data to test_group", "revoke pg_write_all_data from test_group", [9]],
  [`grant pg_write_all_data to ${storage}`, `revoke pg_write_all_data from ${storage}`, [9]],
  [`alter role ${storage} bypassrls`, `alter role ${storage} nobypassrls`, [10]],
  ["alter role authenticator bypassrls", "alter role authenticator nobypassrls", [10]],
  ["alter role anon bypassrls", "alter role anon nobypassrls", [10]],
  ["grant test_group to authenticated", "revoke test_group from authenticated", [11]],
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
      assert.equal(answers.length, 12);
      return answers.flatMap(({ ok }, at) => (ok === true ? [] : [at + 1]));
    } finally {
      await db.exec("reset role");
    }
  }
  const audit = async () =>
    (await db.query("select private.unexpected_writers() || private.unexpected_callers() as found")).rows[0].found;

  test("it only reads: one read-only transaction that is rolled back", () => {
    const code = CHECK_SQL.replace(/--.*$/gm, "").trim();
    const statements = code.split(";").map((part) => part.trim()).filter(Boolean);
    assert.equal(statements.length, 3);
    assert.deepEqual([statements[0], statements[2]], ["begin transaction read only", "rollback"]);
    assert.match(statements[1], /^with\b/);
    assert.doesNotMatch(code, /\b(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|call|do|copy|set_config)\b/i);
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
    // Asked by a superuser it is the wrong question, and says so.
    assert.ok((await refusedRows("postgres")).includes(1));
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
  });
});
