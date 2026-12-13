/**
 * The M1 draft-field checks in PGlite: PostgreSQL 17 compiled to WebAssembly, with
 * a single connection. Runs on any machine. The same checks run on a real server
 * in m1-draft-fields-postgres.test.mjs.
 */
import { PGlite } from "@electric-sql/pglite";
import { draftFieldSuite } from "./m1-draft-fields-suite.mjs";

draftFieldSuite(async (sql) => {
  const db = new PGlite();
  await db.exec(sql);
  return {
    query: (select, parameters) => db.query(select, parameters),
    run: (statement) => db.exec(statement),
    close: () => db.close(),
  };
});
