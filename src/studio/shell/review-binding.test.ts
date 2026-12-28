import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { followReview, openReview, publishTarget, reviewIsStale, type Review, type ReviewNow } from "@/studio/shell/review-binding";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";

/** The rules of one review, without a screen: which revision it may publish, and when it stops being good. */

const page = (bio: string): Profile => normalizeForEditing({ data: { firstName: "Avery", bio }, design: {} });
const at = (revision: number, draftId = "draft-1") => ({ draftId, revision });
const now = (over: Partial<ReviewNow> = {}): ReviewNow => ({ profile: page("One."), load: "0|1", showing: true, stored: at(4), ...over });

describe("a review and the stored revision it is of", () => {
  it("publishes the revision it opened on, while the page is that page", () => {
    const review = openReview(now());
    assert.deepEqual(publishTarget(review, now()), at(4));
    assert.equal(reviewIsStale(review, now()), false);
    assert.equal(followReview(review, now()), review, "nothing to follow");
    assert.deepEqual(publishTarget(review, now({ stored: null })), at(4), "its own revision, not whatever is known now: the database decides");
  });

  it("is a copy: a change made in place to the page it opened on is still seen", () => {
    const live = now();
    const review = openReview(live);
    live.profile.data.bio = "Changed in place.";
    assert.equal(reviewIsStale(review, live), true);
  });

  it("any change to the page, saved or not, private or public, ends it; the latest revision is never taken instead", () => {
    const review = openReview(now());
    const waiting = now({ profile: page("Two."), stored: null });
    const saved = now({ profile: page("Two."), stored: at(5) });
    for (const later of [waiting, saved]) {
      assert.equal(reviewIsStale(review, later), true);
      assert.equal(publishTarget(followReview(review, later)!, later), null);
    }
  });

  it("the same page at another revision, or in another draft, is not what was reviewed", () => {
    const review = openReview(now());
    for (const stored of [at(5), at(3), at(4, "draft-2")]) assert.equal(publishTarget(followReview(review, now({ stored }))!, now({ stored })), null);
  });

  it("opened before the page was saved, it takes the revision that stored that page, once", () => {
    const review = openReview(now({ stored: null }));
    assert.equal(publishTarget(review, now({ stored: null })), null);
    const bound = followReview(review, now({ stored: at(5) })) as Review;
    assert.deepEqual(publishTarget(bound, now({ stored: at(5) })), at(5));
    assert.equal(followReview(bound, now({ stored: at(6) })), bound, "and never moves to a later one");
    const other = now({ profile: page("Two."), stored: at(5) });
    assert.equal(followReview(review, other)!.target, null, "a revision holding a different page is not taken");
  });

  it("another load, another account, or nothing to show: it is gone", () => {
    const review = openReview(now());
    for (const over of [{ load: "0|2" }, { load: "1|1" }, { showing: false }]) {
      assert.equal(followReview(review, now(over)), null);
      assert.equal(publishTarget(review, now(over)), null);
    }
  });
});
