/**
 * The M1 draft-field checks on a real PostgreSQL 17 server, plus what PGlite cannot
 * show because it has a single connection.
 *
 * The server is a throwaway container with no network (see postgres-container.mjs).
 * Always runs in CI. Elsewhere: ATHLESITE_POSTGRES_TESTS=1, with Docker running.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { draftFieldSuite } from "./m1-draft-fields-suite.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs Docker; set ATHLESITE_POSTGRES_TESTS=1";

describe("real PostgreSQL 17", { skip }, () => {
  let server;

  draftFieldSuite(async (sql) => {
    server = await startPostgres();
    try {
      server.load(sql);
    } catch (error) {
      server.stop();
      throw error;
    }
    const session = server.connect();
    return {
      query: (select, parameters) => session.query(select, parameters),
      run: (statement) => session.run(statement),
      close: async () => {
        await session.close();
        server.stop();
      },
    };
  });

  test("it is a full server, and the version is recorded", async (t) => {
    const session = server.connect();
    try {
      const { rows } = await session.query(
        "select version() as version, (select datcollate from pg_database where datname = current_database()) as locale"
      );
      assert.match(rows[0].version, /^PostgreSQL 17\./);
      t.diagnostic(`${rows[0].version}, locale ${rows[0].locale}, image ${server.image()}`);
    } finally {
      await session.close();
    }
  });

  test("a file that fails part way leaves nothing behind", async () => {
    assert.throws(() => server.load("create schema half_done; select 1 / 0;"), /division by zero/);
    const session = server.connect();
    try {
      const { rows } = await session.query("select to_regnamespace('half_done') is null as absent");
      assert.deepEqual(rows, [{ absent: true }]);
    } finally {
      await session.close();
    }
  });

  // M1's save and publish functions will take one lock per owner. This shows that the
  // tests can prove one session really waits for another, which slice 2 depends on.
  test("two sessions: the second waits for the first to commit", async () => {
    const first = server.connect();
    const second = server.connect();
    try {
      const pid = async (session) =>
        (await session.query("select pg_backend_pid() as pid")).rows[0].pid;
      const [firstPid, secondPid] = [await pid(first), await pid(second)];
      assert.notEqual(firstPid, secondPid);

      await first.run("begin");
      await first.query("select pg_advisory_xact_lock(1, 2)::text as locked");

      let finished = false;
      const waiting = second
        .query("select pg_advisory_xact_lock(1, 2)::text as locked")
        .then(() => (finished = true));

      const deadline = Date.now() + 10_000;
      for (;;) {
        const { rows } = await first.query("select pg_blocking_pids($1::int) as pids", [secondPid]);
        if (rows[0].pids.includes(firstPid)) break;
        assert.ok(Date.now() < deadline, "the second session never waited");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(finished, false);

      await first.run("commit");
      await waiting;
      assert.equal(finished, true);
    } finally {
      await first.close();
      await second.close();
    }
  });
});
