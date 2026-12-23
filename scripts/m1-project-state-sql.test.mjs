/**
 * db/m1/06_project_state.sql in PGlite: PostgreSQL 17 compiled to WebAssembly, one connection.
 * NOT evidence about locks or races: those are in m1-project-state-postgres.test.mjs.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { BASE_SQL, INVITATION_SQL, M1_SQL, PROJECT_STATE_SQL, PUBLISHING_SQL } from "./m1-drafts-suite.mjs";
import { projectStateSuite } from "./m1-project-state-suite.mjs";

const before06 = async () => {
  const db = new PGlite();
  for (const sql of [...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL]) await db.exec(sql);
  return db;
};

describe("the project state", () => projectStateSuite(async () => {
  const db = await before06();
  await db.exec(PROJECT_STATE_SQL);
  return {
    query: (select, parameters) => db.query(select, parameters),
    run: (statement) => db.exec(statement),
    close: () => db.close(),
  };
}));

describe("06_project_state.sql", () => {
  let db;
  before(async () => {
    db = await before06();
  });
  after(() => db?.close());

  const uid = "11111111-1111-4111-8111-111111111111";
  const apply = () => db.transaction((tx) => tx.exec(PROJECT_STATE_SQL));
  const state = async () => (await db.query(`
    select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as body, p.proacl::text as acl
    from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
    union all select c.oid::regclass::text, c.relkind::text, c.relacl::text
    from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
    union all select t.tgname::text, pg_get_triggerdef(t.oid), t.tgenabled::text from pg_trigger t where not t.tgisinternal
    order by 1, 2`)).rows.map((row) => JSON.stringify(row));

  test("without it, 05 opens no deletion", async () => {
    await db.exec("insert into auth.users (id) values ('22222222-2222-4222-8222-222222222222')");
    for (const call of ["open_account_deletion('22222222-2222-4222-8222-222222222222')", "settle_deletion_address('33333333-3333-4333-8333-333333333333', 'a@example.com')"]) {
      await assert.rejects(db.exec(`select private.${call}`), { code: "42883" });
    }
    assert.deepEqual((await db.query("select * from public.account_deletions")).rows, []);
  });

  test("is not installed while a deletion is open, also one whose account is gone", async () => {
    await db.exec(`insert into auth.users (id) values ('${uid}'); insert into public.account_deletions (owner_user_id) values ('${uid}'); delete from auth.users where id = '${uid}'`);
    const was = await state();
    await assert.rejects(apply(), { code: "55000", detail: "deletion:open" });
    assert.deepEqual(await state(), was);
    // Nor after someone closed it by hand: nothing proves that it was complete.
    await db.exec("update public.account_deletions set closed_at = now()");
    await assert.rejects(apply(), { code: "55000", detail: "deletion:not-complete" });
    assert.deepEqual(await state(), was);
    await db.exec("delete from public.account_deletions");
  });

  test("changes no function, table or trigger of 01 to 05", async () => {
    const was = await state();
    await apply();
    const now = await state();
    for (const item of was) assert.ok(now.includes(item), item.slice(0, 200));
    // Applied a second time it stops, rather than starting the state again.
    await db.exec("do $$ begin perform private.clear_cutover('m1-install'); end $$");
    await assert.rejects(apply(), { code: "42P07" });
    assert.deepEqual((await db.query("select state from private.project_state")).rows, [{ state: "normal" }]);
  });

  test("the text grants nothing, raises nobody's rights, and takes the row before the owner", () => {
    // guards_off looks at two triggers on auth.users. That is the only mention of the table.
    const code = PROJECT_STATE_SQL.replace(/--.*$/gm, "").replace(/^ +\('auth\.users', 'shut_out_(changed|new)_address', 'O'\),?$/gm, "");
    for (const forbidden of [
      /^\s*grant\b/im, /security\s+definer/i, /\bdrop\b/i, /\bor\s+replace\b/i, /\b(role|policy)\b/i, /\bauth\./i, /\bstorage\./i,
      /\bdisable\b/i, /skip locked|nowait/i, /for key share|for no key update/i,
    ]) {
      assert.doesNotMatch(code, forbidden, String(forbidden));
    }
    for (const name of ["open_account_deletion", "settle_deletion_address"]) {
      const body = INVITATION_SQL.slice(INVITATION_SQL.indexOf(`create function private.${name}(`)).split("$$")[1];
      const first = body.slice(body.indexOf("begin") + 5).trim().split(";").slice(0, 2).map((statement) => statement.trim());
      assert.deepEqual(first, ["perform private.require_deletions_allowed()", "perform private.lock_owner(p_owner)"], name);
    }
    // Who else could end a cutover: nothing in 01 to 05 names the row.
    assert.doesNotMatch([M1_SQL, PUBLISHING_SQL, INVITATION_SQL].join("\n"), /project_state|clear_cutover/);
  });
});
