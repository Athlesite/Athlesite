/**
 * Behavior of db/m1/08_publication_status.sql with one connection. Run by m1-publication-status-sql.test.mjs (PGlite) and
 * m1-publication-status-postgres.test.mjs (a real server, which also has the races).
 *
 * The publisher here is `test_publisher`: a role made by these tests, in a throwaway database, that may run two functions
 * and nothing else. It shows that the real one will need no more. It is no credential, and no file of db/ makes one.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { actor, calls } from "./m1-drafts-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";

const COMMIT = "public.commit_publication(uuid,uuid)";
export const STATUS = "public.publication_status(uuid,uuid,integer,uuid,integer,text)";
export const PUBLISHER = "test_publisher";
/** After publishing is on: from here the audit of 04 names this role, and would refuse to switch it on. */
export const MAKE_PUBLISHER = `create role ${PUBLISHER} nologin noinherit; grant execute on function ${COMMIT}, ${STATUS} to ${PUBLISHER}`;

const value = (v) => (v === null ? "null" : typeof v === "number" ? String(v) : `'${v}'`);
export const statusCall = (uid, five) =>
  `public.publication_status(${[uid, five.draft_id, five.draft_revision, five.live_id, five.live_revision, five.hash].map(value).join(", ")})`;

/** `publisher` of the publishing suite, plus the role that asks and finishes. */
export function recoverer(db) {
  const asPublisher = (expression) => db.callAs({ role: PUBLISHER }, expression);
  const status = (uid, five) => asPublisher(statusCall(uid, five));
  const finish = (uid, id) => asPublisher(publishCalls.commit(id, uid));
  /** An attempt, and the five reviewed values it was begun with. */
  const begun = async (changes) => {
    const who = await db.athleteWithDraft(changes);
    const five = await db.seen(who.uid);
    const record = await db.begin(who.uid, five);
    await db.upload(record);
    return { ...who, five, record };
  };
  return { ...db, asPublisher, status, finish, begun };
}

export function publicationStatusSuite(open) {
  let db;
  let close;
  before(async () => {
    const session = await open();
    close = session.close;
    db = recoverer(publisher(actor({ query: session.query, run: session.run })));
    await db.call(publishCalls.switchTo(true));
    await db.run(MAKE_PUBLISHER);
  });
  after(() => close?.());

  const states = async (uid) => (await db.records(uid)).map((r) => r.state);
  const expire = (record) => db.run(`update public.published_media set expires_at = clock_timestamp() - interval '1 second' where id = '${record.publication_id}'`);

  test("the answer to begin was lost: the same attempt is given back whole, finished, and no other is begun", async () => {
    const who = await db.begun();
    assert.deepEqual(await db.status(who.uid, who.five), { status: "pending", ...who.record });
    assert.equal((await db.finish(who.uid, who.record.publication_id)).still_published, true);
    assert.deepEqual(await states(who.uid), ["live"]);
  });

  test("the answer to a commit was lost: it says committed, also after the page changed, and committing again changes nothing", async () => {
    const who = await db.begun();
    await db.finish(who.uid, who.record.publication_id);
    const committed = (still_published) => ({ status: "committed", publication_id: who.record.publication_id, still_published });
    assert.deepEqual(await db.status(who.uid, who.five), committed(true));
    const page = await db.liveOf(who.uid);
    assert.equal((await db.finish(who.uid, who.record.publication_id)).replayed, true);
    assert.deepEqual(await db.liveOf(who.uid), page);

    await db.callAs(who.uid, calls.unpublish());
    assert.deepEqual(await db.status(who.uid, who.five), committed(false));
    // Published again: the earlier one was committed, and is not what the page shows.
    const next = await db.seen(who.uid);
    await db.publishDraft(who.uid);
    assert.deepEqual(await db.status(who.uid, who.five), committed(false));
    assert.equal((await db.status(who.uid, next)).still_published, true);
    // The photo was cleaned up later. That it was published stays true.
    await db.run(`update public.published_media set state = 'purged' where id = '${who.record.publication_id}'`);
    assert.deepEqual(await db.status(who.uid, who.five), committed(false));
    await db.run(`delete from auth.users where id = '${who.uid}'`);
    assert.deepEqual(await db.status(who.uid, who.five), committed(false), "the account is gone");
  });

  test("a page without a photo is found as well", async () => {
    const who = await db.athleteWithDraft({ hero_photo_path: null });
    const five = await db.seen(who.uid);
    assert.equal(five.hash, null);
    const record = await db.begin(who.uid, five);
    assert.deepEqual(await db.status(who.uid, five), { status: "pending", ...record });
    await db.finish(who.uid, record.publication_id);
    assert.equal((await db.status(who.uid, five)).status, "committed");
  });

  const snapshot = async (who) => [await db.records(who.uid), await db.liveOf(who.uid), await db.draftOf(who.uid)];
  const again = (who) => db.callAs(who.uid, publishCalls.begin(who.five));

  describe("refused is final: the reviewed draft or page is no more, so no begin or commit of it can succeed", () => {
    const deleteRow = (table) => (who) => db.as(who.uid, () => db.run(`delete from public.${table}`));
    const cases = [
      ["the draft was saved", "draft", (who) => db.save(who.uid, { bio: "newer" })],
      ["the draft was saved and begun again", "draft", async (who) => { await db.save(who.uid, { bio: "newer" }); await db.begin(who.uid); }],
      ["the draft was deleted", "draft", deleteRow("athlete_profile_drafts")],
      ["the page was taken down, though it never was up", "live", (who) => db.callAs(who.uid, calls.unpublish())],
      ["the page was deleted", "live", deleteRow("athlete_profiles")],
      ["the draft was saved after the attempt expired", "draft", async (who) => { await expire(who.record); await db.save(who.uid, { bio: "newer" }); }],
    ];
    for (const [name, reason, make] of cases) {
      test(name, async () => {
        const who = await db.begun();
        await make(who);
        const before = await snapshot(who);
        assert.deepEqual(await db.status(who.uid, who.five), { status: "refused", reason });
        await assert.rejects(db.finish(who.uid, who.record.publication_id), { code: "PT409" });
        await assert.rejects(again(who), { code: "PT409", detail: reason }, "a begin that arrives late");
        assert.deepEqual(await db.status(who.uid, who.five), { status: "refused", reason });
        assert.deepEqual(await snapshot(who), before, "asking wrote nothing");
      });
    }
    test("a request of which there is no trace is settled the same way", async () => {
      const who = await db.athleteWithDraft();
      const five = await db.seen(who.uid);
      assert.deepEqual(await db.status(who.uid, five), { status: "unknown" });
      await db.save(who.uid, { bio: "newer" });
      assert.deepEqual(await db.status(who.uid, five), { status: "refused", reason: "draft" });
      await assert.rejects(db.begin(who.uid, five), { code: "PT409", detail: "draft" });
    });
  });

  // RECOVERY-01 of the review of 2026-12-24: "refused" was said here, and then a second begin of the same review arrived.
  describe("an attempt that ended is not the end of the review: unknown, because a begin still on its way may publish it", () => {
    const cases = {
      expired: (who) => expire(who.record),
      "switched-off": async () => {
        // The audit refuses to switch on while anybody may commit, so the grant steps aside.
        await db.run(`revoke execute on function ${COMMIT}, ${STATUS} from ${PUBLISHER}`);
        await db.call(publishCalls.switchTo(false));
        await db.call(publishCalls.switchTo(true));
        await db.run(`grant execute on function ${COMMIT}, ${STATUS} to ${PUBLISHER}`);
      },
      abandoned: (who) => db.run(`update public.published_media set state = 'purged' where id = '${who.record.publication_id}'`),
    };
    for (const [ended, make] of Object.entries(cases)) {
      test(ended, async () => {
        const who = await db.begun();
        await make(who);
        assert.deepEqual(await db.status(who.uid, who.five), { status: "unknown", ended });
        await assert.rejects(db.finish(who.uid, who.record.publication_id), { code: "PT409", detail: ended });
        // Now the late one arrives.
        const late = await again(who);
        assert.deepEqual(await db.status(who.uid, who.five), { status: "pending", ...late });
        await db.upload(late);
        await db.finish(who.uid, late.publication_id);
        assert.deepEqual(await db.status(who.uid, who.five), { status: "committed", publication_id: late.publication_id, still_published: true });
        assert.equal((await db.liveOf(who.uid)).revision, who.five.live_revision + 1, "once");
      });
    }
  });

  // RECOVERY-01 of the review of 2026-12-25: "refused" was said for a revision still to come, and then it came and was published.
  describe("a revision that does not exist yet is unknown, not refused: once it exists, the same five values may be published", () => {
    const AHEAD = [
      ["draft", "draft_revision", (who) => db.save(who.uid, { bio: "newer" })],
      ["live", "live_revision", (who) => db.callAs(who.uid, calls.unpublish())],
    ];
    for (const [reason, field, next] of AHEAD) {
      test(reason, async () => {
        const who = await db.athleteWithDraft();
        const seen = await db.seen(who.uid);
        const five = { ...seen, [field]: seen[field] + 1 };
        const before = await snapshot(who);
        assert.deepEqual(await db.status(who.uid, five), { status: "unknown" });
        await assert.rejects(db.begin(who.uid, five), { code: "PT409", detail: reason }, "not yet");
        assert.deepEqual(await snapshot(who), before);
        await next(who);
        assert.deepEqual(await db.status(who.uid, five), { status: "unknown" });
        const record = await db.begin(who.uid, five);
        assert.deepEqual(await db.status(who.uid, five), { status: "pending", ...record });
        await db.upload(record);
        await db.finish(who.uid, record.publication_id);
        assert.deepEqual(await db.status(who.uid, five), { status: "committed", publication_id: record.publication_id, still_published: true });
        assert.deepEqual(await states(who.uid), ["live"], "once");
      });

      test(`${reason}: refused only when it has been passed, and then for good`, async () => {
        const who = await db.athleteWithDraft();
        const seen = await db.seen(who.uid);
        const five = { ...seen, [field]: seen[field] + 2 };
        const heard = [];
        for (let n = 0; n < 5; n += 1) {
          heard.push((await db.status(who.uid, five)).status);
          await next(who);
        }
        assert.deepEqual(heard, ["unknown", "unknown", "unknown", "refused", "refused"]);
        await assert.rejects(db.begin(who.uid, five), { code: "PT409", detail: reason });
      });
    }

    test("one part still to come does not hide that the other is over", async () => {
      const who = await db.athleteWithDraft();
      const seen = await db.seen(who.uid);
      const five = { ...seen, draft_revision: seen.draft_revision + 1 };
      await db.callAs(who.uid, calls.unpublish());
      assert.deepEqual(await db.status(who.uid, five), { status: "refused", reason: "live" });
      await db.save(who.uid, { bio: "newer" });
      await assert.rejects(db.begin(who.uid, five), { code: "PT409", detail: "live" });
    });
  });

  test("begun twice with the same review: it is about the one that counts", async () => {
    const who = await db.begun();
    const second = await db.begin(who.uid, who.five);
    assert.deepEqual(await db.status(who.uid, who.five), { status: "pending", ...second });
    await db.upload(second);
    await db.finish(who.uid, second.publication_id);
    // A third try of the same review cannot begin: the page moved on. So one review is published once at most.
    await assert.rejects(db.begin(who.uid, who.five), { code: "PT409", detail: "live" });
    assert.equal((await db.status(who.uid, who.five)).publication_id, second.publication_id);
    assert.deepEqual(await states(who.uid), ["abandoned", "live"]);
  });

  test("pending says nothing about a refusal that may still be put right", async () => {
    const who = await db.athleteWithDraft();
    const five = await db.seen(who.uid);
    const record = await db.begin(who.uid, five);
    await assert.rejects(db.finish(who.uid, record.publication_id), { code: "PT409", detail: "photo-missing" });
    assert.equal((await db.status(who.uid, five)).status, "pending");
    await db.upload(record);
    await db.finish(who.uid, record.publication_id);
    assert.equal((await db.status(who.uid, five)).status, "committed");
  });

  test("nothing is said about somebody else's attempt, and other values are not taken for it", async () => {
    const [who, other] = [await db.begun(), await db.athleteWithDraft()];
    const gone = (reason) => ({ status: "refused", reason });
    assert.deepEqual(await db.status(other.uid, who.five), gone("draft"), "the same as for values nobody ever had");
    assert.deepEqual(await db.status(other.uid, { ...who.five, draft_id: randomUUID() }), gone("draft"));
    assert.deepEqual(await db.status(randomUUID(), who.five), gone("draft"), "no such account");
    for (const changes of [{ draft_id: randomUUID() }, { draft_revision: 0 }, { draft_id: null }, { draft_revision: null }]) assert.deepEqual(await db.status(who.uid, { ...who.five, ...changes }), gone("draft"), JSON.stringify(changes));
    for (const changes of [{ live_id: randomUUID() }, { live_revision: 0 }, { live_id: null }, { live_revision: null }]) assert.deepEqual(await db.status(who.uid, { ...who.five, ...changes }), gone("live"), JSON.stringify(changes));
    for (const hash of ["b2".repeat(32), null]) assert.deepEqual(await db.status(who.uid, { ...who.five, hash }), { status: "unknown" });
    await assert.rejects(db.status(null, who.five), { code: "22004" });
  });

  test("an athlete, a visitor and service_role cannot ask, not even about their own attempt", async () => {
    const who = await db.begun();
    for (const role of ["anon", "authenticated", "service_role"]) {
      await assert.rejects(db.callAs({ role, uid: who.uid }, statusCall(who.uid, who.five)), { code: "42501" }, role);
    }
  });

  test("the publisher needs these two functions and nothing else: no table, no other function, no membership", async () => {
    const [{ tables, functions, member }] = await db.rows(`select
      (select count(*)::int from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relkind in ('r', 'p', 'v')
        and (has_table_privilege('${PUBLISHER}', c.oid, 'select, insert, update, delete, truncate, references, trigger')
          or has_any_column_privilege('${PUBLISHER}', c.oid, 'select, insert, update, references'))) as tables,
      (select array_agg(p.oid::regprocedure::text order by 1) from pg_proc p cross join lateral aclexplode(p.proacl) g where g.grantee = '${PUBLISHER}'::regrole) as functions,
      (select count(*)::int from pg_auth_members m where m.member = '${PUBLISHER}'::regrole) as member`);
    assert.deepEqual({ tables, functions, member }, { tables: 0, functions: [COMMIT, STATUS].map((name) => name.replace("public.", "")), member: 0 });
    const who = await db.begun();
    for (const table of ["published_media", "publishing_switch", "athlete_profile_drafts", "athlete_profiles"]) {
      await assert.rejects(db.as({ role: PUBLISHER }, () => db.rows(`select * from public.${table}`)), { code: "42501" }, table);
    }
    await assert.rejects(db.callAs({ role: PUBLISHER, uid: who.uid }, publishCalls.begin(who.five)), { code: "42501" }, "it begins only as the athlete");
  });

  test("the audit of 04 names whoever may ask, and publishing is not switched on then", async () => {
    assert.deepEqual(await db.call("private.unexpected_callers()"), [COMMIT, STATUS].map((name) => `${PUBLISHER}:EXECUTE:${name}`));
    await assert.rejects(db.call(publishCalls.switchTo(true)), (error) => error.code === "55000" && error.detail.includes(`${PUBLISHER}:EXECUTE:${STATUS}`));
    await db.run(`create function public.publication_status() returns int language sql as 'select 1'`);
    assert.ok((await db.call("private.unexpected_callers()")).includes("PUBLIC:EXECUTE:public.publication_status()"), "a second one by that name");
    await db.run("drop function public.publication_status()");
  });

  test("it reads only after it has the lock: volatile, and refused at any other isolation level", async () => {
    const [{ provolatile, prosecdef }] = await db.rows(`select provolatile::text, prosecdef from pg_proc where oid = '${STATUS}'::regprocedure`);
    assert.deepEqual([provolatile, prosecdef], ["v", true]);
    const who = await db.begun();
    for (const level of ["repeatable read", "serializable"]) {
      await db.run(`begin isolation level ${level}`);
      try { await assert.rejects(db.call(statusCall(who.uid, who.five)), { code: "25000" }); } finally { await db.run("rollback"); }
    }
  });
}
