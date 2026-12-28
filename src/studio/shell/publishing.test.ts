import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { answerOf, refusalOf } from "@/dev/studio-lab/local/publish-client";
import { createPublishing, REFUSAL_TEXT, WAITING_TEXT, type LivePage, type PublishAnswer, type PublishPort, type PublishRequest } from "@/studio/shell/publishing";
import { openReview, followReview, publishRequest, withLive, type ReviewNow } from "@/studio/shell/review-binding";

const REQUEST: PublishRequest = { draftId: "d", draftRevision: 4, liveId: "l", liveRevision: 2, heroSha256: null };
const LIVE: LivePage = { id: "l", revision: 2, slug: "a", isPublished: true };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port whose answers the test gives one by one, and which records what was asked. */
function fake(checks: PublishAnswer[] = []) {
  const asked: string[] = [];
  let answer: (value: PublishAnswer) => void = () => {};
  const world = { live: LIVE as LivePage | null | "unknown", down: "done" as "done" | "refused" | "uncertain" };
  const port: PublishPort = {
    live: async () => world.live,
    publish: (r) => { asked.push(`publish ${r.draftRevision}`); return new Promise((resolve) => { answer = resolve; }); },
    check: async (r) => { asked.push(`check ${r.draftRevision}`); return checks.shift() ?? { kind: "uncertain" }; },
    unpublish: async () => { asked.push("unpublish"); if (world.down === "done" && world.live && world.live !== "unknown") world.live = { ...world.live, isPublished: false }; return world.down; },
    address: (slug) => "/" + slug,
  };
  return { port, asked, world, answer: async (value: PublishAnswer) => { answer(value); await tick(); } };
}

describe("one attempt at a time, and never a guess", () => {
  it("an uncertain answer is never success, starts no second attempt, and is settled only by asking about the same one", async () => {
    const f = fake([{ kind: "uncertain" }, { kind: "published", stillPublished: true }]);
    const p = createPublishing(f.port, []);
    p.belongTo("A");
    assert.equal(p.publish(REQUEST), true);
    assert.equal(p.publish({ ...REQUEST, draftRevision: 5 }), false, "not while one is out");
    await f.answer({ kind: "uncertain" });
    assert.equal(p.snapshot().state.kind, "uncertain");
    assert.equal(p.publish(REQUEST), false, "not while its outcome is unknown");
    assert.equal(p.publish({ ...REQUEST, draftRevision: 5 }), false);
    await p.check();
    assert.equal(p.snapshot().state.kind, "uncertain");
    await p.check();
    assert.deepEqual(p.snapshot().state, { kind: "published", request: REQUEST, stillPublished: true });
    assert.deepEqual(f.asked, ["publish 4", "check 4", "check 4"]);
  });

  it("asks by itself a few times, only about that attempt, then waits for the athlete", async () => {
    const f = fake();
    const p = createPublishing(f.port, [1, 1]);
    p.belongTo("A");
    p.publish(REQUEST);
    await f.answer({ kind: "uncertain" });
    await tick(60);
    assert.deepEqual(f.asked, ["publish 4", "check 4", "check 4"]);
    assert.equal(p.snapshot().state.kind, "uncertain");
  });

  // RECOVERY-02 of the review of 2026-12-25.
  it("a try that met an obstacle is still open: it says which, starts no other, and is settled by asking about the same one", async () => {
    const waiting: PublishAnswer = { kind: "uncertain", because: "username-taken" };
    const f = fake([waiting, { kind: "published", stillPublished: true }]);
    const p = createPublishing(f.port, []);
    p.belongTo("A");
    p.publish(REQUEST);
    await f.answer(waiting);
    for (let n = 0; n < 2; n += 1) {
      assert.deepEqual(p.snapshot().state, { kind: "uncertain", request: REQUEST, checking: false, because: "username-taken" });
      assert.equal(p.publish({ ...REQUEST, draftRevision: 5 }), false);
      await p.check();
    }
    assert.equal(p.snapshot().state.kind, "published");
    assert.deepEqual(f.asked, ["publish 4", "check 4", "check 4"]);
  });

  it("a port that throws is uncertain too", async () => {
    const f = fake();
    const p = createPublishing({ ...f.port, publish: () => Promise.reject(new Error("x")), check: () => Promise.reject(new Error("x")) }, []);
    p.belongTo("A");
    p.publish(REQUEST);
    await tick();
    await p.check();
    assert.equal(p.snapshot().state.kind, "uncertain");
  });

  it("when the sign-in changes everything is dropped, and a late answer reaches nobody", async () => {
    const f = fake();
    const p = createPublishing(f.port, []);
    assert.equal(p.publish(REQUEST), false, "it belongs to nobody yet");
    p.belongTo("A");
    p.publish(REQUEST);
    p.belongTo("B");
    await f.answer({ kind: "published", stillPublished: true });
    assert.deepEqual(p.snapshot().state, { kind: "idle" });
    p.belongTo(null);
    assert.deepEqual([p.snapshot().live, p.snapshot().owner], [undefined, null]);
  });

  it("a page can be taken down while a publish is uncertain, and it is down only when the page itself says so", async () => {
    const f = fake();
    const p = createPublishing(f.port, []);
    p.belongTo("A");
    p.publish(REQUEST);
    await f.answer({ kind: "uncertain" });
    f.world.down = "uncertain";
    await p.takeDown();
    assert.equal(p.snapshot().takingDown, "uncertain");
    f.world.down = "done";
    await p.takeDown();
    assert.equal(p.snapshot().takingDown, "no");
    assert.equal((p.snapshot().live as LivePage).isPublished, false);
    // The answer was lost, but the page is down.
    f.world.down = "uncertain";
    await p.takeDown();
    assert.equal(p.snapshot().takingDown, "no");
  });

  it("only an answer in a known shape is success or refusal", () => {
    for (const body of [null, undefined, "ok", {}, { outcome: "published" }, { outcome: "published", still_published: "yes" }, { outcome: "unknown" }, { outcome: "refused" }, { outcome: "refused", code: "XX000" }, { published: true }, { outcome: "not-started" }]) {
      assert.deepEqual(answerOf(body), { kind: "uncertain" }, JSON.stringify(body));
    }
    // Still open, with what stood in its way. Never a refusal, whatever the reason; one that says nothing useful is left out.
    for (const [code, detail, because] of [["23505", null, "username-taken"], ["PT503", null, "off"], ["42501", null, "not-eligible"], ["PHOTO", "photo-missing", "photo"], ["PT409", "photo-missing", "photo"], ["23514", "slug:locked", "username-locked"], ["23514", "bio:too-long", "needs-attention"]] as const) {
      assert.deepEqual(answerOf({ outcome: "unknown", code, detail }), { kind: "uncertain", because });
    }
    for (const [code, detail] of [["PT409", "expired"], ["PT409", "draft"], ["PT409", "live"], ["XX000", null], [7, 7]]) assert.deepEqual(answerOf({ outcome: "unknown", code, detail }), { kind: "uncertain" });
    // One attempt ended. The same review may have been sent twice, so this is not "nothing was published".
    for (const detail of ["abandoned", "expired", "switched-off", undefined]) assert.deepEqual(answerOf({ outcome: "refused", code: "PT409", detail }), { kind: "uncertain" });
    const seen = ([["PT409", "draft"], ["PT409", "live"], ["PT409", "photo-missing"], ["PHOTO", "photo-changed"], ["PT503"], ["42501"], ["SIGN_IN"], ["23505"], ["PT429"], ["23514", "slug:locked"], ["23514", "design_settings.order:incomplete-order"]] as const).map(([code, detail]) => refusalOf(code, detail)?.why);
    assert.deepEqual(seen, ["draft-changed", "page-changed", "photo", "photo", "off", "not-eligible", "signed-out", "username-taken", "too-many", "username-locked", "needs-attention"]);
    for (const text of Object.values(REFUSAL_TEXT)) assert.match(text, /^Nothing was published/);
    for (const text of Object.values(WAITING_TEXT)) assert.doesNotMatch(text, /Nothing was published|refused/);
  });
});

describe("a request names what the review held", () => {
  const profile = { data: { bio: "x" }, design: {} };
  const now = (changes: Partial<ReviewNow> = {}): ReviewNow => ({ profile, load: "1", showing: true, stored: { draftId: "d", revision: 4 }, photo: null, ...changes });

  it("both revisions and the photo, from when it opened, whatever is known now", () => {
    const review = withLive(openReview(now({ photo: "aa" }), 1), 1, LIVE)!;
    assert.deepEqual(publishRequest(review, now({ photo: "aa" })), { ...REQUEST, heroSha256: "aa" });
    assert.deepEqual(publishRequest(withLive(review, 1, { ...LIVE, revision: 9 })!, now()), { ...REQUEST, heroSha256: "aa" }, "a later reading is not taken");
    assert.equal(publishRequest(review, now({ stored: { draftId: "d", revision: 5 } })), null);
  });

  it("nothing while the page, the public page or the photo is not known", () => {
    const open = openReview(now(), 1);
    assert.equal(publishRequest(open, now()), null, "the public page was not read yet");
    assert.equal(publishRequest(withLive(open, 1, null)!, now()), null);
    assert.equal(publishRequest(withLive(open, 1, "unknown")!, now()), null);
    assert.equal(withLive(open, 2, LIVE), open, "an answer for another opening");
    const waiting = withLive(openReview(now({ photo: undefined }), 1), 1, LIVE)!;
    assert.equal(publishRequest(waiting, now({ photo: undefined })), null);
    const seen = followReview(waiting, now({ photo: "aa" }))!;
    assert.equal(publishRequest(seen, now({ photo: "aa" }))?.heroSha256, "aa");
    assert.equal(followReview(seen, now({ photo: "bb" })), seen, "once known it does not change");
    assert.equal(publishRequest(withLive(openReview(now({ stored: null }), 1), 1, LIVE)!, now({ stored: null })), null, "not saved yet");
  });
});
