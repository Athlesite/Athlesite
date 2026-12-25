/** db/m1/09_photo_cleanup.sql and the cleanup program over PGlite: PostgreSQL 17 compiled to WebAssembly, with one connection. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { STATUS_SQL } from "../m1-drafts-suite.mjs";
import { M1_COMPLETE } from "../m3-files.mjs";
import { cleanupSuite } from "./cleanup-suite.mjs";

describe("cleanup of published photos, in PGlite", () => cleanupSuite({ postgres: false }));

test("09 changes one existing function, by seven names, and gives nobody anything", async () => {
  const db = new PGlite();
  const functions = async () => new Map((await db.query("select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as code, p.proacl::text as acl from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)")).rows.map((r) => [r.name, r]));
  const at = M1_COMPLETE.indexOf(STATUS_SQL) + 1;
  for (const sql of M1_COMPLETE.slice(0, at)) await db.exec(sql);
  const before = await functions();
  await db.exec(M1_COMPLETE[at]);
  const now = await functions();
  const audit = "private.unexpected_callers()";
  for (const [name, was] of before) if (name !== audit) assert.deepEqual(now.get(name), was);
  const seven = /^\s*\('(publisher_may_insert|publisher_may_delete|sweep_owners|sweep_list|sweep_mark|sweep_report|publisher_access_problems)', null\),\r?\n/gm;
  assert.equal(now.get(audit).code.match(seven).length, 7);
  assert.equal(now.get(audit).code.replace(seven, ""), before.get(audit).code);
  for (const [name, { acl }] of now) if (!before.has(name)) assert.match(acl, /^\{postgres=X\/postgres\}$/, name);
  await db.close();
});
