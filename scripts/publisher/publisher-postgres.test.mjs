/**
 * The publisher program against a real PostgreSQL 17 server and a local model of Auth, the Data API and Storage. Publishers run as
 * processes of their own; every failure is made outside them, at the connection, the database or the process.
 *
 * Runs as m1-publishing-postgres.test.mjs does. Local or CI only: nothing here is evidence for a hosted gate (H1, H3, H4, H5).
 */
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { RUN_POSTGRES_TESTS } from "../postgres-container.mjs";
import { connect } from "node:net";
import { draftKind } from "../../services/publisher/photo.mts";
import { openWorld, photo, sleep, until } from "./world.mjs";

const skip = RUN_POSTGRES_TESTS ? false : "needs PostgreSQL 17; set ATHLESITE_POSTGRES_TESTS=1";
const PUBLISHED = { outcome: "published", still_published: true };
const UNKNOWN = { outcome: "unknown" };
const lose = () => { throw new Error("connection lost"); };
/** A promise and the way to keep it. */
const gate = () => { let open; const passed = new Promise((resolve) => { open = resolve; }); return { open, passed }; };

describe("the publisher, on PostgreSQL 17", { skip }, () => {
  let w, one, two;
  before(async () => {
    w = await openWorld();
    [one, two] = await Promise.all([w.startPublisher(), w.startPublisher()]);
  });
  after(() => w?.close());
  afterEach(() => w.clearHooks());

  test("a reviewed draft becomes the page: its words, and exactly its photo, as a separate copy", async () => {
    const who = await w.athlete({ bio: "Reviewed" });
    const five = await w.review(who);
    const answer = await w.publish(one.url, who, five);
    assert.deepEqual([answer.status, answer.json], [200, PUBLISHED]);
    const page = await w.sound(who, ["Reviewed"]);
    assert.notEqual(page.profile.hero_photo_path, (await w.draftOf(who)).hero_photo_path);
    assert.deepEqual(await w.states(who), ["live"]);
    // The same request again, to the other one: the same answer, and nothing happens.
    const live = await w.liveOf(who);
    assert.deepEqual((await w.publish(two.url, who, five)).json, PUBLISHED);
    assert.deepEqual([await w.liveOf(who), await w.states(who)], [live, ["live"]]);
  });

  describe("who may, and what is asked", () => {
    test("no token, an ended session, a token of nobody and the publisher's own key publish nothing", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      const tokens = [undefined, "nonsense", w.backend.publisherEnv.PUBLISHER_ROLE_KEY];
      for (const token of tokens) assert.deepEqual([(await w.publish(one.url, { token }, five)).status, (await w.check(one.url, { token }, five)).status], [401, 401]);
      await fetch(`${w.backend.url}/auth/v1/logout`, { method: "POST", headers: { authorization: `Bearer ${who.token}` } });
      assert.equal((await w.publish(one.url, who, five)).status, 401);
      assert.deepEqual(await w.states(who), []);
    });

    test("another athlete's review is refused; an invitation that ended and a switch that is off let nothing begin, and are no last word", async () => {
      const [who, other] = [await w.athlete(), await w.athlete()];
      assert.deepEqual((await w.publish(one.url, other, await w.review(who))).json, { outcome: "refused", code: "PT409", detail: "draft" });
      await w.db.query("select private.revoke_pilot_invite($1)", [other.email]);
      const answer = await w.publish(one.url, other, await w.review(other));
      assert.deepEqual([answer.status, answer.json], [202, { outcome: "unknown", code: "42501", detail: null }]);
      await w.backend.switchPublishing(false);
      try { assert.deepEqual((await w.publish(one.url, who, await w.review(who))).json, { outcome: "unknown", code: "PT503", detail: null }); } finally { await w.backend.switchPublishing(true); }
      assert.deepEqual([await w.states(who), await w.states(other), w.copies(who), w.copies(other)], [[], [], [], []]);
    });

    test("anything but the five values is refused before anybody is asked", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      const { p_live_id: _, ...missing } = five;
      void _;
      let asked = 0;
      w.hooks.request = () => { asked += 1; };
      for (const body of [{ ...five, p_owner: who.uid }, { ...five, path: "x" }, missing, [five], null, "x", { ...five, p_draft_revision: 0 }, { ...five, p_hero_sha256: "a".repeat(5000) }]) {
        assert.equal((await w.publish(one.url, who, body)).status, 400);
      }
      assert.equal(asked, 0);
    });
  });

  describe("an answer lost at each step: the honest outcome, one publication, no second attempt", () => {
    const steps = [
      // [what fails, how often, what the athlete hears at once]
      ["user", "request", 1, UNKNOWN], ["publication_status", "request", 1, PUBLISHED], ["publication_status", "request", 2, UNKNOWN],
      ["begin_publication", "request", 1, UNKNOWN], ["begin_publication", "answer", 1, PUBLISHED],
      ["read-draft", "request", 1, PUBLISHED], ["read-draft", "answer", 2, { outcome: "unknown", code: "PT409", detail: "photo-missing" }],
      ["store", "request", 1, PUBLISHED], ["store", "answer", 1, PUBLISHED], ["store", "answer", 2, PUBLISHED],
      ["commit_publication", "request", 1, PUBLISHED], ["commit_publication", "request", 2, UNKNOWN],
      ["commit_publication", "answer", 1, PUBLISHED], ["commit_publication", "answer", 2, PUBLISHED],
    ];
    for (const [step, side, times, heard] of steps) {
      test(`${step}, the ${side}, ${times} time(s): ${heard.outcome}`, async () => {
        const who = await w.athlete({ bio: "Reviewed" });
        const five = await w.review(who);
        let left = times;
        w.hooks[side] = (name) => { if (name === step && left > 0) { left -= 1; lose(); } };
        const first = await w.publish(one.url, who, five);
        assert.deepEqual(first.json, heard);
        assert.equal(left, 0, "it did go wrong");
        w.clearHooks();
        if (heard === PUBLISHED) assert.notEqual(await w.sound(who, ["Reviewed"]), null, "said, and so");
        // Asking never begins one. When nothing had begun, the athlete's own next press does.
        const begun = (await w.states(who)).length;
        const checked = await w.check(two.url, who, five);
        assert.deepEqual(checked.json, begun === 0 ? UNKNOWN : PUBLISHED);
        assert.equal((await w.states(who)).length, begun);
        assert.deepEqual((await w.publish(two.url, who, five)).json, PUBLISHED);
        assert.deepEqual([await w.states(who), w.copies(who).length], [["live"], 1]);
        assert.equal((await w.liveOf(who)).revision, five.p_live_revision + 1, "published once");
        await w.sound(who, ["Reviewed"]);
      });
    }

    test("the commit's own answer is not enough: without the database's word afterwards it is not called published", async () => {
      const who = await w.athlete({ bio: "Reviewed" });
      const five = await w.review(who);
      let committed = false;
      w.hooks.answer = (name) => { if (name === "commit_publication") committed = true; };
      w.hooks.request = (name) => { if (name === "publication_status" && committed) lose(); };
      assert.deepEqual((await w.publish(one.url, who, five)).json, UNKNOWN);
      w.clearHooks();
      assert.deepEqual((await w.check(one.url, who, five)).json, PUBLISHED);
    });
  });

  describe("the program is killed", () => {
    const moments = [
      ["before begin", "begin_publication", "request", 0], ["after begin", "begin_publication", "answer", 1], ["while the photo is copied", "store", "request", 1],
      ["after the copy", "store", "answer", 1], ["before the commit", "commit_publication", "request", 1], ["after the commit", "commit_publication", "answer", 1],
    ];
    for (const [when, step, side, begun] of moments) {
      test(`${when}: the other one finishes that same attempt, once`, async () => {
        const doomed = await w.startPublisher();
        const who = await w.athlete({ bio: "Reviewed" });
        const five = await w.review(who);
        const reached = gate();
        w.hooks[side] = async (name) => { if (name === step) { reached.open(); await doomed.kill(); lose(); } };
        const lost = w.publish(doomed.url, who, five).then(() => "answered", () => "nothing heard");
        await reached.passed;
        assert.equal(await lost, "nothing heard");
        w.clearHooks();
        assert.equal((await w.states(who)).length, begun);
        await w.sound(who, ["Reviewed"]);
        assert.deepEqual((await w.check(two.url, who, five)).json, begun ? PUBLISHED : UNKNOWN);
        assert.deepEqual((await w.publish(two.url, who, five)).json, PUBLISHED);
        assert.deepEqual([await w.states(who), w.copies(who).length], [["live"], 1]);
        assert.equal((await w.liveOf(who)).revision, five.p_live_revision + 1);
        await w.sound(who, ["Reviewed"]);
      });
    }
  });

  describe("the database and Storage have a bad moment", () => {
    test("the connection of a commit is ended by the server: tried again with the same id", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      const [owner, blocker] = [w.db.connect(), w.db.connect()];
      // The commit waits for the live row, and its connection is ended while it waits.
      let sent = false;
      w.hooks.request = (name) => { if (name === "commit_publication") sent = true; };
      // begin needs that row too, so it is held only from when the photo is there.
      w.hooks.answer = async (name) => {
        if (name !== "store") return;
        await blocker.run("begin");
        await blocker.run(`select 1 from public.athlete_profiles where owner_user_id = '${who.uid}' for update`);
      };
      const answer = w.publish(one.url, who, five);
      await until("the commit waits", async () => sent && (await owner.query("select count(*)::int as n from pg_stat_activity where usename = 'authenticator' and wait_event_type = 'Lock'")).rows[0].n > 0);
      await owner.query("select pg_terminate_backend(pid) as done from pg_stat_activity where usename = 'authenticator' and wait_event_type = 'Lock'");
      await blocker.run("rollback");
      assert.deepEqual((await answer).json, PUBLISHED);
      assert.deepEqual(await w.states(who), ["live"]);
      await Promise.all([owner.close(), blocker.close()]);
    });

    test("Storage is down for the whole request: not known, nothing public; when it is back, the same attempt is finished", async () => {
      const who = await w.athlete({ bio: "Reviewed" });
      const five = await w.review(who);
      w.hooks.request = (name) => { if (name === "store") lose(); };
      const answer = await w.publish(one.url, who, five);
      assert.deepEqual([answer.status, answer.json.outcome, answer.json.detail], [202, "unknown", "photo-missing"]);
      assert.equal(await w.page(who.slug), null);
      w.clearHooks();
      assert.deepEqual((await w.check(two.url, who, five)).json, PUBLISHED);
      assert.deepEqual(await w.states(who), ["live"]);
    });

    test("the private photo is another one, no picture, or gone: never copied, never published", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      const { hero_photo_path: path } = await w.draftOf(who);
      const kept = w.backend.objects.get(path);
      const cases = [[{ ...kept, bytes: Buffer.concat([kept.bytes, Buffer.from("!")]) }, "photo-changed"], [{ ...kept, bytes: Buffer.from("no picture") }, "photo-unreadable"], [null, "photo-missing"]];
      for (const [now, detail] of cases) {
        if (now) w.backend.objects.set(path, now); else w.backend.objects.delete(path);
        const answer = await w.publish(one.url, who, five);
        assert.deepEqual(answer.json, { outcome: "unknown", code: "PHOTO", detail });
      }
      assert.deepEqual([w.copies(who), await w.page(who.slug), await w.states(who)], [[], null, ["pending"]]);
      w.backend.objects.set(path, kept);
      assert.deepEqual((await w.check(one.url, who, five)).json, PUBLISHED);
    });

    test("an attempt that expired gets no copy and no commit, and is not called refused", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      w.hooks.afterBegin = () => w.expire(who);
      assert.deepEqual((await w.publish(one.url, who, five)).json, UNKNOWN);
      assert.deepEqual([w.copies(who), await w.page(who.slug)], [[], null]);
      w.clearHooks();
      // Between the copy and the commit.
      w.hooks.answer = async (name) => { if (name === "store") await w.expire(who); };
      assert.deepEqual((await w.publish(one.url, who, five)).json, UNKNOWN);
      assert.equal(await w.page(who.slug), null);
      w.clearHooks();
      assert.deepEqual((await w.publish(one.url, who, five)).json, PUBLISHED);
    });
  });

  describe("two at once", () => {
    test("the same request to two programs, many times: both end well, published once, and the page is whole", async () => {
      const outcomes = {};
      await Promise.all(Array.from({ length: 12 }, async (_, n) => {
        const who = await w.athlete({ bio: `Reviewed ${n}` });
        const five = await w.review(who);
        const answers = await Promise.all([one, two, one, two].map(async ({ url }, i) => { await sleep((n * i) % 7); return (await w.publish(url, who, five)).json; }));
        for (const answer of answers) { assert.ok(["published", "unknown"].includes(answer.outcome), JSON.stringify(answer)); outcomes[answer.outcome] = (outcomes[answer.outcome] ?? 0) + 1; }
        // Whoever was not sure asks, as the Studio does.
        for (const { url } of [one, two]) assert.deepEqual((await w.check(url, who, five)).json, PUBLISHED);
        assert.equal((await w.liveOf(who)).revision, five.p_live_revision + 1, "one commit");
        assert.equal((await w.records(who)).filter((r) => r.live_revision_committed !== null).length, 1);
        await w.sound(who, [`Reviewed ${n}`]);
      }));
      assert.ok(outcomes.published > 0, JSON.stringify(outcomes));
    });

    test("two programs finish one attempt at the same moment: one copy, one commit, both say published", async () => {
      for (let n = 0; n < 10; n += 1) {
        const who = await w.athlete();
        const five = await w.review(who);
        assert.equal((await w.rpc(who, "begin_publication", five)).status, 200);
        const answers = await Promise.all([one, two].map(({ url }) => w.check(url, who, five)));
        assert.deepEqual(answers.map((a) => a.json), [PUBLISHED, PUBLISHED]);
        assert.deepEqual([await w.states(who), w.copies(who).length], [["live"], 1]);
      }
    });

    test("a draft saved while its review is published: the page is the reviewed one or stays as it was, never the newer words", async () => {
      const seen = new Set();
      for (const step of ["begin_publication", "read-draft", "store", "commit_publication"]) {
        const who = await w.athlete({ bio: "Reviewed" });
        const five = await w.review(who);
        w.hooks.request = async (name) => { if (name === step) { delete w.hooks.request; await w.save(who, { bio: "NEVER REVIEWED" }); } };
        const answer = (await w.publish(one.url, who, five)).json;
        assert.deepEqual(answer, { outcome: "refused", code: "PT409", detail: "draft" }, step);
        assert.equal(await w.page(who.slug), null);
        assert.deepEqual((await w.check(two.url, who, five)).json, answer, "final");
      }
      await Promise.all(Array.from({ length: 16 }, async (_, n) => {
        const who = await w.athlete({ bio: "Reviewed" });
        const five = await w.review(who);
        const [answer] = await Promise.all([w.publish(n % 2 ? one.url : two.url, who, five), sleep(n * 12).then(() => w.save(who, { bio: "NEVER REVIEWED" }))]);
        const page = await w.sound(who, ["Reviewed"]);
        assert.equal(answer.json.outcome, page === null ? "refused" : "published");
        seen.add(answer.json.outcome);
      }));
      assert.ok(seen.size > 0);
    });
  });

  // F4 of the review: "refused" was said, and the same review was published afterwards.
  describe("the same review pressed in two tabs, and one press is held up on its way", () => {
    /** Holds the first begin that arrives. What happens before it goes on is the test's. */
    const heldBegin = async (who, five) => {
      const [arrived, onwards] = [gate(), gate()];
      let n = 0;
      w.hooks.request = async (name) => { if (name === "begin_publication" && (n += 1) === 1) { arrived.open(); await onwards.passed; } };
      const first = w.publish(one.url, who, five);
      await arrived.passed;
      return { first, onwards };
    };
    const obstacles = {
      "publishing is off for a moment (PT503)": ["PT503", {
        async start() { await w.backend.switchPublishing(false); }, async end() { await w.backend.switchPublishing(true); },
      }],
      "another page holds the name for a moment (23505)": ["23505", {
        async prepare(who) { this.other = await w.athlete({ withPhoto: false }); this.name = `wanted-${who.uid.slice(0, 8)}`; await w.save(who, { slug: this.name }); },
        async start() { await w.db.query("update public.athlete_profiles set slug = $2 where owner_user_id = $1", [this.other.uid, this.name]); },
        async end() { await w.db.query("delete from public.athlete_profiles where owner_user_id = $1", [this.other.uid]); },
      }],
    };
    for (const [what, [code, obstacle]] of Object.entries(obstacles)) {
      test(`${what}: the second is told what is in the way and not that it is over, and then the first is published`, async () => {
        const who = await w.athlete({ bio: "Reviewed" });
        await obstacle.prepare?.(who);
        const five = await w.review(who);
        const { first, onwards } = await heldBegin(who, five);
        await obstacle.start();
        let second;
        try { second = (await w.publish(two.url, who, five)).json; } finally { await obstacle.end(); }
        assert.deepEqual([second.outcome, second.code], ["unknown", code]);
        onwards.open();
        assert.deepEqual((await first).json, PUBLISHED);
        assert.deepEqual((await w.check(two.url, who, five)).json, PUBLISHED, "the second tab asks, and hears it");
        assert.equal((await w.liveOf(who)).revision, five.p_live_revision + 1);
      });
    }

    test("signed out in one tab says nothing about the other", async () => {
      const who = await w.athlete({ bio: "Reviewed" });
      const five = await w.review(who);
      const { first, onwards } = await heldBegin(who, five);
      assert.deepEqual((await w.publish(two.url, { token: "ended" }, five)).json, { outcome: "unknown", code: "SIGN_IN", detail: null });
      onwards.open();
      assert.deepEqual((await first).json, PUBLISHED);
    });

    test("once it IS called refused, no press that was still on its way can publish it: not held at begin, and not at the commit", async () => {
      const ends = {
        "a newer draft": (who) => w.save(who, { bio: "NEVER REVIEWED" }),
        "taken down": async (who) => assert.equal((await w.rpc(who, "unpublish_own_profile")).json, true),
      };
      for (const [why, end] of Object.entries(ends)) {
        for (const step of ["begin_publication", "commit_publication"]) {
          const who = await w.athlete({ bio: "First" });
          await w.publish(one.url, who, await w.review(who));
          await w.save(who, { bio: "Second" });
          const five = await w.review(who);
          const [arrived, onwards] = [gate(), gate()];
          let n = 0;
          w.hooks.request = async (name) => { if (name === step && (n += 1) === 1) { arrived.open(); await onwards.passed; } };
          const first = w.publish(one.url, who, five);
          await arrived.passed;
          await end(who);
          const second = (await w.publish(two.url, who, five)).json;
          assert.equal(second.outcome, "refused", `${why}, ${step}`);
          onwards.open();
          assert.deepEqual((await first).json, second, `${why}, ${step}: the late one hears the same`);
          for (const { url } of [one, two]) assert.deepEqual([(await w.publish(url, who, five)).json, (await w.check(url, who, five)).json], [second, second]);
          assert.ok(!(await w.records(who)).some((r) => r.live_revision_committed === five.p_live_revision + 1 && r.state === "live" && why === "taken down"));
          assert.notEqual((await w.page(who.slug))?.profile.bio, "Second");
          w.clearHooks();
        }
      }
    });

    test("many reviews, two tabs each, while the switch goes off and on: whatever was called refused never became the page", async () => {
      let over = false;
      const switching = (async () => { while (!over) { await w.backend.switchPublishing(false); await sleep(5); await w.backend.switchPublishing(true); await sleep(60); } })();
      const reviews = [];
      try {
        await Promise.all(Array.from({ length: 16 }, async (_, n) => {
          const who = await w.athlete({ bio: `Reviewed ${n}` });
          const five = await w.review(who);
          const answers = (await Promise.all([one, two].map(async ({ url }, i) => { await sleep((n * 11 * (i + 1)) % 90); return w.publish(url, who, five); }))).map((a) => a.json);
          for (let tries = 0; tries < 5; tries += 1) { await sleep(20); answers.push((await w.publish(two.url, who, five)).json, (await w.check(one.url, who, five)).json); }
          reviews.push({ who, five, answers });
        }));
      } finally { over = true; await switching; }
      // Each switching off ends what is open, so none has to get through before this. Now it is on and stays on. Nobody changed
      // anything, so nothing was final, and every review is published now if it was not already.
      for (const { who, five, answers } of reviews) {
        assert.ok(!answers.some((a) => a.outcome === "refused"), JSON.stringify(answers));
        const said = answers.some((a) => a.outcome === "published");
        if (said) assert.notEqual(await w.page(who.slug), null, "said, and so");
        assert.deepEqual((await w.publish(one.url, who, five)).json, PUBLISHED);
        assert.equal((await w.liveOf(who)).revision, five.p_live_revision + 1, "once");
        await w.sound(who, [(await w.draftOf(who)).bio]);
      }
      assert.equal(reviews.length, 16);
    });
  });

  describe("the page is taken down, or the account goes, meanwhile", () => {
    test("unpublishing wins over every publish that was reviewed before it, at each step", async () => {
      for (const step of ["begin_publication", "store", "commit_publication"]) {
        const who = await w.athlete({ bio: "First" });
        await w.publish(one.url, who, await w.review(who));
        await w.save(who, { bio: "Second" });
        const five = await w.review(who);
        w.hooks.request = async (name) => { if (name === step) { delete w.hooks.request; assert.equal((await w.rpc(who, "unpublish_own_profile")).json, true); } };
        assert.deepEqual((await w.publish(one.url, who, five)).json, { outcome: "refused", code: "PT409", detail: "live" }, step);
        assert.equal(await w.page(who.slug), null);
      }
    });

    test("taken down right after: it was published and is not now, and no check brings it back", async () => {
      const who = await w.athlete();
      const five = await w.review(who);
      w.hooks.answer = async (name) => { if (name === "commit_publication") { delete w.hooks.answer; await w.rpc(who, "unpublish_own_profile"); lose(); } };
      const down = { outcome: "published", still_published: false };
      assert.deepEqual((await w.publish(one.url, who, five)).json, down);
      assert.deepEqual((await w.check(two.url, who, five)).json, down);
      assert.deepEqual((await w.publish(two.url, who, five)).json, down);
      assert.equal(await w.page(who.slug), null);
    });

    test("an account deletion opens at each step: nothing is public afterwards, and nothing hangs", async () => {
      for (const step of ["begin_publication", "read-draft", "store", "commit_publication"]) {
        const who = await w.athlete();
        const five = await w.review(who);
        w.hooks.request = async (name) => { if (name === step) { delete w.hooks.request; await w.db.query("select private.open_account_deletion($1::uuid)", [who.uid]); } };
        const answer = (await w.publish(one.url, who, five)).json;
        assert.notEqual(answer.outcome, "published", step);
        assert.equal(await w.page(who.slug), null);
        assert.deepEqual((await w.check(two.url, who, five)).json.outcome === "published", false);
        // The account itself goes too, while an attempt is still recorded.
        await w.db.query("delete from auth.users where id = $1", [who.uid]);
        assert.deepEqual((await w.check(two.url, who, five)).json, { outcome: "refused", code: "PT409", detail: "draft" });
        assert.equal(await w.page(who.slug), null);
      }
    });
  });

  test("what it writes down holds no token, key, account, path or word of the athlete's", async () => {
    const who = await w.athlete({ bio: "Private words" });
    await w.publish(one.url, who, await w.review(who));
    const text = one.output() + two.output();
    assert.ok(one.events().some((e) => e.event === "outcome" && e.status === "committed"));
    for (const secret of [who.token, who.uid, who.email, who.slug, "Private words", "/hero/", ...Object.values(w.backend.publisherEnv).slice(1)]) assert.ok(!text.includes(secret));
  });

  // F5 of the review: PostgreSQL's own message for a name taken at the last moment quotes it.
  test("a name that is taken while the commit waits is neither logged nor answered", async () => {
    const [who, other] = [await w.athlete(), await w.athlete({ withPhoto: false })];
    const name = `private-${who.uid.slice(0, 8)}`;
    await w.save(who, { slug: name });
    const five = await w.review(who);
    const rival = w.db.connect();
    w.hooks.request = async (step) => {
      if (step !== "commit_publication") return;
      delete w.hooks.request;
      await rival.run("begin");
      await rival.run(`update public.athlete_profiles set slug = '${name}' where owner_user_id = '${other.uid}'`);
      setTimeout(() => void rival.run("commit"), 500);
    };
    const { json } = await w.publish(one.url, who, five);
    assert.deepEqual(json, { outcome: "unknown", code: "23505", detail: null });
    assert.ok(one.events().some((e) => e.event === "commit" && e.code === "23505"), "it did happen");
    assert.ok(!one.output().includes(name));
    await rival.close();
  });

  // F6 of the review: such a photo could be saved and reviewed, and publishing it was "unknown" for ever.
  test("every name a draft may carry can be published, and the program's rule is the database's", async () => {
    const names = ["my..photo.png", ".png", "..png", "a.b-c_d.png"];
    for (const name of names) {
      const who = await w.athlete({ withPhoto: false });
      who.bytes = photo();
      const path = `${who.uid}/hero/${name}`;
      w.backend.objects.set(path, { bytes: who.bytes, type: "image/png", owner: who.uid });
      await w.save(who, { hero_photo_path: path });
      assert.deepEqual((await w.publish(one.url, who, await w.review(who))).json, PUBLISHED, name);
      await w.sound(who, [(await w.draftOf(who)).bio]);
    }
    const uid = "11111111-1111-4111-8111-111111111111";
    for (const name of [...names, "a.webp", "a.jpg", "-", ".", "..", "...", "a.gif", "a.PNG", "a/b.png", "../a.png", "a%2e.png", "a\\b.png", "a b.png", "a.png\n", "\n.png", "\u00e9.png", "", "png"]) {
      const path = `${uid}/hero/${name}`;
      // As 03 checks the draft and 04 the type.
      const { ok } = await w.one("select private.draft_field_violation($1::uuid, 'hero_photo_path', to_jsonb($2::text)) is null and $2::text collate \"C\" ~ '\\.(jpg|png|webp)$' as ok", [uid, path]);
      assert.equal(draftKind(path, uid) !== null, ok, JSON.stringify(name));
    }
  });

  // F10 of the review: 32 of these kept everybody out for half a minute.
  test("requests that never finish do not keep an athlete from publishing", async () => {
    const third = await w.startPublisher();
    const sockets = Array.from({ length: 150 }, (_, n) => { const s = connect(Number(new URL(third.url).port), "127.0.0.1"); s.on("error", () => undefined); s.write(`POST /v1/publish HTTP/1.1\r\nhost: x\r\n${n % 2 ? "authorization: Bearer x\r\n" : ""}content-length: 100\r\n\r\n{`); return s; });
    await sleep(300);
    const who = await w.athlete();
    assert.deepEqual((await w.publish(third.url, who, await w.review(who))).json, PUBLISHED);
    for (const s of sockets) s.destroy();
  });

  test("asked to stop, it takes nothing new and lets what it began end", async (t) => {
    if (process.platform === "win32") return t.skip("Windows has no SIGTERM to catch: stopping there is a kill, which is tested above");
    const third = await w.startPublisher();
    const who = await w.athlete();
    const five = await w.review(who);
    const reached = gate();
    w.hooks.request = async (name) => { if (name === "commit_publication") { delete w.hooks.request; reached.open(); await sleep(300); } };
    const answer = w.publish(third.url, who, five);
    await reached.passed;
    third.child.kill("SIGTERM");
    assert.deepEqual((await answer).json, PUBLISHED);
    assert.equal(await third.ended, 0);
  });
});
