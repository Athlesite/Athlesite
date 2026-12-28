/**
 * db/m1/03_reserve_studio_lab_slug.sql is a forward-only correction: it adds one reserved name by replacing one function, and
 * leaves the frozen files, every earlier name, and every privilege alone. PGlite (PostgreSQL 17 in WebAssembly), local only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const read = (name) => readFileSync(`db/m1/${name}.sql`, "utf8").replace(/\r\n/g, "\n");
const SQL_01 = read("01_draft_field_validation");
const SQL_03 = read("03_reserve_studio_lab_slug");
const ROLES = "create role anon; create role authenticated; create role service_role;\n";
const names = async (db) => (await db.query("select private.draft_reserved_slugs() as n")).rows[0].n;

describe("03_reserve_studio_lab_slug.sql", () => {
  let before01, after03;
  before(async () => {
    before01 = new PGlite();
    await before01.exec(ROLES + SQL_01);
    after03 = new PGlite();
    await after03.exec(ROLES + SQL_01 + "\n" + SQL_03);
  });
  after(async () => { await before01?.close(); await after03?.close(); });

  test("the frozen file does not mention the name: it was not edited", () => {
    assert.equal(SQL_01.includes("studio-lab"), false);
  });

  test("it does one thing: replaces draft_reserved_slugs, and states its privileges", () => {
    const code = SQL_03.replace(/--.*$/gm, "");
    assert.equal((code.match(/create or replace function/gi) ?? []).length, 1);
    assert.match(code, /create or replace function private\.draft_reserved_slugs\(\)\s+returns text\[\]\s+language sql\s+immutable\s+set search_path = ''/i);
    for (const forbidden of [/\bdrop\b/i, /\balter\b/i, /\binsert\b/i, /\bupdate\b/i, /\bdelete\b/i, /\btruncate\b/i, /create table/i, /\bpolicy\b/i, /\bgrant\b/i, /security definer/i]) {
      assert.doesNotMatch(code, forbidden, String(forbidden));
    }
    assert.match(code, /revoke all on function private\.draft_reserved_slugs\(\) from public, anon, authenticated, service_role;/);
  });

  test("before it the name is free; after it the name is reserved", async () => {
    assert.equal((await names(before01)).includes("studio-lab"), false);
    assert.equal((await names(after03)).includes("studio-lab"), true);
  });

  test("every earlier name is still reserved, and exactly one is added", async () => {
    const was = await names(before01);
    const now = await names(after03);
    for (const name of was) assert.ok(now.includes(name), `${name} must not be dropped`);
    assert.deepEqual(now.filter((name) => !was.includes(name)), ["studio-lab"]);
    assert.equal(now.length, was.length + 1);
  });

  test("a draft with that username is refused, and a neighbour is not", async () => {
    const refuse = async (db, name) => (await db.query("select private.draft_field_violation($1::uuid, 'slug', $2::text::jsonb) as v", ["00000000-0000-0000-0000-000000000001", JSON.stringify(name)])).rows[0].v;
    assert.equal(await refuse(after03, "studio-lab"), ":reserved-slug");
    assert.equal(await refuse(after03, "studio-lab-fan"), null);
    assert.equal(await refuse(before01, "studio-lab"), null, "the control: without 03 the database would have accepted it");
  });

  test("no client role can call it, before or after", async () => {
    for (const db of [before01, after03]) {
      for (const role of ["anon", "authenticated", "service_role", "public"]) {
        const sql = role === "public"
          ? "select has_function_privilege('public', 'private.draft_reserved_slugs()', 'execute') as ok"
          : `select has_function_privilege('${role}', 'private.draft_reserved_slugs()', 'execute') as ok`;
        assert.equal((await db.query(sql)).rows[0].ok, false, role);
      }
    }
  });

  test("the function is still immutable with an empty search path", async () => {
    const { rows } = await after03.query("select provolatile, proconfig, prosecdef from pg_proc where proname = 'draft_reserved_slugs'");
    assert.deepEqual(rows[0], { provolatile: "i", proconfig: ['search_path=""'], prosecdef: false });
  });
});
