/**
 * Behavior of db/m1/09_photo_cleanup.sql and of the cleanup program, each thing asked of both. Run by cleanup-sql.test.mjs (PGlite) and
 * cleanup-postgres.test.mjs (a real server, which adds the races and the rights of the role).
 *
 * Every retention here is made up for the test. None is a proposal.
 */
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PUBLISHED_BUCKET } from "./local-platform.mjs";
import { openWorld, until } from "./world.mjs";

const DELETE = { PUBLISHER_CLEANUP: "delete" };

export function cleanupSuite(options) {
  let w, url;
  before(async () => { w = await openWorld(options); ({ url } = await w.startPublisher()); });
  after(() => w?.close());
  beforeEach(() => w.setCleanup(false));
  afterEach(() => w.clearHooks());

  const published = async (changes) => { const who = await w.athlete(changes); await w.publish(url, who, await w.review(who)); return who; };
  /** A copy that was made and never committed: its publisher died, and its time ran out. */
  const abandoned = async () => {
    const who = await w.athlete();
    let copied = false;
    w.hooks.answer = (name) => { if (name === "store") copied = true; };
    w.hooks.request = (name) => { if (copied && ["commit_publication", "publication_status"].includes(name)) throw new Error("dead"); };
    await w.publish(url, who, await w.review(who));
    w.clearHooks();
    assert.deepEqual([w.copies(who).length, await w.states(who)], [1, ["pending"]]);
    return who;
  };
  const askStorageToDelete = async (path) => (await fetch(`${w.backend.url}/storage/v1/object/${PUBLISHED_BUCKET}/${path}`, { method: "DELETE", headers: { authorization: `Bearer ${w.backend.publisherEnv.PUBLISHER_ROLE_KEY}` } })).status;
  const log = async (id) => (await w.db.query("select action from private.media_cleanup_log where publication_id = $1 order by id", [id])).rows.map((r) => r.action);
  const kept = async (who) => (await w.db.query("select private.media_kept_because(m) as why from public.published_media m where owner_user_id = $1 order by created_at", [who.uid])).rows.map((r) => r.why);

  describe("closed until founders decide", () => {
    test("as installed it is off and knows no time; the program deletes nothing, also when it was told to, and Storage refuses", async () => {
      const who = await abandoned();
      await w.expire(who);
      assert.deepEqual(await w.one("select enabled, keep_replaced, keep_unpublished, keep_withdrawn, late_upload_bound from private.media_cleanup"), { enabled: false, keep_replaced: null, keep_unpublished: null, keep_withdrawn: null, late_upload_bound: null });
      const run = await w.cleanup(DELETE);
      assert.equal(run.code, 0, run.output);
      assert.equal(run.report.deleted, 0);
      assert.ok(run.report.kept["cleanup-off"] >= 1);
      assert.deepEqual([w.copies(who).length, await w.states(who), await kept(who)], [1, ["abandoned"], ["cleanup-off"]]);
      assert.equal(await askStorageToDelete(w.copies(who)[0]), 404);
      assert.equal(w.copies(who).length, 1);
    });

    test("it cannot be switched on without a time, and a negative one is refused", async () => {
      const time = "1 day";
      for (const setting of [[true], [true, null, "1 hour"], [true, { replaced: time, unpublished: time }], [true, { replaced: time, withdrawn: time }], [true, { unpublished: time, withdrawn: time }]]) await assert.rejects(w.setCleanup(...setting), { code: "22004" });
      await assert.rejects(w.setCleanup(true, "-1 second"), { code: "23514" });
      await assert.rejects(w.setCleanup(true, { replaced: time, unpublished: time, withdrawn: "-1 second" }), { code: "23514" });
      await assert.rejects(w.db.query("update private.media_cleanup set enabled = true"), { code: "23514" });
    });

    test("the program's own default only reports, also when the database would allow it", async () => {
      const who = await abandoned();
      await w.expire(who);
      await w.setCleanup(true, "0 seconds");
      const { report, code } = await w.cleanup();
      assert.equal(code, 0);
      assert.deepEqual([report.mode, report.deleted], ["report", 0]);
      assert.ok(report.wouldDelete >= 1);
      assert.equal(w.copies(who).length, 1);
    });

    // F9 of the review. It gave attempts up, retired records and closed them for good.
    test("a report changes nothing at all: no record, no line in the log, no photo, whatever the setting is", async () => {
      const [open, down, emptied, up] = [await abandoned(), await published(), await abandoned(), await published()];
      await w.expire(open);
      await w.rpc(down, "unpublish_own_profile");
      await w.expire(emptied);
      const [gone] = w.copies(emptied);
      await w.db.query("delete from storage.objects where name = $1", [gone]);
      w.backend.publishedObjects.delete(gone);
      const everything = async () => [
        (await w.db.query("select to_jsonb(m) as r from public.published_media m order by m.id")).rows, (await w.db.query("select to_jsonb(l) as r from private.media_cleanup_log l order by l.id")).rows,
        [...w.backend.publishedObjects.keys()].sort(),
      ];
      const seen = [];
      w.hooks.request = (name) => { seen.push(name); };
      for (const setting of [[false], [false, null, "0 seconds"], [true, "30 days", "0 seconds"], [true, "0 seconds", "0 seconds"]]) {
        await w.setCleanup(...setting);
        const was = await everything();
        const { code, report } = await w.cleanup();
        assert.deepEqual([code, report.deleted, report.purged, report.unsettled, report.complete], [0, 0, 0, 0, true], JSON.stringify(setting));
        if (setting[1] === "0 seconds") assert.ok(report.wouldDelete >= 2); else assert.ok(report.kept[setting[0] ? "retention" : "cleanup-off"] >= 2);
        assert.deepEqual(await everything(), was, JSON.stringify(setting));
      }
      assert.ok(!seen.some((name) => ["sweep_list", "sweep_mark", "delete"].includes(name)), "and it did not even ask");
      // It told the truth about what a real run does next, and the page that is up is in neither.
      const would = (await w.one("select public.sweep_report($1::uuid) as r", [open.uid])).r;
      assert.deepEqual(would.map((r) => [r.state, r.present, r.kept]), [["abandoned", true, null]]);
      assert.deepEqual((await w.one("select public.sweep_report($1::uuid) as r", [up.uid])).r, []);
      // The founders' switch holds in the database too, also for whoever asks it directly.
      await w.setCleanup(false, null, "0 seconds");
      const [{ id }] = await w.records(emptied);
      await w.db.query("select public.sweep_list($1::uuid)", [emptied.uid]);
      assert.equal((await w.one("select public.sweep_mark($1::uuid) as r", [id])).r, "off");
      const { code } = await w.cleanup(DELETE);
      assert.deepEqual([code, await w.states(emptied)], [0, ["abandoned"]], "not closed while it is off");
    });
  });

  test("before its time a photo stays; after it, it goes, once, and the record says what happened", async () => {
    const who = await abandoned();
    const [path] = w.copies(who);
    await w.expire(who);
    await w.setCleanup(true, "1 hour");
    const { report } = await w.cleanup(DELETE);
    assert.ok(report.kept.retention >= 1);
    assert.equal(await askStorageToDelete(path), 404);
    assert.equal(w.copies(who).length, 1);

    await w.setCleanup(true, "0 seconds");
    assert.ok((await w.cleanup(DELETE)).report.deleted >= 1);
    const [{ id }] = await w.records(who);
    assert.deepEqual([w.copies(who), await w.states(who), await log(id)], [[], ["abandoned"], ["abandoned", "absent"]]);
    // Again and again: nothing more to do, and nothing more written down.
    for (let n = 0; n < 2; n += 1) assert.equal((await w.cleanup(DELETE)).report.deleted, 0);
    assert.deepEqual(await log(id), ["abandoned", "absent"]);
    // Nothing is `purged` while nobody knows when a late copy can no longer arrive.
    await w.setCleanup(true, "0 seconds", "1 hour");
    await w.cleanup(DELETE);
    assert.deepEqual(await w.states(who), ["abandoned"]);
    await w.setCleanup(true, "0 seconds", "0 seconds");
    await w.cleanup(DELETE);
    assert.deepEqual([await w.states(who), await log(id)], [["purged"], ["abandoned", "absent", "purged"]]);
    await assert.rejects(w.db.query("update private.media_cleanup_log set action = 'retired'"), { code: "55000" });
    await assert.rejects(w.db.query("delete from private.media_cleanup_log"), { code: "55000" });
  });

  describe("what is needed stays, with cleanup on and no waiting time at all", () => {
    beforeEach(() => w.setCleanup(true, "0 seconds", "0 seconds"));

    test("the photo of a page that is up, and the one before it goes", async () => {
      const who = await published({ bio: "One" });
      const [first] = w.copies(who);
      await w.save(who, { bio: "Two" });
      await w.publish(url, who, await w.review(who));
      const { hero_photo_path: second } = await w.liveOf(who);
      assert.equal(await askStorageToDelete(second), 404);
      await w.cleanup(DELETE);
      assert.deepEqual(w.copies(who), [second]);
      assert.notEqual(first, second);
      await w.sound(who, ["Two"]);
    });

    test("an open attempt, copied and not committed yet: kept, and then published", async () => {
      const who = await abandoned(); // and not expired
      assert.equal(await askStorageToDelete(w.copies(who)[0]), 404);
      await w.cleanup(DELETE);
      assert.deepEqual([await w.states(who), w.copies(who).length, await kept(who)], [["pending"], 1, ["in-use"]]);
      assert.deepEqual((await w.check(url, who, await w.review(who))).json, { outcome: "published", still_published: true });
    });

    test("the private photo of the draft, always: cleanup has no way to it", async () => {
      const who = await published();
      const { hero_photo_path: source } = await w.draftOf(who);
      await w.rpc(who, "unpublish_own_profile");
      await w.cleanup(DELETE);
      assert.deepEqual(w.copies(who), [], "the copy went");
      assert.deepEqual(w.backend.objects.get(source).bytes, who.bytes, "the draft's did not");
      const response = await fetch(`${w.backend.url}/storage/v1/object/athlete-media-drafts/${source}`, { method: "DELETE", headers: { authorization: `Bearer ${w.backend.publisherEnv.PUBLISHER_ROLE_KEY}` } });
      assert.equal(response.status, 401);
      // So the athlete can publish it again.
      assert.equal((await w.publish(url, who, await w.review(who))).json.outcome, "published");
      await w.sound(who, [(await w.draftOf(who)).bio]);
    });

    test("a photo that a published page or any draft names, whatever its own record says", async () => {
      const who = await published();
      const [path] = w.copies(who);
      await w.db.query("update public.published_media set state = 'retired' where owner_user_id = $1", [who.uid]);
      assert.deepEqual(await kept(who), ["referenced"]);
      await w.cleanup(DELETE);
      assert.equal(w.copies(who).length, 1);
      await w.rpc(who, "unpublish_own_profile");
      await w.db.query("update public.athlete_profile_drafts set hero_photo_path = $2 where owner_user_id = $1", [who.uid, path]);
      assert.deepEqual(await kept(who), ["referenced"]);
      assert.equal(await askStorageToDelete(path), 404);
    });

    test("one whose end nobody recorded, and one that is not at a place the database gives", async () => {
      const who = await published();
      await w.rpc(who, "unpublish_own_profile");
      await w.db.query("select public.sweep_list($1::uuid)", [who.uid]);
      assert.deepEqual(await kept(who), [null]);
      const change = (set) => w.db.exec(`alter table public.published_media disable trigger guard_media_end; update public.published_media set ${set} where owner_user_id = '${who.uid}'; alter table public.published_media enable always trigger guard_media_end;`);
      const { ended_at: _ended } = (await w.records(who))[0];
      assert.ok(_ended);
      await change("ended_at = null");
      assert.deepEqual(await kept(who), ["end-unknown"]);
      await change(`destination_path = '${who.uid}/hero/../other.png'`);
      assert.deepEqual(await kept(who), ["unexpected-path"]);
      await w.cleanup(DELETE);
      assert.equal(w.copies(who).length, 1);
    });
  });

  test("an attempt that ended cannot be opened again, by anybody", async () => {
    const who = await abandoned();
    await w.expire(who);
    await w.db.query("select public.sweep_list($1::uuid)", [who.uid]);
    for (const state of ["pending", "live"]) await assert.rejects(w.db.query(`update public.published_media set state = '${state}', live_revision_committed = ${state === "live" ? 1 : "null"} where owner_user_id = $1`, [who.uid]), { code: "55000" });
  });

  test("taken down, invitation withdrawn, or the account gone: the public copy goes, also with publishing switched off", async () => {
    await w.setCleanup(true, "0 seconds", "0 seconds");
    const [down, withdrawn, gone] = [await published(), await published(), await published()];
    const paths = [down, withdrawn, gone].map((who) => w.copies(who)[0]);
    await w.rpc(down, "unpublish_own_profile");
    await w.db.query("select private.revoke_pilot_invite($1)", [withdrawn.email]);
    await w.db.query("select private.open_account_deletion($1::uuid)", [gone.uid]);
    await w.db.query("delete from auth.users where id = $1", [gone.uid]);
    await w.backend.switchPublishing(false);
    try {
      const { report, code } = await w.cleanup(DELETE);
      assert.deepEqual([code, report.unsettled], [0, 0]);
      for (const path of paths) assert.ok(!w.backend.publishedObjects.has(path));
      // The photo is gone. Its record is closed only once a late copy cannot arrive any more, and these attempts have not even expired.
      for (const who of [down, withdrawn, gone]) assert.deepEqual(await w.states(who), ["retired"]);
    } finally { await w.backend.switchPublishing(true); }
  });

  // Part 4 of the task of 2026-12-25: the three kinds are told apart. The times are made up.
  test("a replaced photo, a page taken down and an account that left have times of their own, by what the page is now", async () => {
    const [replaced, down, withdrawn, gone, both] = [await published(), await published(), await published(), await published(), await published()];
    for (const who of [replaced, both]) { await w.save(who, { bio: "Again" }); await w.publish(url, who, await w.review(who)); }
    await w.rpc(down, "unpublish_own_profile");
    await w.db.query("select private.revoke_pilot_invite($1)", [withdrawn.email]);
    await w.db.query("select private.open_account_deletion($1::uuid)", [gone.uid]);
    await w.db.query("delete from auth.users where id = $1", [gone.uid]);
    const kind = async (who) => (await w.one("select private.media_kind($1::uuid) as k", [who.uid])).k;
    assert.deepEqual(await Promise.all([replaced, down, withdrawn, gone, both].map(kind)), ["replaced", "unpublished", "withdrawn", "withdrawn", "replaced"]);

    await w.setCleanup(true, { replaced: "30 days", unpublished: "0 seconds", withdrawn: "0 seconds" });
    assert.equal((await w.cleanup(DELETE)).code, 0);
    assert.deepEqual([replaced, down, withdrawn, gone, both].map((who) => w.copies(who).length), [2, 0, 0, 0, 2]);
    // Whoever leaves later also ends the waiting time of what was replaced before.
    await w.db.query("select private.open_account_deletion($1::uuid)", [both.uid]);
    await w.cleanup(DELETE);
    assert.deepEqual([w.copies(replaced).length, w.copies(both).length], [2, 0]);
    // And each time is its own: here the other way round.
    const [longer] = [await published()];
    await w.rpc(longer, "unpublish_own_profile");
    await w.setCleanup(true, { replaced: "0 seconds", unpublished: "1 hour", withdrawn: "1 hour" });
    await w.cleanup(DELETE);
    assert.deepEqual([w.copies(replaced).length, w.copies(longer).length], [1, 1]);
    await w.sound(replaced, ["Again"]);
  });

  test("a copy that arrives after its place was emptied is found and removed again, before anything is closed", async () => {
    await w.setCleanup(true, "0 seconds");
    const who = await w.athlete();
    const five = await w.review(who);
    let arrive;
    const held = new Promise((resolve) => { arrive = resolve; });
    let waiting = false;
    w.hooks.arriving = async () => { if (!waiting) { waiting = true; await held; } };
    const lost = w.publish(url, who, five).catch(() => null);
    await until("the copy is on its way", () => waiting);
    await w.expire(who);
    await w.cleanup(DELETE); // gives it up; there is nothing to delete yet
    const [{ id }] = await w.records(who);
    await w.db.query("select public.sweep_mark($1::uuid)", [id]);
    assert.deepEqual([w.copies(who), await log(id)], [[], ["abandoned", "absent"]]);
    arrive();
    await until("the late copy is there", () => w.copies(who).length === 1);
    assert.notEqual((await lost)?.json.outcome, "published");
    assert.equal((await w.cleanup(DELETE)).report.deleted, 1);
    assert.deepEqual([w.copies(who), await log(id), await w.states(who)], [[], ["abandoned", "absent", "late-upload", "absent"], ["abandoned"]]);
    assert.equal(await w.page(who.slug), null);
  });

  test("the answer to a deletion is lost, or the look afterwards: nothing is claimed that was not seen, and the next run settles it", async () => {
    await w.setCleanup(true, "0 seconds", "0 seconds");
    const who = await abandoned();
    await w.expire(who);
    w.hooks.answer = (name) => { if (name === "delete") throw new Error("lost"); };
    const first = await w.cleanup(DELETE);
    assert.deepEqual([first.code, first.report.deleted, first.report.unsettled, await w.states(who)], [1, 0, 1, ["abandoned"]], "it did not hear, so it closed nothing");
    w.clearHooks();
    assert.equal((await w.cleanup(DELETE)).code, 0);
    assert.deepEqual([w.copies(who), await w.states(who)], [[], ["purged"]], "the next run looked");

    const other = await abandoned();
    await w.expire(other);
    w.hooks.request = (name) => { if (name === "sweep_mark") throw new Error("lost"); };
    const second = await w.cleanup(DELETE);
    assert.deepEqual([second.code, second.report.deleted, second.report.unsettled], [1, 0, 1]);
    w.clearHooks();
    assert.equal((await w.cleanup(DELETE)).code, 0);
    assert.deepEqual([w.copies(other), await w.states(other)], [[], ["purged"]]);

    // Storage is down, or an account cannot be read: said, and everything stays.
    const third = await abandoned();
    await w.expire(third);
    for (const step of ["delete", "sweep_list", "sweep_owners"]) {
      w.hooks.request = (name) => { if (name === step) throw new Error("down"); };
      const run = await w.cleanup(DELETE);
      assert.deepEqual([run.code, run.report.deleted, w.copies(third).length], [1, 0, 1], step);
    }
  });

  test("accounts come in pages, each once, in order", async () => {
    await Promise.all(Array.from({ length: 5 }, async () => { const who = await w.athlete(); await w.rpc(who, "begin_publication", await w.review(who)); await w.expire(who); }));
    const all = (await w.one("select public.sweep_owners(null, 500) as o")).o;
    assert.ok(all.length >= 5);
    const paged = [];
    for (let last = null; ;) { const page = (await w.one("select public.sweep_owners($1::uuid, 2) as o", [last])).o; paged.push(...page); if (page.length < 2) break; last = page[1]; }
    assert.deepEqual(paged, all);
    assert.deepEqual(all, [...new Set(all)].sort());
  });

  test("the page of an athlete without a photo is never touched by cleanup", async () => {
    await w.setCleanup(true, "0 seconds", "0 seconds");
    const who = await w.athlete({ withPhoto: false, bio: "No photo" });
    await w.publish(url, who, await w.review(who));
    await w.cleanup(DELETE);
    await w.db.query("select public.sweep_list($1::uuid)", [who.uid]);
    assert.equal((await w.page(who.slug)).profile.bio, "No photo");
    assert.deepEqual(await w.states(who), ["live"]);
  });
}
