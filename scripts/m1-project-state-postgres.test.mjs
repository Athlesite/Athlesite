/**
 * db/m1/06_project_state.sql on a real PostgreSQL 17 server: the same behavior, then the races
 * between two real sessions, which PGlite cannot have.
 *
 * As in m1-publishing-postgres.test.mjs, each race holds one transaction open and proves from
 * pg_blocking_pids that the other session is really waiting for it. None relies on timing.
 *
 * Always runs in CI, in the pinned container. Elsewhere: ATHLESITE_POSTGRES_TESTS=1, with Docker or
 * with ATHLESITE_LOCAL_PG_BIN, which is another build of PostgreSQL 17 (see postgres-local.mjs).
 * Neither is hosted Supabase, and nothing here is evidence for a hosted gate.
 */
import { test, describe, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  actor, BASE_SQL, calls, END_INSTALL, INVITATION_SQL, M1_SQL, openRecordOnly, PROJECT_STATE_SQL, PUBLISHING_SQL,
} from "./m1-drafts-suite.mjs";
import { closeAllForTest, closeForTest, projectStateSuite, refusal, stateCalls, stateOf } from "./m1-project-state-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";
const TO_05 = [...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL];

async function startWith(files) {
  const server = await startPostgres();
  try {
    for (const sql of files) server.load(sql);
    return server;
  } catch (error) {
    server.stop();
    throw error;
  }
}
const plain = (session) => ({
  query: (select, parameters) => session.query(select, parameters),
  run: (statement) => session.run(statement),
});
const connect = (server) => {
  const session = server.connect();
  return { ...publisher(actor(plain(session))), close: () => session.close() };
};

describe("the project state on PostgreSQL 17", { skip }, () => projectStateSuite(async () => {
  const server = await startWith([...TO_05, PROJECT_STATE_SQL]);
  const session = server.connect();
  return {
    ...plain(session),
    close: async () => {
      await session.close();
      server.stop();
    },
  };
}));

describe("project state races", { skip }, () => {
  let server;
  let db;
  let first;
  let second;
  const settle = (promise) =>
    promise.then((value) => ({ value }), ({ code, detail, message }) => ({ code: code ?? message, detail }));
  const pid = (session) => session.call("pg_backend_pid()");

  before(async () => {
    server = await startWith(TO_05);
    db = connect(server);
  });
  after(async () => {
    await db?.close();
    server?.stop();
  });

  /** Until `waiter` is seen waiting for `holder`. */
  async function blocked(waiter, holder, finished = () => false) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      if ((await db.call(`pg_blocking_pids(${waiter})`)).includes(holder)) return;
      assert.ok(!finished(), "the second session did not wait");
      assert.ok(Date.now() < deadline, "the second session never waited");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  /** `first` works and holds its transaction; `second` must be seen waiting; then `first` ends. */
  async function overlap(firstWork, secondWork, end = (s) => s.run("commit")) {
    const [firstPid, secondPid] = [await pid(first), await pid(second)];
    await first.run("begin");
    await firstWork(first);
    let finished = false;
    const waiting = settle(secondWork(second)).finally(() => (finished = true));
    await blocked(secondPid, firstPid, () => finished);
    await end(first, firstPid);
    return waiting;
  }
  const rollback = (s) => s.run("rollback");
  /** The connection of `first` is lost, as when the machine it runs on dies. */
  const killed = async (s, process) => {
    await db.run(`select pg_terminate_backend(${process})`);
    assert.equal(await server.endingOf(process), "57P01");
  };

  const openDeletion = (uid) => (s) => s.call(stateCalls.open(uid));
  const start = (label) => (s) => s.call(stateCalls.start(label));
  const clear = (label) => (s) => s.call(stateCalls.clear(label));
  const opened = async () => (await db.rows("select 1 from public.account_deletions where closed_at is null")).length;
  /** A record written by hand, by someone who claims to be one of the functions. */
  const inserted = (uid) => (s) => s.run(openRecordOnly(uid));

  const twoSessions = () => {
    beforeEach(async () => {
      first = connect(server);
      second = connect(server);
    });
    afterEach(async () => {
      await first.close();
      await second.close();
    });
  };

  // Runs first, on a database that has 01 to 05 only.
  describe("installing the file", () => {
    twoSessions();
    // A session runs one statement at a time; a function's body may hold semicolons of its own.
    const statements = PROJECT_STATE_SQL.replace(/--.*$/gm, "").match(/(?:[^;$]|\$\$[\s\S]*?\$\$|\$(?!\$))+;/g);
    const install = async (s) => {
      for (const statement of statements) await s.run(statement.slice(0, -1));
    };
    /** The same in a transaction of its own, as a migration is. */
    const installed = async (s) => {
      await s.run("begin");
      try {
        await install(s);
        await s.run("commit");
      } catch (error) {
        await s.run("rollback");
        throw error;
      }
    };

    test("a deletion that is opening while the file is installed stops the file", async () => {
      const { uid } = await db.user();
      assert.deepEqual(await overlap(inserted(uid), installed), refusal("deletion:open"));
      assert.equal(await db.call("to_regclass('private.project_state') is null"), true);
      // Without this file nothing stops it. Closed by hand, nobody can say that it was complete.
      await db.run(`update public.account_deletions set closed_at = now() where owner_user_id = '${uid}'`);
      assert.deepEqual(await settle(installed(first)), refusal("deletion:not-complete"));
      assert.equal(await db.call("to_regclass('private.project_state') is null"), true);
      await db.run(`delete from public.account_deletions where owner_user_id = '${uid}'`);
    });

    test("a deletion that waits for the file finds the cutover", async () => {
      const { uid } = await db.user();
      const result = await overlap(install, inserted(uid));
      assert.deepEqual(result, refusal("project-state:cutover"));
      assert.deepEqual(await stateOf(db), ["cutover", "m1-install"]);
      await db.run(END_INSTALL);
    });
  });

  describe("two sessions", () => {
    twoSessions();
    beforeEach(async () => {
      await closeAllForTest(db);
      const [state, label] = await stateOf(db);
      if (state === "cutover") await db.call(stateCalls.clear(label));
    });

    // Item 1: both orders, and exactly one goes through.
    for (const [name, opening] of [
      ["opening a deletion", openDeletion],
      ["settling an address of a removed account", (uid) => (s) => s.call(`private.settle_deletion_address('${uid}', 'x-${uid}@example.com')`)],
      ["a deletion written by hand", inserted],
      ["a closed deletion opened by hand", inserted],
    ]) {
      const target = async () => {
        const { uid } = await db.user();
        if (name.startsWith("settling")) await db.run(`delete from auth.users where id = '${uid}'`);
        if (name.startsWith("a closed")) {
          await openDeletion(uid)(db);
          await closeForTest(db, uid);
        }
        return uid;
      };

      test(`${name} is first: the cutover waits, then is refused`, async () => {
        assert.deepEqual(await overlap(opening(await target()), start("m1b")), refusal("deletion:open"));
        assert.deepEqual([await stateOf(db), await opened()], [["normal", null], 1]);
      });

      test(`${name} is first but does not commit: the cutover starts`, async () => {
        for (const end of [rollback, killed]) {
          const result = await overlap(opening(await target()), start("m1b"), end);
          assert.equal(result.value?.state, "cutover");
          assert.deepEqual([await stateOf(db), await opened()], [["cutover", "m1b"], 0]);
          await db.call(stateCalls.clear("m1b"));
          await first.close();
          first = connect(server);
        }
      });

      test(`the cutover is first: ${name} waits, then is refused`, async () => {
        assert.deepEqual(await overlap(start("m1b"), opening(await target())), refusal("project-state:cutover"));
        assert.deepEqual([await stateOf(db), await opened()], [["cutover", "m1b"], 0]);
      });

      test(`the cutover is first but does not commit: ${name} goes through`, async () => {
        for (const end of [rollback, killed]) {
          assert.equal((await overlap(start("m1b"), opening(await target()), end)).code, undefined);
          assert.deepEqual([await stateOf(db), await opened()], [["normal", null], 1]);
          await closeAllForTest(db);
          await first.close();
          first = connect(server);
        }
      });
    }

    // Control: with a snapshot from before the wait the deletion is not seen, and no error says so.
    // That is why the functions refuse any level but READ COMMITTED.
    test("control: at REPEATABLE READ the same check misses the deletion", async () => {
      const { uid } = await db.user();
      await second.run("begin isolation level repeatable read");
      await second.call("(select count(*) from public.account_deletions)");
      await openDeletion(uid)(first);
      await second.run("select 1 from private.project_state where id for update");
      assert.equal(await second.call("(select count(*)::int from public.account_deletions where closed_at is null)"), 0);
      await second.run("rollback");
      await second.run("begin isolation level repeatable read");
      await assert.rejects(start("m1b")(second), { code: "25000" });
      await second.run("rollback");
    });

    test("a cutover written by hand waits for a deletion too, and a deletion waits for it", async () => {
      const byHand = async (s) => {
        await s.run("select set_config('athlesite.project_state', 'change', false)");
        await s.run("update private.project_state set state = 'cutover', label = 'by-hand', started_at = now()");
      };
      const [one, two] = [await db.user(), await db.user()];
      assert.deepEqual(await overlap(openDeletion(one.uid), byHand), refusal("deletion:open"));
      await closeForTest(db, one.uid);
      assert.deepEqual(await overlap(byHand, openDeletion(two.uid)), refusal("project-state:cutover"));
      assert.deepEqual([await stateOf(db), await opened()], [["cutover", "by-hand"], 0]);
    });

    // Founder review of PR #54, finding 2, with the cutover waiting while it is tried.
    test("closing a deletion by hand does not let a waiting cutover through", async () => {
      const { uid } = await db.user();
      const close = `update public.account_deletions set closed_at = clock_timestamp() where owner_user_id = '${uid}'`;
      const openAndClose = async (s) => {
        await openDeletion(uid)(s);
        await s.run("savepoint opened");
        await assert.rejects(s.run(close), refusal("deletion:not-complete"));
        await s.run("rollback to savepoint opened");
      };
      assert.deepEqual(await overlap(openAndClose, start("m1b")), refusal("deletion:open"));
      // And while it is already open, by one session, as another starts the cutover.
      const [closing, starting] = await Promise.all([settle(first.run(close)), settle(start("m1b")(second))]);
      assert.deepEqual([closing, starting], [refusal("deletion:not-complete"), refusal("deletion:open")]);
      assert.deepEqual([await stateOf(db), await opened()], [["normal", null], 1]);
    });

    test("two cutovers at once: one starts, the other is refused", async () => {
      assert.deepEqual(await overlap(start("m1b"), start("m3")), refusal("project-state:cutover"));
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
    });

    test("two deletions at once do not wait for each other, also while a cutover waits for both", async () => {
      const [a, b] = [await db.user(), await db.user()];
      const [firstPid, secondPid] = [await pid(first), await pid(second)];
      const third = connect(server);
      try {
        await first.run("begin");
        await openDeletion(a.uid)(first);
        const waiting = settle(start("m1b")(second));
        await blocked(secondPid, firstPid);
        await third.run("set lock_timeout = '2s'");
        assert.equal((await openDeletion(b.uid)(third)).deletion, "opened");
        await first.run("commit");
        assert.deepEqual(await waiting, refusal("deletion:open"));
        assert.equal(await opened(), 2);
      } finally {
        await third.close();
      }
    });

    // Item 4.
    test("a migration whose connection is lost leaves the cutover, and nothing of itself", async () => {
      await db.call(stateCalls.start("m1b"));
      const { uid } = await db.user();
      const migrate = async (s) => {
        await s.call(stateCalls.require("m1b"));
        await s.run("create table public.half_done (id int)");
      };
      assert.deepEqual(await overlap(migrate, openDeletion(uid), killed), refusal("project-state:cutover"));
      assert.equal(await db.call("to_regclass('public.half_done') is null"), true);
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
    });

    test("ending a cutover waits for the migration that is running, and a lost connection does not end it", async () => {
      await db.call(stateCalls.start("m1b"));
      const { uid } = await db.user();
      assert.deepEqual(await overlap(clear("m1b"), openDeletion(uid), killed), refusal("project-state:cutover"));
      assert.deepEqual(await stateOf(db), ["cutover", "m1b"]);
      await first.close();
      first = connect(server);
      const result = await overlap((s) => s.call(stateCalls.require("m1b")), clear("m1b"));
      assert.equal(result.value.state, "normal");
      // One deletion that waited for the end goes through.
      await db.call(stateCalls.start("m1b"));
      assert.equal((await overlap(clear("m1b"), openDeletion(uid))).value.deletion, "opened");
    });

    // Item 7. The row is held FOR UPDATE by a running migration the whole time.
    test("athletes unpublish, save and publish while a migration holds the row, without waiting", async () => {
      const who = await db.athleteWithDraft({ bio: "before" });
      await db.call(publishCalls.switchTo(true));
      await db.publishDraft(who.uid);
      await db.call(stateCalls.start("m1b"));
      await first.run("begin");
      await first.call(stateCalls.require("m1b"));
      await second.run("set lock_timeout = '1s'");
      assert.equal(await second.callAs(who.uid, calls.unpublish()), true);
      assert.deepEqual(await db.publicPage(who.slug), []);
      await second.save(who.uid, { bio: "during" });
      await second.publishDraft(who.uid);
      assert.equal(await second.callAs(who.uid, calls.unpublish()), true);
      // An account that changes its address does not wait either.
      await second.run(`update auth.users set email = 'next-${who.email}' where id = '${who.uid}'`);
      await first.run("rollback");
    });

    // Item 9, and INV-001B: the insert trigger against the two it can meet.
    describe("an account made again under a uid", () => {
      const make = (uid, email) => (s) =>
        s.run(`insert into auth.users (id, email, email_confirmed_at) values ('${uid}', '${email}', now())`);
      const inviteOf = async (email) => (await db.rows(
        `select i.revoked_at is not null as revoked, coalesce((select array_agg(a.owner_user_id::text order by a.owner_user_id)
           from private.deletion_addresses a where a.email = i.email), '{}') as by
         from public.pilot_invites i where i.email = $1`, [email]))[0];
      /** An athlete whose account was removed before any deletion was opened. */
      const gone = async () => {
        const who = await db.athlete();
        await db.run(`delete from auth.users where id = '${who.uid}'`);
        return { uid: who.uid, next: `again-${who.email}` };
      };
      const shutOut = async ({ uid, next }) => {
        assert.deepEqual(await inviteOf(next), { revoked: true, by: [uid] });
        await db.run(`delete from auth.users where id = '${uid}'`);
        assert.equal(await db.callAs((await db.user(next)).uid, calls.attest()), "refused");
        await assert.rejects(db.run(`update public.pilot_invites set revoked_at = null where email = '${next}'`), refusal("deletion:open"));
      };

      test("while its deletion opens: whichever is first, the new address is shut out", async () => {
        const one = await gone();
        await db.invite(one.next);
        assert.deepEqual((await overlap(make(one.uid, one.next), openDeletion(one.uid))).value, { deletion: "opened", unclaimed_invitation: "revoked" });
        await shutOut(one);
        const two = await gone();
        await db.invite(two.next);
        assert.equal((await overlap(openDeletion(two.uid), make(two.uid, two.next))).code, undefined);
        await shutOut(two);
      });

      test("while the deletion that opens is undone: the invitation stays", async () => {
        const who = await gone();
        await db.invite(who.next);
        assert.equal((await overlap(openDeletion(who.uid), make(who.uid, who.next), rollback)).code, undefined);
        assert.deepEqual(await inviteOf(who.next), { revoked: false, by: [] });
      });

      test("while a founder invites that address: whichever is first, it is shut out", async () => {
        const invite = (email) => (s) => s.invite(email);
        const [one, two] = [await gone(), await gone()];
        for (const { uid } of [one, two]) await openDeletion(uid)(db);
        assert.equal((await overlap(invite(one.next), make(one.uid, one.next))).code, undefined);
        await shutOut(one);
        assert.equal((await overlap(make(two.uid, two.next), invite(two.next))).code, "23505");
        await shutOut(two);
      });
    });

    // INV-001C with both deletions open at the same moment.
    describe("one address, two deletions", () => {
      const pair = async () => {
        const a = await db.user();
        await db.invite(a.email);
        return { email: a.email, a, b: await db.user(a.email) };
      };
      const giveBack = (email) => db.run(`update public.pilot_invites set revoked_at = null where email = '${email}'`);

      test("both are recorded, and closing one, in either order, gives nothing back", async () => {
        for (const order of ["ab", "ba"]) {
          const both = await pair();
          const result = await overlap(openDeletion(both.a.uid), openDeletion(both.b.uid));
          assert.deepEqual(result.value, { deletion: "opened", unclaimed_invitation: "already_revoked" });
          await closeForTest(db, both[order[0]].uid);
          await assert.rejects(giveBack(both.email), refusal("deletion:open"));
          await closeForTest(db, both[order[1]].uid);
          await giveBack(both.email);
        }
      });

      test("the first is undone: the second still ends the invitation, and alone keeps it ended", async () => {
        const { a, b, email } = await pair();
        const result = await overlap(openDeletion(a.uid), openDeletion(b.uid), rollback);
        assert.deepEqual(result.value, { deletion: "opened", unclaimed_invitation: "revoked" });
        await closeForTest(db, b.uid);
        await giveBack(email);
      });

      test("the second is opened while a founder gives the address back after the first was closed", async () => {
        const { a, b, email } = await pair();
        await openDeletion(a.uid)(db);
        await closeForTest(db, a.uid);
        const back = (s) => s.run(`update public.pilot_invites set revoked_at = null where email = '${email}'`);
        assert.deepEqual((await overlap(back, openDeletion(b.uid))).value, { deletion: "opened", unclaimed_invitation: "revoked" });
        await assert.rejects(giveBack(email), refusal("deletion:open"));
      });
    });
  });

  // Item 8. Many sessions, each order of starting them, and PostgreSQL's own count of deadlocks.
  describe("many sessions", () => {
    let sessions;
    const deadlocks = async () => {
      await db.run("select pg_stat_force_next_flush()");
      return Number(await db.call("(select deadlocks from pg_stat_database where datname = current_database())"));
    };
    before(async () => {
      sessions = Array.from({ length: 10 }, () => connect(server));
      for (const s of sessions) await s.run("set deadlock_timeout = '50ms'");
      await closeAllForTest(db);
      const [state, label] = await stateOf(db);
      if (state === "cutover") await db.call(stateCalls.clear(label));
    });
    after(() => Promise.all((sessions ?? []).map((s) => s.close())));

    test("two closed deletions with each other's address, opened again at once, never deadlock", async () => {
      for (let round = 0; round < 40; round += 1) {
        const pair = [await db.user(), await db.user()];
        for (const { uid } of pair) {
          await db.call(stateCalls.open(uid));
          await closeForTest(db, uid);
        }
        // They swap addresses: each deletion now has one address recorded and the other to add.
        await db.run(`update auth.users set email = case id when '${pair[0].uid}' then '${pair[1].email}' else '${pair[0].email}' end
          where id in ('${pair[0].uid}', '${pair[1].uid}')`);
        const results = await Promise.all(pair.map(({ uid }, n) => settle(sessions[(n + round) % 2].call(stateCalls.open(uid)))));
        for (const { value, code } of results) {
          assert.equal(code, undefined, `round ${round}`);
          assert.deepEqual(value, { deletion: "opened", unclaimed_invitation: "already_revoked" });
        }
        for (const { uid } of pair) await closeForTest(db, uid);
      }
    });

    // LOCK-001. Both have claimed the invitation of their first address, and have the other's now.
    const claimedPair = async () => {
      const pair = [await db.athlete(), await db.athlete()];
      await db.run(`update auth.users set email = case id when '${pair[0].uid}' then '${pair[1].email}' else '${pair[0].email}' end
        where id in ('${pair[0].uid}', '${pair[1].uid}')`);
      return pair;
    };
    const claimed = { deletion: "opened", unclaimed_invitation: "claimed_by_another" };

    test("two accounts that claimed invitations and swapped addresses, whichever is deleted first", async () => {
      for (const order of [[0, 1], [1, 0]]) {
        const pair = await claimedPair();
        const [a, b] = order.map((n) => pair[n].uid);
        await sessions[0].run("begin");
        assert.deepEqual(await sessions[0].call(stateCalls.open(a)), claimed);
        // The other does not even wait.
        await sessions[1].run("set lock_timeout = '2s'");
        assert.deepEqual(await sessions[1].call(stateCalls.open(b)), claimed);
        await sessions[1].run("reset lock_timeout");
        await sessions[0].run("commit");
      }
    });

    test("the same two at one moment: both have changed their own invitation before either looks at the other's", async () => {
      const start = await deadlocks();
      for (const order of [[0, 1], [1, 0]]) {
        const pair = await claimedPair();
        const pids = [await pid(sessions[1]), await pid(sessions[2])];
        // Holds both at the step between the two.
        await sessions[0].run("begin");
        await sessions[0].run("lock table private.deletion_addresses in exclusive mode");
        const holder = await pid(sessions[0]);
        const waiting = [];
        for (const [at, n] of order.entries()) {
          waiting.push(settle(sessions[1 + at].call(stateCalls.open(pair[n].uid))));
          await blocked(pids[at], holder);
        }
        await sessions[0].run("commit");
        assert.deepEqual(await Promise.all(waiting), [{ value: claimed }, { value: claimed }]);
      }
      assert.equal(await deadlocks(), start);
    });

    test("deletions, cutovers, publishing and address changes at once: no deadlock, and never both", async () => {
      await db.call(publishCalls.switchTo(true));
      const start = await deadlocks();
      const seen = new Map();
      const allowed = ["55000", "42501", "PT409", "PT503"];
      for (let round = 0; round < 40; round += 1) {
        const [a, b] = [await db.athleteWithDraft(), await db.athleteWithDraft()];
        for (const who of [a, b]) {
          who.record = await db.begin(who.uid);
          await db.upload(who.record);
        }
        await db.invite(`next-${a.email}`);
        const both = async (s) => {
          const [row] = await s.rows(`select (select state from private.project_state) = 'cutover'
            and exists (select 1 from public.account_deletions where closed_at is null) as both`);
          assert.equal(row.both, false, "a cutover and an open deletion");
        };
        const cutover = async (s) => {
          await s.call(stateCalls.start("m1b"));
          await both(s);
          await s.call(stateCalls.clear("m1b"));
        };
        const work = [
          openDeletion(a.uid), openDeletion(b.uid), cutover, cutover, both,
          (s) => s.commit(a.record, a.uid),
          (s) => s.commit(b.record, b.uid),
          (s) => s.run(`update auth.users set email = 'next-${a.email}' where id = '${a.uid}'`),
          (s) => s.callAs(b.uid, calls.unpublish()),
          (s) => s.call(publishCalls.switchTo(round % 2 === 0)),
        ];
        const results = await Promise.all(work.map((_, n) => {
          const index = (n + round) % work.length;
          return settle(work[index](sessions[index])).then((result) => ({ index, ...result }));
        }));
        for (const { index, code, detail } of results) {
          if (!code) continue;
          assert.ok(allowed.includes(code), `round ${round}, step ${index}: ${code}`);
          seen.set(detail ?? code, (seen.get(detail ?? code) ?? 0) + 1);
        }
        await both(db);
        assert.deepEqual(await stateOf(db), ["normal", null]);
        await closeAllForTest(db);
        await db.call(publishCalls.switchTo(true));
      }
      assert.equal(await deadlocks(), start);
      // Both refusals must have happened, or the rounds did not really race.
      assert.ok(seen.has("deletion:open") && seen.has("project-state:cutover"), JSON.stringify([...seen]));
      console.log(`stress: 40 rounds of 10 sessions, refusals ${JSON.stringify([...seen])}`);
    });
  });
});
