/** db/m1/08_publication_status.sql in PGlite: PostgreSQL 17 compiled to WebAssembly, with one connection. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DESIGN_SQL } from "./m1-drafts-suite.mjs";
import { publicationStatusSuite } from "./m1-publication-status-suite.mjs";
import { M1_COMPLETE } from "./m3-files.mjs";

describe("what became of an attempt, in PGlite", () => publicationStatusSuite(async () => {
  const db = new PGlite();
  for (const sql of M1_COMPLETE) await db.exec(sql);
  return { query: (sql, parameters) => db.query(sql, parameters), run: (sql) => db.exec(sql), close: () => db.close() };
}));

test("it changes one existing function, by one name, and adds one", async () => {
  const db = new PGlite();
  const functions = async () => new Map((await db.query("select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as code, p.proacl::text as acl from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)")).rows.map((r) => [r.name, r]));
  const after07 = M1_COMPLETE.indexOf(DESIGN_SQL) + 1;
  for (const sql of M1_COMPLETE.slice(0, after07)) await db.exec(sql);
  const before = await functions();
  await db.exec(M1_COMPLETE[after07]);
  const now = await functions();
  const changed = [...now].filter(([name, { code, acl }]) => before.get(name)?.code !== code || before.get(name)?.acl !== acl).map(([name]) => name).sort();
  assert.deepEqual(changed, ["private.unexpected_callers()", "publication_status(uuid,uuid,integer,uuid,integer,text)"]);
  assert.equal(now.size, before.size + 1);
  const line = /^\s*\('publication_status', null\),\r?\n/m;
  const name = "private.unexpected_callers()";
  assert.match(now.get(name).code, line);
  assert.equal(now.get(name).code.replace(line, ""), before.get(name).code);
  assert.equal(now.get(name).acl, before.get(name).acl);
  await db.close();
});
