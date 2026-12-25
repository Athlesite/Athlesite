/**
 * db/m1/08_publication_status.sql on a real PostgreSQL 17 server: the same behavior, then the races between a publisher that
 * asks and a commit, a begin or another publisher. Each race proves from pg_blocking_pids that one really waits for the other.
 *
 * Runs as m1-publishing-postgres.test.mjs does. Local or CI only: nothing here is evidence for a hosted gate.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { actor, calls } from "./m1-drafts-suite.mjs";
import { MAKE_PUBLISHER, publicationStatusSuite, recoverer } from "./m1-publication-status-suite.mjs";
import { publishCalls, publisher } from "./m1-publishing-suite.mjs";
import { M1_COMPLETE } from "./m3-files.mjs";
import { RUN_POSTGRES_TESTS, startPostgres } from "./postgres-container.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";
const start = async () => {
  const server = await startPostgres();
  try {
    for (const sql of M1_COMPLETE) server.load(sql);
    return server;
  } catch (error) {
    server.stop();
    throw error;
  }
};
const plain = (session) => ({ query: (select, parameters) => session.query(select, parameters), run: (sql) => session.run(sql) });

describe("what became of an attempt, on PostgreSQL 17", { skip }, () => publicationStatusSuite(async () => {
  const server = await start();
  const session = server.connect();
  return { ...plain(session), close: async () => { await session.close(); server.stop(); } };
}));

describe("asking while something is under way", { skip }, () => {
  let server, db, first, second;
  const connect = () => { const session = server.connect(); return { ...recoverer(publisher(actor(plain(session)))), close: () => session.close() }; };
  before(async () => {
    server = await start();
    [db, first, second] = [connect(), connect(), connect()];
    await db.call(publishCalls.switchTo(true));
    await db.run(MAKE_PUBLISHER);
  });
  after(async () => { for (const s of [db, first, second]) await s?.close(); server?.stop(); });

  /** `first` works and holds its transaction open; `second` must be seen waiting for it; then `first` ends. */
  async function overlap(firstWork, secondWork, { end = "commit", meanwhile } = {}) {
    const [firstPid, secondPid] = [await first.call("pg_backend_pid()"), await second.call("pg_backend_pid()")];
    await first.run("begin");
    await firstWork(first);
    let finished = false;
    const waiting = secondWork(second).then((value) => ({ value }), (error) => ({ error })).finally(() => (finished = true));
    const deadline = Date.now() + 10_000;
    while (!(await db.call(`pg_blocking_pids(${secondPid})`)).includes(firstPid)) {
      assert.ok(!finished, "the second session did not wait");
      assert.ok(Date.now() < deadline, "the second session never waited");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await meanwhile?.();
    await first.run(end);
    const { value, error } = await waiting;
    if (error) throw error;
    return value;
  }
  const commit = (who) => (s) => s.finish(who.uid, who.record.publication_id);
  const ask = (who) => (s) => s.status(who.uid, who.five);

  test("a commit is in progress: the answer waits for it, and says committed", async () => {
    const who = await db.begun();
    assert.deepEqual(await overlap(commit(who), ask(who)), { status: "committed", publication_id: who.record.publication_id, still_published: true });
  });

  test("a commit in progress is undone: pending, and the same attempt is then published once", async () => {
    const who = await db.begun();
    assert.deepEqual(await overlap(commit(who), ask(who), { end: "rollback" }), { status: "pending", ...who.record });
    await db.finish(who.uid, who.record.publication_id);
    assert.equal((await db.liveOf(who.uid)).revision, who.five.live_revision + 1);
  });

  // 04 says it: the page may become visible a moment after the attempt expired. Asked in that moment, "expired" would be final and wrong.
  test("a commit that passed its last check, while the attempt then expires, is never reported as expired", async () => {
    const who = await db.begun();
    await db.run(`update public.published_media set expires_at = clock_timestamp() + interval '1500 milliseconds' where id = '${who.record.publication_id}'`);
    const work = async (s) => { await commit(who)(s); await s.run("set constraints all immediate"); };
    const answer = await overlap(work, ask(who), {
      meanwhile: async () => {
        while (!(await db.call(`(select expires_at < clock_timestamp() from public.published_media where id = '${who.record.publication_id}')`))) await new Promise((resolve) => setTimeout(resolve, 50));
      },
    });
    assert.equal(answer.status, "committed");
  });

  test("a begin is in progress: the answer waits, and finds it", async () => {
    const who = await db.athleteWithDraft();
    const five = await db.seen(who.uid);
    const begin = (s) => s.callAs(who.uid, publishCalls.begin(five));
    assert.equal((await overlap(begin, (s) => s.status(who.uid, five))).status, "pending");
    const other = await db.athleteWithDraft();
    const review = await db.seen(other.uid);
    assert.deepEqual(await overlap((s) => s.callAs(other.uid, publishCalls.begin(review)), (s) => s.status(other.uid, review), { end: "rollback" }), { status: "unknown" });
  });

  test("the save that makes a revision real is in progress: the answer waits, does not refuse, and that revision is then published", async () => {
    for (const end of ["commit", "rollback"]) {
      const who = await db.athleteWithDraft();
      const seen = await db.seen(who.uid);
      const five = { ...seen, draft_revision: seen.draft_revision + 1 };
      const save = (s) => s.callAs(who.uid, calls.save(who.draft, { bio: "newer" }));
      assert.deepEqual(await overlap(save, (s) => s.status(who.uid, five), { end }), { status: "unknown" }, end);
      if (end === "rollback") await db.save(who.uid, { bio: "newer" });
      const record = await db.begin(who.uid, five);
      await db.upload(record);
      await db.finish(who.uid, record.publication_id);
      assert.equal((await db.status(who.uid, five)).status, "committed");
    }
  });

  test("somebody asking holds up nobody for longer than the answer, and a commit after it still works", async () => {
    const who = await db.begun();
    assert.equal((await overlap(ask(who), commit(who))).still_published, true);
  });

  test("two publishers recover one attempt at once, many times: one publication, and both are told so", async () => {
    for (let n = 0; n < 25; n += 1) {
      const who = await db.begun({ bio: `n ${n}` });
      const recover = async (s) => {
        const found = await s.status(who.uid, who.five);
        if (found.status === "pending") await s.finish(who.uid, found.publication_id);
        return s.status(who.uid, who.five);
      };
      const answers = await Promise.all([recover(first), recover(second)]);
      for (const answer of answers) assert.deepEqual(answer, { status: "committed", publication_id: who.record.publication_id, still_published: true });
      assert.equal((await db.liveOf(who.uid)).revision, who.five.live_revision + 1);
      assert.deepEqual((await db.records(who.uid)).map((r) => r.state), ["live"]);
    }
  });

  test("while the athlete saves or unpublishes at the same moment: a final answer never changes, and agrees with the page", async () => {
    const counts = {};
    for (let n = 0; n < 40; n += 1) {
      const who = await db.begun();
      const athlete = n % 2 ? (s) => s.callAs(who.uid, calls.unpublish()) : (s) => s.callAs(who.uid, calls.save(who.draft, { bio: "newer" }));
      const publish = async (s) => {
        const heard = [(await s.status(who.uid, who.five)).status];
        await s.finish(who.uid, who.record.publication_id).catch((error) => assert.equal(error.code, "PT409", error.message));
        heard.push((await s.status(who.uid, who.five)).status);
        return heard;
      };
      const [, heard] = await Promise.all([n % 4 < 2 ? athlete(first) : new Promise((resolve) => setTimeout(resolve, n % 5)).then(() => athlete(first)), publish(second)]);
      const last = (await db.status(who.uid, who.five)).status;
      for (const status of heard) if (["committed", "refused"].includes(status)) assert.equal(last, status, "a final answer changed");
      assert.equal((await db.liveOf(who.uid)).published_at !== null, last === "committed", "it agrees with what was published");
      counts[last] = (counts[last] ?? 0) + 1;
    }
    assert.equal((counts.committed ?? 0) + (counts.refused ?? 0), 40, JSON.stringify(counts));
  });
});
