/**
 * Private drafts in PGlite: PostgreSQL 17 compiled to WebAssembly, one connection.
 * Quick feedback on any machine. Permissions, locks and races are proven on a real
 * server in m1-drafts-postgres.test.mjs.
 */
import { PGlite } from "@electric-sql/pglite";
import { BASE_SQL, M1_SQL, privateDraftSuite } from "./m1-drafts-suite.mjs";

privateDraftSuite(async () => {
  const db = new PGlite();
  for (const sql of [...BASE_SQL, M1_SQL]) await db.exec(sql);
  return {
    query: (select, parameters) => db.query(select, parameters),
    run: (statement) => db.exec(statement),
    close: () => db.close(),
  };
});
