/** db/m3/01_published_page.sql in PGlite: one connection, no races. See m3-published-page-postgres.test.mjs for those. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { M1_COMPLETE, M3_FILE, M3_LABEL, M3_SQL } from "./m3-files.mjs";
import { publishedPageSuite } from "./m3-published-page-suite.mjs";

const load = async (files) => {
  const db = new PGlite();
  for (const sql of files) await db.exec(sql);
  return db;
};

describe("the published page", () => publishedPageSuite(async () => {
  const db = await load([...M1_COMPLETE, ...M3_SQL]);
  return { query: (select, parameters) => db.query(select, parameters), run: (sql) => db.exec(sql), close: () => db.close() };
}));

test("it adds two functions and changes nothing else, and only inside its own cutover", async () => {
  const db = await load(M1_COMPLETE);
  try {
    const catalog = async () => (await db.query(`
      select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') as body
      from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prokind = 'f'
      union all select c.oid::regclass::text, c.relkind::text || c.relrowsecurity::text || coalesce(c.relacl::text, '')
        || (select coalesce(string_agg(a.attname || ':' || a.atttypid::text || ':' || coalesce(a.attacl::text, ''), ',' order by a.attnum), '') from pg_attribute a where a.attrelid = c.oid and a.attnum > 0)
      from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace, 'storage'::regnamespace)
      union all select 'policy ' || policyname, coalesce(qual, '') || coalesce(with_check, '') || roles::text from pg_policies
      union all select 'trigger ' || tgname || tgrelid::text, pg_get_triggerdef(oid) || tgenabled::text from pg_trigger where not tgisinternal
      order by 1, 2`)).rows.map((r) => JSON.stringify(r));
    const before = await catalog();
    const apply = () => db.transaction((tx) => tx.exec(M3_FILE));
    await assert.rejects(apply(), { code: "55000", detail: "project-state:normal" });
    await db.exec("select private.start_cutover('something-else')");
    await assert.rejects(apply(), { code: "55000", detail: "project-state:label" });
    await db.exec("select private.clear_cutover('something-else')");
    assert.deepEqual(await catalog(), before, "refused, it left nothing");
    for (const sql of M3_SQL) await db.exec(sql);
    const after = await catalog();
    assert.deepEqual(before.filter((r) => !after.includes(r)), []);
    assert.deepEqual(after.filter((r) => !before.includes(r)).map((r) => JSON.parse(r).name).sort(), ["get_published_page(text)", "private.public_design(jsonb,jsonb)"]);
    assert.equal(M3_FILE.includes(`require_cutover('${M3_LABEL}')`), true);
  } finally {
    await db.close();
  }
});
