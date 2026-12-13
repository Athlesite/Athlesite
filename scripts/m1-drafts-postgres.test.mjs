/**
 * Private drafts on a real PostgreSQL 17 server: the same behavior, then the races.
 *
 * Each race holds one transaction open, proves from pg_blocking_pids that the other
 * session is really waiting for it, and only then lets it finish. None relies on timing.
 *
 * The server is a throwaway container with no network (see postgres-container.mjs).
 * Always runs in CI. Elsewhere: ATHLESITE_POSTGRES_TESTS=1, with Docker running.
 */
import { test, describe, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  actor, BASE_SQL, calls, fieldsFor, M1_SQL, privateDraftSuite,
} from "./m1-drafts-suite.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs Docker; set ATHLESITE_POSTGRES_TESTS=1";

async function startWithBase() {
  const server = await startPostgres();
  try {
    for (const sql of BASE_SQL) server.load(sql);
    return server;
  } catch (error) {
    server.stop();
    throw error;
  }
}

const connect = (server) => {
  const session = server.connect();
  return {
    ...actor({
      query: (select, parameters) => session.query(select, parameters),
      run: (statement) => session.run(statement),
    }),
    close: () => session.close(),
  };
};

describe("private drafts on PostgreSQL 17", { skip }, () => {
  privateDraftSuite(async () => {
    const server = await startWithBase();
    try {
      server.load(M1_SQL);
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
});

describe("races", { skip }, () => {
  let server;
  let db;
  let first;
  let second;

  before(async () => {
    server = await startWithBase();
    db = connect(server);
  });
  after(async () => {
    await db?.close();
    server?.stop();
  });

  // Runs first: the other tests then use the database this one left behind.
  test("if M1 fails at its last statement, nothing of it remains", async () => {
    const state = () => db.call(`(
      select jsonb_build_object(
        'private', to_regnamespace('private') is null,
        'relations', (select count(*) from pg_class where relnamespace = 'public'::regnamespace),
        'functions', (select md5(string_agg(p.oid::regprocedure::text || p.prosrc || coalesce(p.proacl::text, ''), '' order by p.oid))
          from pg_proc p where p.pronamespace = 'public'::regnamespace),
        'profiles', (select relacl::text from pg_class where oid = 'public.athlete_profiles'::regclass)
      ))`);
    const untouched = await state();
    assert.equal(untouched.private, true);
    assert.throws(() => server.load(`${M1_SQL}\nselect 1 / 0;`), /division by zero/);
    assert.deepEqual(await state(), untouched);
    server.load(M1_SQL);
    assert.equal((await state()).private, false);
  });

  describe("two sessions", () => {
    beforeEach(() => {
      first = connect(server);
      second = connect(server);
    });
    afterEach(async () => {
      await first.close();
      await second.close();
    });

    const pid = (session) => session.call("pg_backend_pid()");

    /** Both outcomes, kept so that a refusal is not reported as unhandled while waiting. */
    const settle = (promise) =>
      promise.then((value) => ({ value }), (error) => ({ code: error.code ?? String(error) }));

    /**
     * `first` does its work and holds its transaction open; `second` starts and must be
     * seen waiting for it; then `first` ends. Returns what `second` got.
     */
    async function overlap(firstWork, secondWork, { end = "commit" } = {}) {
      const [firstPid, secondPid] = [await pid(first), await pid(second)];
      await first.run("begin");
      await firstWork(first);
      let finished = false;
      const waiting = settle(secondWork(second)).finally(() => (finished = true));
      const deadline = Date.now() + 10_000;
      for (;;) {
        const blockers = await db.call(`pg_blocking_pids(${secondPid})`);
        if (blockers.includes(firstPid)) break;
        assert.ok(!finished, "the second session did not wait");
        assert.ok(Date.now() < deadline, "the second session never waited");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await first.run(end);
      return waiting;
    }

    const create = (who, fields) => (s) => s.callAs(who.uid, calls.create(fields));
    const save = (who, changes, draft = who.draft) => (s) =>
      s.callAs(who.uid, calls.save(draft, changes));
    const revoke = (who) => (s) => s.call(`private.revoke_pilot_invite('${who.email}')`);
    const open = (who) => (s) => s.call(`private.open_account_deletion('${who.uid}')`);

    test("two saves of one revision: the later one is refused, nothing is lost", async () => {
      const who = await db.athleteWithDraft();
      const result = await overlap(save(who, { bio: "first" }), save(who, { bio: "second" }));
      assert.deepEqual(result, { code: "PT409" });
      const draft = await db.draftOf(who.uid);
      assert.equal(draft.bio, "first");
      assert.equal(draft.revision, 2);
    });

    test("a save that rolls back leaves room for the next", async () => {
      const who = await db.athleteWithDraft();
      const result = await overlap(
        save(who, { bio: "first", city: "Lost" }), save(who, { bio: "second" }), { end: "rollback" }
      );
      assert.equal(result.value.revision, 2);
      const draft = await db.draftOf(who.uid);
      assert.equal(draft.bio, "second");
      assert.equal(draft.city, "");
    });

    for (const [name, stop] of [["a revocation", revoke], ["an account deletion", open]]) {
      test(`${name} commits first: the waiting save is refused`, async () => {
        const who = await db.athleteWithDraft();
        assert.deepEqual(await overlap(stop(who), save(who, { bio: "late" })), { code: "42501" });
        assert.equal((await db.draftOf(who.uid)).revision, 1);
      });

      test(`${name} commits first: the waiting create leaves nothing`, async () => {
        const who = await db.athlete();
        const result = await overlap(stop(who), create(who, fieldsFor(who.uid, "late-create")));
        assert.deepEqual(result, { code: "42501" });
        assert.equal(await db.draftOf(who.uid), undefined);
        assert.equal(await db.liveOf(who.uid), undefined);
      });

      test(`${name} waits for a save in progress, then stops the next`, async () => {
        const who = await db.athleteWithDraft();
        await db.publish(who.uid);
        const result = await overlap(save(who, { bio: "in time" }), stop(who));
        assert.ok(["revoked", "opened"].includes(result.value), JSON.stringify(result));
        assert.equal((await db.draftOf(who.uid)).bio, "in time");
        assert.equal((await db.liveOf(who.uid)).is_published, false);
        const next = await settle(save(who, { bio: "x" }, { ...who.draft, revision: 2 })(second));
        assert.deepEqual(next, { code: "42501" });
      });
    }

    test("a founder editing participation by hand also holds a save off", async () => {
      const who = await db.athleteWithDraft();
      const result = await overlap(
        (s) => s.run(`delete from public.athlete_participation where owner_user_id = '${who.uid}'`),
        save(who, { bio: "late" })
      );
      assert.deepEqual(result, { code: "42501" });
    });

    test("two creates by one athlete make one draft", async () => {
      const who = await db.athlete();
      let made;
      const result = await overlap(
        async (s) => (made = await create(who, fieldsFor(who.uid, "double-click", { bio: "1" }))(s)),
        create(who, fieldsFor(who.uid, "double-click", { bio: "2" }))
      );
      assert.deepEqual(result.value, { ...made, created: false });
      assert.equal((await db.draftOf(who.uid)).bio, "1");
    });

    test("two athletes want one username: the second gets an error and nothing else", async () => {
      const [a, b] = [await db.athlete(), await db.athlete()];
      const result = await overlap(
        create(a, fieldsFor(a.uid, "same-name")), create(b, fieldsFor(b.uid, "same-name"))
      );
      assert.deepEqual(result, { code: "23505" });
      assert.equal(await db.draftOf(b.uid), undefined);
      assert.equal(await db.liveOf(b.uid), undefined);
      assert.ok(await db.draftOf(a.uid));
    });

    test("two accounts with one address: one claims the invitation", async () => {
      const a = await db.user();
      const b = await db.user(a.email);
      await db.invite(a.email);
      const attest = (who) => (s) => s.callAs(who.uid, calls.attest());
      assert.deepEqual(await overlap(attest(a), attest(b)), { value: "refused" });
      assert.equal(await db.callAs(b.uid, calls.status()), "not_invited");
    });

    test("claim and revocation: neither order leaves a revoked athlete eligible", async () => {
      const attest = (who) => (s) => s.callAs(who.uid, calls.attest());
      const early = await db.user();
      await db.invite(early.email);
      assert.deepEqual(await overlap(revoke(early), attest(early)), { value: "refused" });

      const late = await db.user();
      await db.invite(late.email);
      // The revocation did not know whose lock to take, so it asks to be run again.
      assert.deepEqual(await overlap(attest(late), revoke(late)), { code: "40001" });
      assert.equal(await revoke(late)(db), "revoked");
      assert.equal(await db.callAs(late.uid, "public.participation_allows_retention()"), false);
    });

    test("attesting twice at once makes one record, and both succeed", async () => {
      const who = await db.user();
      await db.invite(who.email);
      const attest = (s) => s.callAs(who.uid, calls.attest());
      assert.deepEqual(await overlap(attest, attest), { value: "already_initialized" });
      const events = await db.rows(
        "select 1 as n from public.participation_events where owner_user_id = $1", [who.uid]
      );
      assert.equal(events.length, 1);
    });

    test("an account deletion commits first: the waiting claim is refused", async () => {
      const who = await db.user();
      await db.invite(who.email);
      const result = await overlap(open(who), (s) => s.callAs(who.uid, calls.attest()));
      assert.deepEqual(result, { value: "refused" });
      const [invite] = await db.rows(
        "select owner_user_id from public.pilot_invites where email = $1", [who.email]
      );
      assert.equal(invite.owner_user_id, null);
    });

    test("the owner deletes a row while a create waits: create restores it", async () => {
      for (const table of ["athlete_profile_drafts", "athlete_profiles"]) {
        const who = await db.athleteWithDraft();
        const result = await overlap(
          (s) => s.as(who.uid, () => s.run(`delete from public.${table}`)),
          create(who, fieldsFor(who.uid, who.slug))
        );
        assert.equal(result.value.created, table === "athlete_profile_drafts");
        assert.equal((await db.draftOf(who.uid)).draft_id, result.value.draft_id);
        assert.equal((await db.liveOf(who.uid)).slug, who.slug);
      }
    });

    // Otherwise a save and the removal of the account could each wait for the other.
    test("a save does not lock the Auth user", async () => {
      const who = await db.athleteWithDraft();
      await first.run("begin");
      await save(who, { bio: "x" })(first);
      await second.run(`select 1 from auth.users where id = '${who.uid}' for update nowait`);
      await first.run("commit");
    });

    test("the owner deletes the draft while a save waits", async () => {
      const who = await db.athleteWithDraft();
      const remove = (s) =>
        s.as(who.uid, () => s.run("delete from public.athlete_profile_drafts"));
      assert.deepEqual(await overlap(remove, save(who, { bio: "x" })), { code: "PT409" });
      assert.equal(await db.draftOf(who.uid), undefined);
    });

    test("the account is removed while a save or a create is in progress", async () => {
      const remove = (who) => (s) => s.run(`delete from auth.users where id = '${who.uid}'`);
      const saving = await db.athleteWithDraft();
      const removed = await overlap(save(saving, { bio: "x" }), remove(saving));
      assert.equal(removed.code, undefined);
      assert.equal(await db.draftOf(saving.uid), undefined);

      const finishing = await db.athlete();
      const after = await overlap(
        create(finishing, fieldsFor(finishing.uid, "just-in-time")), remove(finishing)
      );
      assert.equal(after.code, undefined);
      assert.equal(await db.draftOf(finishing.uid), undefined);
      assert.equal(await db.liveOf(finishing.uid), undefined);

      const creating = await db.athlete();
      const result = await overlap(
        remove(creating), create(creating, fieldsFor(creating.uid, "too-late"))
      );
      assert.equal(result.code, "42501");
      assert.equal(await db.draftOf(creating.uid), undefined);
      assert.equal(await db.liveOf(creating.uid), undefined);
    });

    test("unpublishing never waits for a save, and other athletes never wait", async () => {
      const who = await db.athleteWithDraft();
      const other = await db.athleteWithDraft();
      await db.publish(who.uid);
      await first.run("begin");
      await save(who, { bio: "slow" })(first);
      await second.run("set lock_timeout = '2s'");
      assert.equal(await second.callAs(who.uid, calls.unpublish()), true);
      assert.equal((await save(other, { bio: "free" })(second)).revision, 2);
      await first.run("commit");
    });

    test("an isolation level that would hide a revocation is refused", async () => {
      const who = await db.athleteWithDraft();
      for (const level of ["repeatable read", "serializable"]) {
        await first.run(`begin isolation level ${level}`);
        await assert.rejects(first.call(`private.open_account_deletion('${who.uid}')`), {
          code: "25000",
        });
        await first.run("rollback");
      }
    });
  });

  test("many sessions at once: one winner per revision, and no deadlock", async () => {
    const athletes = [await db.athleteWithDraft(), await db.athleteWithDraft()];
    const sessions = Array.from({ length: 8 }, () => connect(server));
    try {
      const rounds = 15;
      for (let round = 1; round <= rounds; round += 1) {
        const outcomes = await Promise.all(
          sessions.map(async (session, index) => {
            const who = athletes[index % 2];
            const draft = { ...who.draft, revision: round };
            try {
              await session.callAs(who.uid, calls.save(draft, { bio: `${round}-${index}` }));
              return "saved";
            } catch (error) {
              return error.code;
            }
          })
        );
        assert.deepEqual(outcomes.toSorted(), [...Array(6).fill("PT409"), "saved", "saved"]);
      }

      // Everything that takes locks, for one athlete, all at once.
      const who = athletes[0];
      const draft = { ...who.draft, revision: rounds + 1 };
      const work = [
        (s) => s.callAs(who.uid, calls.save(draft, { bio: "end" })),
        (s) => s.callAs(who.uid, calls.create(fieldsFor(who.uid, who.slug))),
        (s) => s.callAs(who.uid, calls.attest()),
        (s) => s.callAs(who.uid, calls.accept("'v9', 'v9', 'v9'")),
        (s) => s.callAs(who.uid, calls.unpublish()),
        (s) => s.call(`private.revoke_pilot_invite('${who.email}')`),
        (s) => s.call(`private.open_account_deletion('${who.uid}')`),
        (s) => s.callAs(who.uid, calls.status()),
      ];
      const results = await Promise.allSettled(work.map((run, index) => run(sessions[index])));
      for (const { reason } of results) {
        if (reason) assert.ok(["42501", "PT409"].includes(reason.code), reason.code);
      }
      assert.equal(await db.callAs(who.uid, "public.participation_allows_retention()"), false);
      const after = await db.draftOf(who.uid);
      assert.ok(after.revision === rounds + 1 || after.bio === "end");
    } finally {
      await Promise.all(sessions.map((session) => session.close()));
    }
  });
});
