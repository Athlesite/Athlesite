/**
 * Publishing on a real PostgreSQL 17 server: the same behavior, then the races.
 *
 * Each race holds one transaction open, proves from pg_blocking_pids that the other session
 * is really waiting for it, and only then lets it finish. None relies on timing. The last
 * tests run everything at once, many times, looking for deadlocks and broken invariants.
 *
 * Always runs in CI, in the pinned container. Elsewhere: ATHLESITE_POSTGRES_TESTS=1, with
 * Docker or with ATHLESITE_LOCAL_PG_BIN (see postgres-local.mjs).
 *
 * This is not hosted Supabase: hosted concurrency is still gate H5.
 */
import { test, describe, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MODE, runDeletion } from "./lifecycle/orchestrator.mjs";
import {
  actor, BASE_SQL, calls, DESIGN_SQL, END_INSTALL, fieldsFor, INVITATION_SQL, M1_SQL, privateDraftSuite, PROJECT_STATE_SQL,
  PUBLISHING_SQL, STATUS_SQL,
} from "./m1-drafts-suite.mjs";
import { publishCalls, publisher, publishingSuite } from "./m1-publishing-suite.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";

async function start(files) {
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
const open = async () => {
  const server = await start([...BASE_SQL, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, END_INSTALL]);
  const session = server.connect();
  return {
    ...plain(session),
    close: async () => {
      await session.close();
      server.stop();
    },
  };
};

describe("publishing on PostgreSQL 17", { skip }, () => publishingSuite(open));
describe("private drafts with publishing added, on PostgreSQL 17", { skip }, () => privateDraftSuite(open));

/**
 * PUB-006. Everywhere else the owner is a superuser, whom no missing privilege ever stops. Hosted
 * Supabase's migration role is not one. Here the files are applied by a role that is not, and
 * owns what they create, and the whole flow must still work.
 *
 * The role's rights are this test's approximation of the hosted one, not a copy of it.
 */
describe("with an owner that is not a superuser, on PostgreSQL 17", { skip }, () => {
  let server;
  let db;
  before(async () => {
    const [platform, ...migrations] = BASE_SQL;
    server = await start([platform, `
      create role migration_owner nologin nosuperuser createrole bypassrls;
      create role authenticator nologin noinherit;
      grant anon, authenticated, service_role to authenticator;
      -- Founder review of PR #54: with this membership, 04 did not install.
      create role supabase_storage_admin nologin noinherit createrole;
      grant authenticator to supabase_storage_admin;
      grant create on database postgres to migration_owner;
      grant create, usage on schema public to migration_owner;
      grant usage on schema auth, storage, supabase_migrations to migration_owner;
      grant select on supabase_migrations.schema_migrations to migration_owner;
      grant select, references, trigger on auth.users to migration_owner;
      alter table storage.buckets owner to migration_owner;
      alter table storage.objects owner to migration_owner;
      alter default privileges for role migration_owner in schema public
        grant all on tables to anon, authenticated, service_role;
      alter default privileges for role migration_owner in schema public
        grant all on functions to anon, authenticated, service_role;
    `]);
    for (const sql of [...migrations, M1_SQL, PUBLISHING_SQL, INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, END_INSTALL]) {
      server.load(`set local role migration_owner;\n${sql}`);
    }
    db = connect(server);
  });
  after(async () => {
    await db?.close();
    server?.stop();
  });

  // INV-005. Why the triggers on auth.users stay ordinary ones: only the owner of the table may
  // change when they run, and this role, like the hosted one, is not. It may for its own tables.
  test("the guards of its own tables always run; those on auth.users it cannot change", async () => {
    assert.deepEqual(await db.call("private.guards_off()"), []);
    await db.run("begin");
    await db.run("set local role migration_owner");
    await assert.rejects(db.run("alter table auth.users enable always trigger shut_out_new_address"), { code: "42501" });
    await db.run("rollback");
    await db.run("begin");
    await db.run("set local role migration_owner");
    await db.call("private.start_cutover('m1b')");
    await db.call("private.clear_cutover('m1b')");
    await db.run("commit");
  });

  test("everything belongs to that owner, and publishing works", async () => {
    await db.checkOwnership("migration_owner");
    await db.call(publishCalls.switchTo(true));
    const who = await db.athleteWithDraft({ bio: "Hello" });
    await db.publishDraft(who.uid);
    assert.equal((await db.publicPage(who.slug))[0].bio, "Hello");
    assert.deepEqual(await db.call("private.unexpected_writers() || private.unexpected_callers()"), []);
    assert.equal(await db.openDeletion(who.uid), "opened");
    assert.equal(await db.callAs(who.uid, "public.own_deletion_is_open()"), true);
    await db.run(`delete from auth.users where id = '${who.uid}'`);
    assert.equal(await db.liveOf(who.uid), undefined);
  });

  // INV-001B. Supabase Auth changes addresses as a role of its own, with no rights to these tables.
  test("a role that only manages accounts can change an address, and the new one is still shut out", async () => {
    const who = await db.athlete();
    const next = `next-${who.email}`;
    await db.invite(next);
    await db.run("create role test_auth_admin nologin");
    await db.run("grant usage on schema auth to test_auth_admin");
    await db.run("grant select, update on auth.users to test_auth_admin");
    await db.openDeletion(who.uid);
    await db.run("begin");
    await db.run("set local role test_auth_admin");
    await db.run(`update auth.users set email = '${next}' where id = '${who.uid}'`);
    await db.run("commit");
    const [row] = await db.rows("select revoked_at is not null as revoked, (select string_agg(a.owner_user_id::text, ',' order by a.owner_user_id) from private.deletion_addresses a where a.email = i.email) as shut_out_by from public.pilot_invites i where email = $1", [next]);
    assert.deepEqual(row, { revoked: true, shut_out_by: who.uid });

    // The rest of what it does: sign-up, confirming, and an administrator's removal and return.
    await db.run("grant insert, delete on auth.users to test_auth_admin");
    const asAuth = async (sql) => {
      await db.run("begin");
      await db.run("set local role test_auth_admin");
      await db.run(sql);
      await db.run("commit");
    };
    const make = (uid, email, confirmed) =>
      asAuth(`insert into auth.users (id, email, email_confirmed_at) values ('${uid}', '${email}', ${confirmed})`);
    const [fresh, direct] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    for (const [uid, confirmed] of [[fresh, "null"], [direct, "now()"]]) {
      await db.invite(`${uid}@example.com`);
      await make(uid, `${uid}@example.com`, confirmed);
      await asAuth(`update auth.users set email_confirmed_at = now() where id = '${uid}'`);
      assert.equal(await db.callAs(uid, calls.attest()), "initialized");
    }
    await asAuth(`delete from auth.users where id = '${who.uid}'`);
    await db.invite(`back-${who.email}`);
    await make(who.uid, `back-${who.email}`, "now()");
    assert.equal(await db.call(`(select revoked_at is not null from public.pilot_invites where email = 'back-${who.email}')`), true);
    await db.run("drop owned by test_auth_admin");
    await db.run("drop role test_auth_admin");
  });

  // PUB-003. The check at COMMIT runs as whoever commits. Here that is a role that can read and
  // write nothing, as the publisher will be, and the check must work for it too.
  test("a publisher that can only call commit is still refused at COMMIT once it is too late", async () => {
    await db.run("create role test_publisher nologin noinherit nobypassrls");
    await db.run("grant usage on schema public to test_publisher");
    await db.run("grant execute on function public.commit_publication(uuid, uuid) to test_publisher");
    const late = await db.athleteWithDraft();
    const timely = await db.athleteWithDraft();
    for (const [who, expires] of [[late, true], [timely, false]]) {
      const record = await db.begin(who.uid);
      await db.upload(record);
      if (expires) await db.run(`update public.published_media set expires_at = clock_timestamp() + interval '1 second' where id = '${record.publication_id}'`);
      const session = server.connect();
      try {
        await session.run("set role test_publisher");
        await session.run("begin");
        await session.run(`select public.commit_publication('${record.publication_id}', '${who.uid}')`);
        if (expires) {
          await new Promise((resolve) => setTimeout(resolve, 1_200));
          await assert.rejects(session.run("commit"), { code: "PT409", detail: "expired" });
        } else {
          await session.run("commit");
        }
      } finally {
        await session.close();
      }
    }
    assert.deepEqual(await db.publicPage(late.slug), []);
    assert.equal((await db.liveOf(late.uid)).published_at, null);
    assert.equal((await db.publicPage(timely.slug)).length, 1);
  });
});

// PUB-007. The other tests rely on this to tell one refusal from another.
describe("what the PostgreSQL test connection reports", { skip }, () => {
  let server;
  let session;
  before(async () => {
    server = await start([]);
    session = server.connect();
  });
  after(async () => {
    await session?.close();
    server?.stop();
  });
  // With notices on, which are otherwise off, so that one is there to be confused with.
  const raise = (code, detail) =>
    session.run(`do $$ begin set local client_min_messages = notice; raise notice 'n' using detail = 'of the notice'; raise exception 'm' using errcode = '${code}'${detail ? `, detail = '${detail}'` : ""}; end $$`)
      .then(() => assert.fail("nothing was raised"), ({ code: got, detail: why, message }) => ({ got, why, message }));

  test("the code and the detail of each error, and never those of another", async () => {
    assert.deepEqual(await raise("PT409", "expired"), { got: "PT409", why: "expired", message: "PostgreSQL error PT409" });
    assert.deepEqual(await raise("PT409", "live"), { got: "PT409", why: "live", message: "PostgreSQL error PT409" });
    assert.equal((await raise("42501")).why, undefined);
    for (const detail of ["two\nlines", " kept as it is  ", "draft\nERROR:  42501: quoted\nDETAIL:  too"]) {
      assert.equal((await raise("P0001", detail)).why, detail);
    }
    assert.deepEqual((await session.query("select 1 as n")).rows, [{ n: 1 }]);
  });

  test("nothing can wait for ever: each limit is set on the server and takes effect", async () => {
    const limits = await session.query(`select name, setting::int / 1000 as seconds from pg_settings
      where name in ('statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout') order by name`);
    assert.deepEqual(limits.rows, [
      { name: "idle_in_transaction_session_timeout", seconds: 60 },
      { name: "lock_timeout", seconds: 30 }, { name: "statement_timeout", seconds: 60 },
    ]);

    // Shorter here, to see each one happen.
    const [slow, holder, waiter] = [server.connect(), server.connect(), server.connect()];
    try {
      await slow.run("set statement_timeout = '200ms'");
      await assert.rejects(slow.run("select pg_sleep(30)"), { code: "57014" });
      await holder.run("begin");
      await holder.run("select pg_advisory_xact_lock(9, 9)");
      await waiter.run("set lock_timeout = '200ms'");
      await assert.rejects(waiter.run("select pg_advisory_xact_lock(9, 9)"), { code: "55P03" });
      // The connection is usable afterwards.
      assert.deepEqual((await waiter.query("select 2 as n")).rows, [{ n: 2 }]);

      const holderPid = (await holder.query("select pg_backend_pid() as pid")).rows[0].pid;
      await holder.run("set idle_in_transaction_session_timeout = '200ms'");
      // PUB-007B. The server ends this connection, and says why in its own log. psql cannot be asked:
      // on Windows the last message can be lost with the connection.
      assert.equal(await server.endingOf(holderPid), "25P03");
      await assert.rejects(holder.run("select 1"), /^Error: psql ended/);
      await waiter.run("select pg_advisory_xact_lock(9, 9)");
    } finally {
      await Promise.all([slow, holder, waiter].map((s) => s.close()));
    }
  });

  // PUB-007B. Each of these also loses the connection and releases its locks.
  test("a connection lost for another reason is not taken for a timeout", async () => {
    const [ended, left, open] = [server.connect(), server.connect(), server.connect()];
    try {
      const pids = [];
      for (const s of [ended, left, open]) {
        pids.push((await s.query("select pg_backend_pid() as pid")).rows[0].pid);
        await s.run("begin");
      }
      await session.run(`select pg_terminate_backend(${pids[0]})`);
      assert.equal(await server.endingOf(pids[0]), "57P01");
      await assert.rejects(ended.run("select 1"), /^Error: psql ended/);
      await left.close();
      for (const pid of pids.slice(1)) {
        await assert.rejects(server.endingOf(pid, 500), /no reason in the server's log/);
      }
    } finally {
      await Promise.all([ended, left, open].map((s) => s.close()));
    }
  });

  test("a server that does not answer is given up by the connection itself", async () => {
    const stuck = server.connect({ deadline: 500 });
    await assert.rejects(stuck.run("select pg_sleep(20)"), { code: "CLIENT_DEADLINE" });
    await assert.rejects(stuck.run("select 1"), { code: "CLIENT_DEADLINE" });
    await stuck.close();
  });

  test("a check for the wrong reason fails", async () => {
    const error = await session.run("do $$ begin raise exception 'm' using errcode = 'PT409', detail = 'expired'; end $$").catch((e) => e);
    await assert.rejects(assert.rejects(Promise.reject(error), { code: "PT409", detail: "live" }), { code: "ERR_ASSERTION" });
    await assert.rejects(Promise.reject(error), { code: "PT409", detail: "expired" });
  });
});

describe("publishing races", { skip }, () => {
  let server;
  let db;
  let first;
  let second;

  before(async () => {
    server = await start([...BASE_SQL, M1_SQL]);
    db = connect(server);
  });
  after(async () => {
    await db?.close();
    server?.stop();
  });

  // Runs first: the other tests then use the database this one left behind.
  test("if the file fails at its last statement, nothing of it remains", async () => {
    const state = () => db.call(`(
      select jsonb_build_object(
        'relations', (select jsonb_agg(relname || coalesce(relacl::text, '') order by relname) from pg_class where relnamespace = 'public'::regnamespace),
        'functions', (select jsonb_agg(oid::regprocedure::text order by oid::regprocedure::text) from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace)),
        'columns', (select count(*) from pg_attribute where attrelid = 'public.athlete_profiles'::regclass and not attisdropped),
        'triggers', (select count(*) from pg_trigger where not tgisinternal)
      ))`);
    const untouched = await state();
    assert.throws(() => server.load(`${PUBLISHING_SQL}\nselect 1 / 0;`), /division by zero/);
    assert.deepEqual(await state(), untouched);
    // Nor when a platform role is in the way: the Supabase CLI's own login is a member of the owner.
    await db.run("create role cli_login_postgres nologin noinherit");
    await db.run(`grant "${await db.call("current_user::text")}" to cli_login_postgres`);
    assert.throws(() => server.load(PUBLISHING_SQL), /cli_login_postgres:owner:athlete_profiles/);
    assert.deepEqual(await state(), untouched);
    // Nor when that login belongs to nothing at all.
    await db.run(`revoke "${await db.call("current_user::text")}" from cli_login_postgres`);
    assert.throws(() => server.load(PUBLISHING_SQL), /cli_login_postgres:role:present/);
    assert.deepEqual(await state(), untouched);
    await db.run("drop role cli_login_postgres");
    server.load(PUBLISHING_SQL);
    for (const sql of [INVITATION_SQL, PROJECT_STATE_SQL, DESIGN_SQL, STATUS_SQL, END_INSTALL]) server.load(sql);
    assert.equal((await state()).columns, untouched.columns + 6);
    await db.call(publishCalls.switchTo(true));
  });

  const settle = (promise) =>
    promise.then(
      (value) => ({ value }),
      ({ code, detail, message }) => ({ code: code ?? message, ...(code === "PT409" && { detail }) })
    );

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

    /**
     * `first` does its work and holds its transaction open; `second` starts and must be seen
     * waiting for it; then `first` ends. Returns what `second` got.
     */
    async function overlap(firstWork, secondWork, { end = "commit", meanwhile } = {}) {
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
      await meanwhile?.();
      await first.run(end);
      return waiting;
    }

    /** An athlete with an attempt ready to commit. */
    async function ready(changes) {
      const who = await db.athleteWithDraft(changes);
      const record = await db.begin(who.uid);
      await db.upload(record);
      return { ...who, record };
    }
    const commit = (who, record = who.record) => (s) => s.commit(record, who.uid);
    const save = (who, changes) => (s) => s.callAs(who.uid, calls.save(who.draft, changes));
    const unpublish = (who) => (s) => s.callAs(who.uid, calls.unpublish());
    const remove = (who, table) => (s) => s.as(who.uid, () => s.run(`delete from public.${table}`));
    const revoke = (who) => (s) => s.call(`private.revoke_pilot_invite('${who.email}')`);
    const openDeletion = (who) => (s) => s.openDeletion(who.uid);
    const removeAccount = (who) => (s) => s.run(`delete from auth.users where id = '${who.uid}'`);
    const published = async (who) => (await db.publicPage(who.slug)).length === 1;
    const states = async (who) => (await db.records(who.uid)).map((r) => r.state);

    /** The live row still says exactly what it said before anyone tried to publish. */
    async function neverPublished(who) {
      const live = await db.liveOf(who.uid);
      assert.equal(await published(who), false);
      if (!live) return;
      for (const name of ["published_at", "hero_photo_path", "hero_source_path", "design_settings"]) {
        assert.equal(live[name], null, name);
      }
      assert.equal(live.first_name, "");
    }

    test("a save commits first: the reviewed snapshot is stale", async () => {
      const who = await ready();
      assert.deepEqual(await overlap(save(who, { bio: "newer" }), commit(who)), { code: "PT409", detail: "draft" });
      await neverPublished(who);
    });

    test("a save that rolls back does not stop the commit", async () => {
      const who = await ready({ bio: "reviewed" });
      const result = await overlap(save(who, { bio: "lost" }), commit(who), { end: "rollback" });
      assert.equal(result.value.still_published, true);
      assert.equal((await db.liveOf(who.uid)).bio, "reviewed");
    });

    test("a commit is first: the waiting save succeeds and the page keeps what was reviewed", async () => {
      const who = await ready({ bio: "reviewed" });
      const result = await overlap(commit(who), save(who, { bio: "next" }));
      assert.equal(result.value.revision, 2);
      assert.equal((await db.liveOf(who.uid)).bio, "reviewed");
      assert.equal((await db.draftOf(who.uid)).bio, "next");
    });

    test("a commit that rolls back leaves nothing, and the same attempt still works", async () => {
      const who = await ready();
      const before = await db.liveOf(who.uid);
      const result = await overlap(commit(who), commit(who), { end: "rollback" });
      assert.deepEqual(result.value, {
        publication_id: who.record.publication_id, replayed: false, still_published: true,
      });
      assert.equal((await db.liveOf(who.uid)).revision, before.revision + 1);
    });

    // D-SLUG-001. The unique index alone lets the second one in: by then the page is gone again.
    test("a username published and its page deleted while another athlete waits for it stays taken", async () => {
      const wish = "both-want-this";
      const publishAndDelete = (who) => async (s) => {
        await s.commit(who.record, who.uid);
        await s.run(`delete from public.athlete_profiles where owner_user_id = '${who.uid}'`);
      };
      const wanting = async () => {
        const who = await db.athleteWithDraft();
        await db.save(who.uid, { slug: wish });
        const record = await db.begin(who.uid);
        await db.upload(record);
        return { ...who, record };
      };
      const creates = (who) => (s) => s.callAs(who.uid, calls.create(fieldsFor(who.uid, wish)));

      // Undone, it takes nothing: the other gets it.
      const [undone, lucky] = [await wanting(), await db.athlete()];
      assert.equal((await overlap(publishAndDelete(undone), creates(lucky), { end: "rollback" })).code, undefined);
      assert.equal((await db.liveOf(lucky.uid)).slug, wish);
      await db.run(`delete from public.athlete_profiles where owner_user_id = '${lucky.uid}'`);

      const [holder, late, rival] = [await wanting(), await db.athlete(), await wanting()];
      assert.equal((await overlap(publishAndDelete(holder), creates(late))).code, "23505");
      assert.equal(await db.liveOf(late.uid), undefined);
      assert.equal((await settle(commit(rival)(second))).code, "23505", "nor by publishing");
      assert.equal(await db.call(`(select owner_user_id::text from private.published_usernames where slug = '${wish}')`), holder.uid);
    });

    // D-SLUG-001. A transaction that sees the database as it was before the username was published
    // cannot see the reservation either, and the page is gone. Only the tables' owner can do this.
    test("an old snapshot cannot give a published username to somebody else", async () => {
      for (const level of ["repeatable read", "serializable"]) {
        const [holder, late, mover, open] = [await ready(), await db.athlete(), await db.athleteWithDraft(), await ready()];
        const slug = holder.slug;
        await commit(open)(db);
        const writes = [
          `insert into public.athlete_profiles (owner_user_id, slug) values ('${late.uid}', '${slug}')`,
          `update public.athlete_profiles set slug = '${slug}' where owner_user_id = '${mover.uid}'`,
          `update public.athlete_profiles set owner_user_id = '${late.uid}' where owner_user_id = '${mover.uid}'`,
        ];
        await second.run(`begin isolation level ${level}`);
        await second.rows("select count(*) from public.athlete_profiles");
        await commit(holder)(db);
        await db.run(`delete from public.athlete_profiles where owner_user_id = '${holder.uid}'`);
        assert.deepEqual(await second.rows("select 1 from private.published_usernames where slug = $1", [slug]), [], "it cannot see it");
        for (const sql of writes) {
          await second.run("savepoint s");
          await assert.rejects(second.run(sql), { code: "25000" }, `${level}: ${sql}`);
          await second.run("rollback to savepoint s");
        }
        // Taking a page down is never refused for this, nor is anything that leaves the username alone.
        await second.run(`update public.athlete_profiles set is_published = false where owner_user_id = '${open.uid}'`);
        await second.run("commit");
        assert.equal(await published(open), false);
        // As every connection normally works, it is seen, and its owner gets it back.
        for (const sql of writes.slice(0, 2)) await assert.rejects(db.run(sql), { code: "23505" }, sql);
        await db.callAs(holder.uid, calls.create(fieldsFor(holder.uid, slug)));
        assert.equal((await db.liveOf(holder.uid)).slug, slug);
      }
    });

    test("two athletes commit the same username at once: one has it, the other keeps nothing", async () => {
      const both = [];
      for (let n = 0; n < 2; n += 1) {
        const who = await db.athleteWithDraft();
        await db.save(who.uid, { slug: "same-moment" });
        who.record = await db.begin(who.uid);
        await db.upload(who.record);
        both.push(who);
      }
      assert.equal((await overlap(commit(both[0]), commit(both[1]))).code, "23505");
      assert.deepEqual(await db.rows("select owner_user_id from private.published_usernames where slug = 'same-moment'"), [{ owner_user_id: both[0].uid }]);
      await neverPublished(both[1]);
    });

    test("one attempt committed twice at once is published once", async () => {
      const who = await ready();
      const result = await overlap(commit(who), commit(who));
      assert.deepEqual(result.value, {
        publication_id: who.record.publication_id, replayed: true, still_published: true,
      });
      assert.equal((await db.liveOf(who.uid)).revision, 2);
      assert.deepEqual(await states(who), ["live"]);
    });

    test("unpublishing first: the waiting commit does not bring the page back", async () => {
      const who = await db.athleteWithDraft();
      await db.publishDraft(who.uid);
      const record = await db.begin(who.uid);
      await db.upload(record);
      assert.deepEqual(await overlap(unpublish(who), commit(who, record)), { code: "PT409", detail: "live" });
      assert.equal(await published(who), false);
    });

    test("a commit is first: the waiting unpublish wins", async () => {
      const who = await ready();
      assert.deepEqual(await overlap(commit(who), unpublish(who)), { value: true });
      assert.equal(await published(who), false);
      assert.equal((await commit(who)(db)).still_published, false);
    });

    for (const table of ["athlete_profiles", "athlete_profile_drafts"]) {
      test(`the owner deletes ${table} first: the commit is refused`, async () => {
        const who = await ready();
        assert.deepEqual(await overlap(remove(who, table), commit(who)), { code: "PT409", detail: table === "athlete_profiles" ? "live" : "draft" });
        await neverPublished(who);
      });

      test(`a commit is first: the owner's delete of ${table} still happens`, async () => {
        const who = await ready();
        assert.equal((await overlap(commit(who), remove(who, table))).code, undefined);
        const gone = table === "athlete_profiles" ? await db.liveOf(who.uid) : await db.draftOf(who.uid);
        assert.equal(gone, undefined);
        assert.equal(await published(who), table !== "athlete_profiles");
      });
    }

    for (const [name, stop] of [["a revocation", revoke], ["an account deletion", openDeletion]]) {
      test(`${name} commits first: the waiting commit publishes nothing`, async () => {
        const who = await ready();
        assert.deepEqual(await overlap(stop(who), commit(who)), { code: "42501" });
        await neverPublished(who);
      });

      test(`${name} commits first: the waiting begin records nothing`, async () => {
        const who = await db.athleteWithDraft();
        const seen = await db.seen(who.uid);
        const result = await overlap(stop(who), (s) => s.callAs(who.uid, publishCalls.begin(seen)));
        assert.deepEqual(result, { code: "42501" });
        assert.deepEqual(await states(who), []);
      });

      test(`${name} waits for a commit in progress, then takes the page down`, async () => {
        const who = await ready();
        const result = await overlap(commit(who), stop(who));
        assert.ok(["revoked", "opened"].includes(result.value), JSON.stringify(result));
        assert.equal(await published(who), false);
      });
    }

    test("the switch goes off first: the waiting commit is refused", async () => {
      const who = await ready();
      const off = (s) => s.call(publishCalls.switchTo(false));
      assert.deepEqual(await overlap(off, commit(who)), { code: "PT503" });
      await neverPublished(who);
      await db.call(publishCalls.switchTo(true));
    });

    test("the switch goes off and on again while a commit waits: the old attempt is dead", async () => {
      const who = await ready();
      const flick = async (s) => {
        await s.call(publishCalls.switchTo(false));
        await s.call(publishCalls.switchTo(true));
      };
      assert.deepEqual(await overlap(flick, commit(who)), { code: "PT409", detail: "switched-off" });
      await neverPublished(who);
    });

    test("switching off waits for a commit in progress", async () => {
      const who = await ready();
      const result = await overlap(commit(who), (s) => s.call(publishCalls.switchTo(false)));
      assert.equal(result.value.enabled, false);
      assert.equal(await published(who), true);
      const next = await db.athleteWithDraft();
      const seen = await db.seen(next.uid);
      assert.deepEqual(await settle(db.callAs(next.uid, publishCalls.begin(seen))), { code: "PT503" });
      await db.call(publishCalls.switchTo(true));
    });

    test("two begins at once: one attempt is left, and only it can commit", async () => {
      const who = await db.athleteWithDraft();
      const seen = await db.seen(who.uid);
      let early;
      const begin = (s) => s.callAs(who.uid, publishCalls.begin(seen));
      const late = await overlap(async (s) => (early = await begin(s)), begin);
      assert.deepEqual(await states(who), ["abandoned", "pending"]);
      await db.upload(early);
      await db.upload(late.value);
      assert.deepEqual(await settle(db.commit(early, who.uid)), { code: "PT409", detail: "abandoned" });
      assert.equal((await db.commit(late.value, who.uid)).still_published, true);
    });

    test("a begin and a commit of the attempt before it: whichever is first decides", async () => {
      const one = await ready();
      const seen = await db.seen(one.uid);
      const begin = (who, from) => (s) => s.callAs(who.uid, publishCalls.begin(from));
      assert.deepEqual(await overlap(begin(one, seen), commit(one)), { code: "PT409", detail: "abandoned" });
      await neverPublished(one);

      const two = await ready();
      const before = await db.seen(two.uid);
      // The commit changed the page, so what the second begin reviewed is stale.
      assert.deepEqual(await overlap(commit(two), begin(two, before)), { code: "PT409", detail: "live" });
      assert.deepEqual(await states(two), ["live"]);
    });

    /** Two athletes with attempts ready, whose drafts both want this username. */
    async function rivals(slug) {
      const both = [];
      for (let n = 0; n < 2; n += 1) {
        const who = await db.athleteWithDraft();
        await db.save(who.uid, { slug });
        const record = await db.begin(who.uid);
        await db.upload(record);
        both.push({ ...who, record });
      }
      return both;
    }

    test("two athletes want one username: one page gets it, the other changes nothing", async () => {
      const [x, y] = await rivals("only-one-gets-it");
      assert.deepEqual(await overlap(commit(x), commit(y)), { code: "23505" });
      await neverPublished(y);
      assert.equal((await db.liveOf(y.uid)).slug, y.slug);
      assert.equal((await db.liveOf(x.uid)).slug, "only-one-gets-it");
    });

    test("the first of two rolls back: the second gets the username", async () => {
      const [x, y] = await rivals("second-chance");
      const result = await overlap(commit(x), commit(y), { end: "rollback" });
      assert.equal(result.value.still_published, true);
      assert.equal((await db.liveOf(y.uid)).slug, "second-chance");
      await neverPublished(x);
    });

    /** Gives the attempt 3 seconds, and returns a `meanwhile` that lasts until they are over. */
    async function expiringSoon({ record }) {
      const row = `from public.published_media where id = '${record.publication_id}'`;
      await db.run(`update public.published_media set expires_at = clock_timestamp() + interval '3 seconds' where id = '${record.publication_id}'`);
      const expired = `(select clock_timestamp() >= expires_at ${row})`;
      return async () => {
        assert.equal(await db.call(expired), false, "the commit must start while it is valid");
        while (!(await db.call(expired))) await new Promise((resolve) => setTimeout(resolve, 50));
      };
    }

    test("an attempt that expires while its commit waits is refused", async () => {
      const who = await ready();
      const meanwhile = await expiringSoon(who);
      const holdOwner = (s) => s.call(`private.lock_owner('${who.uid}')::text`);
      assert.deepEqual(await overlap(holdOwner, commit(who), { meanwhile }), { code: "PT409", detail: "expired" });
      await neverPublished(who);
    });

    // PUB-003. This wait is inside the write itself, on the unique username, after the first
    // expiry check has passed. The other athlete rolls back, so nothing else refuses the commit.
    test("an attempt that expires while its commit waits for a username is refused", async () => {
      const [x, y] = await rivals("too-late-for-it");
      const before = await db.records(y.uid);
      const meanwhile = await expiringSoon(y);
      const result = await overlap(commit(x), commit(y), { end: "rollback", meanwhile });
      assert.deepEqual(result, { code: "PT409", detail: "expired" });
      await neverPublished(y);
      assert.equal((await db.liveOf(y.uid)).slug, y.slug);
      assert.deepEqual((await db.records(y.uid)).map((r) => [r.id, r.state, r.live_revision_committed]),
        before.map((r) => [r.id, "pending", null]));
      // Nothing is stuck: a new attempt gets the username.
      await db.publishDraft(y.uid);
      assert.equal((await db.liveOf(y.uid)).slug, "too-late-for-it");
    });

    // PUB-003, the part no check inside commit_publication can see: it has already returned.
    test("an attempt that expires while its transaction is held open is refused at COMMIT", async () => {
      const who = await ready();
      const wait = await expiringSoon(who);
      await first.run("begin");
      assert.equal((await commit(who)(first)).still_published, true);
      await wait();
      assert.equal(await published(who), false, "not visible to anyone while it is held open");
      await assert.rejects(first.run("commit"), { code: "PT409", detail: "expired" });
      await neverPublished(who);
      assert.deepEqual(await states(who), ["pending"]);
      // Its locks are gone with it.
      await second.run("set lock_timeout = '2s'");
      const seen = await db.seen(who.uid);
      const again = await second.callAs(who.uid, publishCalls.begin(seen));
      await db.upload(again);
      assert.equal((await commit(who, again)(second)).still_published, true);
    });

    // Founder decision of 2026-12-13: opening a deletion ends an unclaimed invitation too.
    describe("an unclaimed invitation, a deletion and another account with the same address", () => {
      const attest = (who) => (s) => s.callAs(who.uid, calls.attest());
      const open = (who) => (s) => s.call(`private.open_account_deletion('${who.uid}')`);
      const inviteOf = async (email) =>
        (await db.rows("select owner_user_id, revoked_at is not null as revoked, (select string_agg(a.owner_user_id::text, ',' order by a.owner_user_id) from private.deletion_addresses a where a.email = i.email) as shut_out_by from public.pilot_invites i where email = $1", [email]))[0];
      async function sameAddress() {
        const leaving = await db.user();
        await db.invite(leaving.email);
        return { leaving, other: await db.user(leaving.email), email: leaving.email };
      }

      test("the other account claims first: the invitation is theirs and stays", async () => {
        const { leaving, other, email } = await sameAddress();
        const result = await overlap(attest(other), open(leaving));
        assert.deepEqual(result.value, { deletion: "opened", unclaimed_invitation: "claimed_by_another" });
        assert.deepEqual(await inviteOf(email), { owner_user_id: other.uid, revoked: false, shut_out_by: leaving.uid });
        assert.equal(await db.call(`private.owner_eligible('${other.uid}')`), true);
      });

      test("the deletion is first: the other account's claim is refused", async () => {
        const { leaving, other, email } = await sameAddress();
        assert.deepEqual(await overlap(open(leaving), attest(other)), { value: "refused" });
        assert.deepEqual(await inviteOf(email), { owner_user_id: null, revoked: true, shut_out_by: leaving.uid });
      });

      test("the deletion is first and rolls back: the claim goes through", async () => {
        const { leaving, other, email } = await sameAddress();
        assert.deepEqual(await overlap(open(leaving), attest(other), { end: "rollback" }), { value: "initialized" });
        assert.deepEqual(await inviteOf(email), { owner_user_id: other.uid, revoked: false, shut_out_by: null });
      });

      test("the account's own claim: whichever is first, nothing is left to claim", async () => {
        const one = await db.user();
        await db.invite(one.email);
        const late = await overlap(attest(one), open(one));
        assert.deepEqual(late.value, { deletion: "opened", unclaimed_invitation: "none" });
        assert.equal((await inviteOf(one.email)).revoked, true);

        const two = await db.user();
        await db.invite(two.email);
        assert.deepEqual(await overlap(open(two), attest(two)), { value: "refused" });
        for (const who of [one, two]) {
          assert.equal(await db.call(`private.owner_eligible('${who.uid}')`), false);
          await removeAccount(who)(db);
          assert.equal(await attest(await db.user(who.email))(db), "refused");
        }
      });

      test("a founder deletes the row at that moment: there is none, and nothing fails", async () => {
        const { leaving, email } = await sameAddress();
        const result = await overlap((s) => s.run(`delete from public.pilot_invites where email = '${email}'`), open(leaving));
        assert.deepEqual(result.value, { deletion: "opened", unclaimed_invitation: "none" });
        assert.deepEqual(await inviteOf(email), { owner_user_id: null, revoked: true, shut_out_by: leaving.uid });
      });

      // INV-001. A founder inviting the address, or giving it back, at the moment the deletion opens.
      const invite = (email) => (s) => s.invite(email);
      const giveBack = (email) => (s) => s.run(`update public.pilot_invites set revoked_at = null where email = '${email}'`);

      test("invited at that moment: whichever is first, the address ends up without access", async () => {
        const one = await db.user();
        assert.deepEqual((await overlap(invite(one.email), open(one))).value, { deletion: "opened", unclaimed_invitation: "revoked" });
        const two = await db.user();
        assert.deepEqual(await overlap(open(two), invite(two.email)), { code: "23505" });
        const three = await db.user();
        assert.deepEqual((await overlap(invite(three.email), open(three), { end: "rollback" })).value, { deletion: "opened", unclaimed_invitation: "none" });
        for (const who of [one, two, three]) {
          assert.deepEqual(await inviteOf(who.email), { owner_user_id: null, revoked: true, shut_out_by: who.uid });
          assert.equal(await attest(await db.user(who.email))(db), "refused");
        }
      });

      test("the deletion is first and rolls back: the invitation is made, and works", async () => {
        const who = await db.user();
        assert.equal((await overlap(open(who), invite(who.email), { end: "rollback" })).code, undefined);
        assert.equal(await attest(who)(db), "initialized");
      });

      // INV-001B. The account changes its address to an invited one while its deletion opens.
      const changeTo = (who, email) => (s) => s.run(`update auth.users set email = '${email}' where id = '${who.uid}'`);
      const shutOutFor = async (email, who) => {
        assert.deepEqual(await inviteOf(email), { owner_user_id: null, revoked: true, shut_out_by: who.uid });
        await removeAccount(who)(db);
        assert.equal(await attest(await db.user(email))(db), "refused");
      };

      test("the address is changed at that moment: whichever is first, the new one is shut out", async () => {
        const [one, two, three] = [await db.user(), await db.user(), await db.user()];
        for (const { email } of [one, two, three]) await db.invite(`next-${email}`);
        assert.deepEqual(await overlap(changeTo(one, `next-${one.email}`), open(one)), { value: { deletion: "opened", unclaimed_invitation: "revoked" } });
        assert.equal((await overlap(open(two), changeTo(two, `next-${two.email}`))).code, undefined);
        assert.equal((await overlap(open(three), changeTo(three, `next-${three.email}`), { end: "rollback" })).code, undefined);
        await shutOutFor(`next-${one.email}`, one);
        await shutOutFor(`next-${two.email}`, two);
        assert.deepEqual(await inviteOf(`next-${three.email}`), { owner_user_id: null, revoked: false, shut_out_by: null }, "no deletion, nothing ended");
      });

      test("the address is changed while a founder invites it, or another account claims it", async () => {
        const opened = async () => {
          const who = await db.user();
          await open(who)(db);
          return who;
        };
        const one = await opened();
        assert.equal((await overlap(invite(`next-${one.email}`), changeTo(one, `next-${one.email}`))).code, undefined);
        await shutOutFor(`next-${one.email}`, one);
        const two = await opened();
        assert.deepEqual(await overlap(changeTo(two, `next-${two.email}`), invite(`next-${two.email}`)), { code: "23505" });
        await shutOutFor(`next-${two.email}`, two);

        const three = await opened();
        const invited = await sameAddress();
        assert.equal((await overlap(attest(invited.other), changeTo(three, invited.email))).code, undefined);
        assert.deepEqual(await inviteOf(invited.email), { owner_user_id: invited.other.uid, revoked: false, shut_out_by: three.uid });
        const again = await sameAddress();
        assert.deepEqual(await overlap(changeTo(three, again.email), attest(again.other)), { value: "refused" });
        await shutOutFor(again.email, three);
      });

      test("a change of address that waits for the account's own claim does not stop it", async () => {
        const who = await db.user();
        await db.invite(who.email);
        // The claim points a foreign key at the very row that the waiting change has locked.
        const holdOwner = (s) => s.run(`select private.lock_owner('${who.uid}')`);
        const result = await overlap(holdOwner, changeTo(who, `next-${who.email}`), {
          meanwhile: async () => assert.equal(await attest(who)(first), "initialized"),
        });
        assert.equal(result.code, undefined);
      });

      // INV-001C.
      test("a founder names the address while the person is back and claiming it", async () => {
        const settleAddress = (who, email) => (s) => s.call(`private.settle_deletion_address('${who.uid}', '${email}')`);
        const gone = async () => {
          const who = await db.athlete();
          await removeAccount(who)(db);
          await open(who)(db);
          const email = `old-${who.email}`;
          await db.invite(email);
          return { who, email, back: await db.user(email) };
        };
        const one = await gone();
        assert.deepEqual(await overlap(settleAddress(one.who, one.email), attest(one.back)), { value: "refused" });
        assert.deepEqual(await inviteOf(one.email), { owner_user_id: null, revoked: true, shut_out_by: one.who.uid });
        const two = await gone();
        assert.deepEqual(await overlap(attest(two.back), settleAddress(two.who, two.email)), { code: "55000" });
        assert.equal((await open(two.who)(db)).unclaimed_invitation, "address_unknown");
      });

      test("given back or deleted at that moment: whichever is first, it stays ended", async () => {
        const revoked = async () => {
          const { leaving, email } = await sameAddress();
          await db.run(`update public.pilot_invites set revoked_at = now() where email = '${email}'`);
          return { leaving, email };
        };
        const one = await revoked();
        assert.deepEqual((await overlap(giveBack(one.email), open(one.leaving))).value, { deletion: "opened", unclaimed_invitation: "revoked" });
        const two = await revoked();
        assert.deepEqual(await overlap(open(two.leaving), giveBack(two.email)), { code: "55000" });
        const three = await revoked();
        assert.deepEqual(await overlap(open(three.leaving), (s) => s.run(`delete from public.pilot_invites where email = '${three.email}'`)), { code: "55000" });
        for (const { leaving, email } of [one, two, three]) {
          assert.deepEqual(await inviteOf(email), { owner_user_id: null, revoked: true, shut_out_by: leaving.uid });
        }
      });
    });

    test("an account deletion opened first: a waiting new draft is not created", async () => {
      const who = await db.athleteWithDraft();
      await remove(who, "athlete_profile_drafts")(db);
      await remove(who, "athlete_profiles")(db);
      const create = (s) => s.callAs(who.uid, calls.create(fieldsFor(who.uid, who.slug)));
      assert.deepEqual(await overlap(openDeletion(who), create), { code: "42501" });
      assert.equal(await db.draftOf(who.uid), undefined);
      assert.equal(await db.liveOf(who.uid), undefined);
    });

    test("the account is removed while a commit runs, and the other way round", async () => {
      const early = await ready();
      assert.equal((await overlap(commit(early), removeAccount(early))).code, undefined);
      assert.equal(await db.liveOf(early.uid), undefined);
      assert.deepEqual(await states(early), ["live"], "cleanup can still find the photo");

      const late = await ready();
      assert.deepEqual(await overlap(removeAccount(late), commit(late)), { code: "42501" });
      assert.equal(await db.liveOf(late.uid), undefined);
      assert.deepEqual(await states(late), ["pending"]);
    });

    // Otherwise a commit and the removal of the account could each wait for the other.
    test("a commit does not lock the Auth user, and other athletes never wait", async () => {
      const [who, other] = [await ready(), await ready()];
      await first.run("begin");
      await commit(who)(first);
      await second.run("set lock_timeout = '2s'");
      await second.run(`select 1 from auth.users where id = '${who.uid}' for update nowait`);
      assert.equal((await commit(other)(second)).still_published, true);
      await first.run("commit");
    });

    test("visitors see the whole old page until the whole new one, and never wait", async () => {
      const who = await db.athleteWithDraft({ bio: "old", city: "Old Town" });
      await db.publishDraft(who.uid);
      const [old] = await db.publicPage(who.slug);
      await db.save(who.uid, { bio: "new", city: "New Town" });
      const record = await db.begin(who.uid);
      await db.upload(record);
      await first.run("begin");
      await commit(who, record)(first);
      await second.run("set lock_timeout = '2s'");
      assert.deepEqual(await second.publicPage(who.slug), [old]);
      await first.run("commit");
      const [now] = await second.publicPage(who.slug);
      assert.deepEqual([now.bio, now.city, now.hero_photo_path], ["new", "New Town", record.destination_path]);
    });

    test("an isolation level that would hide a revocation is refused", async () => {
      const who = await ready();
      const seen = await db.seen(who.uid);
      for (const level of ["repeatable read", "serializable"]) {
        for (const expression of [publishCalls.commit(who.record.publication_id, who.uid), publishCalls.begin(seen)]) {
          await first.run(`select set_config('request.jwt.claim.sub', '${who.uid}', false)`);
          await first.run(`begin isolation level ${level}`);
          assert.deepEqual(await settle(first.call(expression)), { code: "25000" });
          await first.run("rollback");
        }
      }
      await neverPublished(who);
    });

    // Without this, "no deadlock was seen" could mean the harness cannot see one.
    test("control: a real deadlock is reported as 40P01", async () => {
      await first.run("begin");
      await second.run("begin");
      const lock = (s, key) => s.call(`pg_advisory_xact_lock(7, ${key})::text`);
      await lock(first, 1);
      await lock(second, 2);
      const results = await Promise.all([
        settle(lock(first, 2)).then(async (r) => (await first.run("rollback"), r)),
        settle(lock(second, 1)).then(async (r) => (await second.run("rollback"), r)),
      ]);
      assert.equal(results.filter((r) => r.code === "40P01").length, 1);
    });
  });

  describe("many sessions", () => {
    let sessions;
    before(() => { sessions = Array.from({ length: 10 }, () => connect(server)); });
    after(() => Promise.all(sessions.map((s) => s.close())));

    /**
     * The real deletion sequence (lifecycle/orchestrator.mjs) with its steps done in this
     * database as the athlete. Stands in for the Data API and Storage; checks neither.
     */
    function deletionPorts(who) {
      const asOwner = (work) => db.as(who.uid, work);
      const mutations = [];
      const mutate = (name, work) => async () => {
        mutations.push(name);
        await asOwner(work);
        return { ok: true, status: 200 };
      };
      return {
        mutations,
        identity: { authValidated: true, uid: who.uid },
        validateSession: async () => ({ authValidated: true, uid: who.uid }),
        deletionFence: async () => ({ state: (await db.callAs(who.uid, "public.own_deletion_is_open()")) ? "open" : "closed" }),
        readOwnRow: async (uid) => {
          const [row] = await asOwner(() => db.rows("select id, owner_user_id, slug, is_published from public.athlete_profiles where owner_user_id = $1", [uid]));
          return row
            ? { readOk: true, rowPresent: true, rowId: row.id, observedOwnerUid: row.owner_user_id, slug: row.slug, isPublished: row.is_published }
            : { readOk: true, rowPresent: false };
        },
        unpublish: mutate("unpublish", () => db.call(calls.unpublish())),
        publicProfileBySlug: async (slug) => ({ reachable: true, status: 200, parsed: true, rows: await db.publicPage(slug) }),
        scan: async (uid) => ({
          complete: true, folders: [], problems: [], pages: 1,
          keys: (await asOwner(() => db.rows("select name from storage.objects where bucket_id = 'athlete-media' and name like $1", [`${uid}/%`]))).map((r) => r.name),
        }),
        deleteMedia: mutate("deleteMedia", () => db.run(`delete from storage.objects where bucket_id = 'athlete-media' and name like '${who.uid}/%'`)),
        deleteProfileRow: mutate("deleteProfileRow", () => db.run("delete from public.athlete_profiles")),
        persist: () => ({ ok: true, path: "(memory)" }),
        withLock: async (_, work) => ({ ok: true, result: await work() }),
        prompt: async (question) => (/Type exactly/.test(question) ? `delete ${who.uid.slice(-6)}` : "yes"),
        newOperationId: () => "op-test-000000001",
        newRunId: () => "run-testrun00001",
      };
    }

    // PUB-002. The tool must refuse a project with M1, open or not. The removal itself is then
    // done step by step here, to show that once the deletion is open nothing comes back.
    test("the deletion tool changes nothing on this project, and an open deletion keeps everything out", async () => {
      for (let round = 0; round < 8; round += 1) {
        const who = await db.athleteWithDraft();
        await db.publishDraft(who.uid);
        await db.save(who.uid, { bio: "next" });
        const record = await db.begin(who.uid);
        await db.upload(record);
        await db.run(`insert into storage.objects (bucket_id, name) values ('athlete-media', '${who.uid}/hero/abc.jpg')`);
        const seen = await db.seen(who.uid);
        const everything = async () => [await db.liveOf(who.uid), await db.draftOf(who.uid), await db.records(who.uid)];

        const ports = deletionPorts(who);
        const run = () => runDeletion({ mode: MODE.EXECUTE, environment: "local-test", legacyProject: "local-test", ports });
        const refuses = async (refusal) => {
          const before = await everything();
          const result = await run();
          assert.equal(result.refusal, refusal);
          assert.equal(result.handoff, undefined);
          assert.deepEqual(ports.mutations, []);
          assert.deepEqual(await everything(), before);
        };
        await refuses("DELETION_NOT_OPENED");
        await db.call(`private.open_account_deletion('${who.uid}')`);
        await refuses("M1_CLEANUP_NOT_IMPLEMENTED");
        // The athlete's other tabs, and a publisher, keep trying for as long as the removal runs.
        let done = false;
        const attempts = [
          (s) => s.callAs(who.uid, calls.create(fieldsFor(who.uid, who.slug))),
          (s) => s.callAs(who.uid, calls.save({ draft_id: seen.draft_id, revision: seen.draft_revision }, { bio: "back" })),
          (s) => s.callAs(who.uid, publishCalls.begin(seen)),
          (s) => s.commit(record, who.uid),
        ];
        const busy = attempts.map(async (attempt, n) => {
          const codes = [];
          do codes.push((await settle(attempt(sessions[n]))).code); while (!done);
          return codes;
        });
        const removed = [];
        try {
          assert.deepEqual(await db.publicPage(who.slug), [], "opening it already unpublished the page");
          await ports.deleteMedia();
          await ports.deleteProfileRow();
          removed.push(await db.liveOf(who.uid), (await ports.scan(who.uid)).keys.length);
          removed.push(await settle(db.run(`delete from auth.users where id = '${who.uid}'`)));
        } finally {
          done = true;
        }
        for (const codes of await Promise.all(busy)) assert.deepEqual([...new Set(codes)], ["42501"]);
        assert.deepEqual(removed, [undefined, 0, { value: undefined }]);
        const [live, draft] = await everything();
        assert.deepEqual([live, draft], [undefined, undefined]);
      }
    });

    /** A public page is exactly what its one live record says was committed. */
    async function consistent(uid) {
      const [live, records] = [await db.liveOf(uid), await db.records(uid)];
      const current = records.filter((r) => r.state === "live");
      assert.ok(current.length <= 1);
      assert.ok(records.filter((r) => r.state === "pending").length <= 1);
      if (!live?.is_published) return;
      assert.equal(current.length, 1);
      assert.equal(live.hero_photo_path, current[0].destination_path);
      assert.equal(live.hero_source_path, current[0].source_path);
      assert.equal(live.revision, current[0].live_revision_committed);
      assert.equal(live.id, current[0].live_id);
      assert.equal(live.bio, `text ${current[0].draft_revision}`);
    }

    test("begins at once cannot pass the hourly limit", async () => {
      const { uid } = await db.athleteWithDraft();
      const seen = await db.seen(uid);
      for (let n = 0; n < 17; n += 1) await db.begin(uid);
      const results = await Promise.all(sessions.map((s) => settle(s.callAs(uid, publishCalls.begin(seen)))));
      assert.equal(results.filter((r) => r.value).length, 3);
      assert.equal(results.filter((r) => r.code === "PT429").length, 7);
      assert.equal((await db.records(uid)).length, 20);
    });

    test("two athletes who want each other's username never deadlock", async () => {
      for (let round = 0; round < 25; round += 1) {
        const pair = [];
        for (let n = 0; n < 2; n += 1) pair.push(await db.athleteWithDraft());
        for (const [index, who] of pair.entries()) {
          who.record = await db.begin(who.uid);
          await db.upload(who.record);
          // Begin refuses a taken username, so the wish is put in behind its back.
          await db.run(`update public.athlete_profile_drafts set slug = '${pair[1 - index].slug}' where owner_user_id = '${who.uid}'`);
        }
        const results = await Promise.all(pair.map((who, n) => settle(sessions[n].commit(who.record, who.uid))));
        assert.deepEqual(results, [{ code: "23505" }, { code: "23505" }]);
      }
    });

    test("everything at once, repeatedly: no deadlock, and every page matches its record", async () => {
      const allowed = ["PT409", "PT503", "42501", "23505"];
      const seenCodes = new Map();
      let commits = 0;
      const rounds = 40;
      for (let round = 0; round < rounds; round += 1) {
        const pair = [await db.athleteWithDraft({ bio: "text 1" }), await db.athleteWithDraft({ bio: "text 1" })];
        for (const who of pair) {
          await db.publishDraft(who.uid);
          await db.save(who.uid, { bio: "text 2" });
          who.record = await db.begin(who.uid);
          await db.upload(who.record);
          who.seen = await db.seen(who.uid);
        }
        const [a, b] = pair;
        const work = [
          (s) => s.commit(a.record, a.uid),
          (s) => s.commit(b.record, b.uid),
          (s) => s.commit(a.record, a.uid),
          (s) => s.callAs(b.uid, publishCalls.begin(b.seen)),
          (s) => s.callAs(a.uid, calls.save({ draft_id: a.seen.draft_id, revision: 2 }, { bio: "text 3" })),
          (s) => s.callAs(b.uid, calls.unpublish()),
          (s) => (round % 3 === 0 ? s.call(publishCalls.switchTo(false)) : s.callAs(a.uid, calls.unpublish())),
          (s) => (round % 4 === 1 ? s.call(`private.revoke_pilot_invite('${a.email}')`) : s.publicPage(a.slug)),
          // The documented removal: open the deletion, then remove the account.
          async (s) => {
            if (round % 4 !== 2) return s.publicPage(b.slug);
            await s.call(`private.open_account_deletion('${b.uid}')`);
            return s.run(`delete from auth.users where id = '${b.uid}'`);
          },
          (s) => s.as(b.uid, () => s.run("delete from public.athlete_profile_drafts")),
        ];
        // Started in a different order each round.
        const results = await Promise.all(work.map((_, n) => {
          const index = (n + round) % work.length;
          return settle(work[index](sessions[index])).then((result) => ({ index, ...result }));
        }));
        for (const { index, code, value } of results) {
          if (code) assert.ok(allowed.includes(code), `round ${round}, step ${index}: ${code}`);
          if (code) seenCodes.set(code, (seenCodes.get(code) ?? 0) + 1);
          if (index < 3 && value && !value.replayed) commits += 1;
        }
        for (const who of pair) await consistent(who.uid);
        if (round % 4 === 1) assert.deepEqual(await db.publicPage(a.slug), []);
        if (round % 4 === 2) assert.deepEqual(await db.publicPage(b.slug), []);
        await db.call(publishCalls.switchTo(true));
      }
      // Both outcomes must have happened, or the rounds did not really race.
      assert.ok(commits > 0 && seenCodes.has("PT409"), JSON.stringify([commits, ...seenCodes]));
      console.log(`stress: ${rounds} rounds of 10 sessions, ${commits} commits, refusals ${JSON.stringify([...seenCodes])}`);
    });

    test("PostgreSQL itself counted only the control's deadlock", async () => {
      await db.run("select pg_stat_force_next_flush()");
      const count = await db.call("(select deadlocks from pg_stat_database where datname = current_database())");
      assert.equal(Number(count), 1);
    });

    test("an open deletion, then removal, against begin and commit: never a deadlock", async () => {
      for (let round = 0; round < 25; round += 1) {
        const who = await db.athleteWithDraft();
        const record = await db.begin(who.uid);
        await db.upload(record);
        const seen = await db.seen(who.uid);
        const work = [
          async (s) => {
            await s.call(`private.open_account_deletion('${who.uid}')`);
            await s.run(`delete from auth.users where id = '${who.uid}'`);
          },
          (s) => s.commit(record, who.uid),
          (s) => s.callAs(who.uid, publishCalls.begin(seen)),
          (s) => s.commit(record, who.uid),
        ];
        const results = await Promise.all(work.map((run, n) => settle(run(sessions[(n + round) % 10]))));
        for (const { code } of results) assert.ok(!code || ["42501", "PT409"].includes(code), code);
        assert.equal(results[0].code, undefined);
        assert.equal(await db.liveOf(who.uid), undefined);
      }
    });

    // KNOWN LIMIT, the same one create_profile_draft has (db/m1/README.md): removing the Auth
    // user WITHOUT opening a deletion first can deadlock. PostgreSQL cancels one side; this
    // shows that whichever it is, nothing partial is left and the removal can be run again.
    test("removal without an open deletion may be cancelled, but leaves nothing partial", async () => {
      let cancelled = 0;
      for (const session of sessions) await session.run("set deadlock_timeout = '50ms'");
      for (let round = 0; round < 40; round += 1) {
        const who = await db.athleteWithDraft({ bio: "text 1" });
        const record = await db.begin(who.uid);
        await db.upload(record);
        const remove = (s) => s.run(`delete from auth.users where id = '${who.uid}'`);
        const [s, other] = round % 2 ? [sessions[0], sessions[1]] : [sessions[1], sessions[0]];
        const results = await Promise.all([settle(remove(s)), settle(other.commit(record, who.uid))]);
        for (const { code } of results) {
          assert.ok(!code || ["42501", "PT409", "40P01"].includes(code), code);
          if (code === "40P01") cancelled += 1;
        }
        await consistent(who.uid);
        if (results[0].code) await remove(db);
        assert.equal(await db.liveOf(who.uid), undefined);
      }
      console.log(`unfenced removal: ${cancelled} of 40 rounds had one side cancelled by PostgreSQL`);
    });
  });
});
