/**
 * What a Publish review is a review OF, and whether it still is (design-v1.11 section 4: "what's published is what was
 * reviewed"). Pure: nothing here publishes, stores or sends anything.
 *
 * A review is tied, when it opens, to one load of one draft, to the page exactly as it was then, and to the stored draft
 * revision that holds that page. Publishing (connected only to the lab's local publisher) must send THAT revision, never the latest at the press:
 * `begin_publication` compares it with the stored one, which is how a change from another tab this page has not heard of is
 * caught. What this page can see for itself it catches here:
 *   - the page changed, or the stored revision moved: the review is over and the athlete checks again;
 *   - another draft, another load or a sign-out: the review is dropped, with everything it holds;
 *   - the page was not saved yet: no stored revision holds it, so there is nothing to publish until one does.
 *
 * The same goes for the two other things a request names: the public page as it was when the review opened, so a publish or an
 * unpublish made elsewhere since is caught, and the fingerprint of the photo bytes that were shown.
 */

import type { LivePage, PublishRequest } from "@/studio/shell/publishing";
import { sameValue } from "@/lib/studio-draft-mapping";
import type { Profile } from "@/lib/studio-render/sections";

/** One stored draft at one revision: what a publish request names. */
export type StoredRevision = { draftId: string; revision: number };

/** The Studio at this moment. */
export type ReviewNow = {
  profile: Profile;
  /** The identity epoch and draft load the page belongs to. */
  load: string;
  /** Whether the draft may be shown. */
  showing: boolean;
  /** The stored draft, only while it is CONFIRMED to hold `profile`; null otherwise, and always without a connection. */
  stored: StoredRevision | null;
  /** SHA-256 of the draft photo's exact bytes as shown; null without a photo; undefined while it is not known. */
  photo?: string | null;
};

export type Review = {
  profile: Profile;
  load: string;
  /** The revision that held the page when it was reviewed. Null until the page is saved. Once set it never changes. */
  target: StoredRevision | null;
  /** Which opening this is, so an answer that arrives late is not put on a later one. */
  nth: number;
  /** The public page when this opened. Undefined until read, null when there is none. Once set it never changes. */
  live?: LivePage | null | "unknown";
  /** As in `ReviewNow`, once known. Once set it never changes. */
  photo?: string | null;
};

export const openReview = (now: ReviewNow, nth = 0): Review => ({ profile: structuredClone(now.profile), load: now.load, target: now.stored, nth, photo: now.photo });

/** The public page as it was read for opening `nth`. For any other opening, or a second time, nothing changes. */
export const withLive = (review: Review | null, nth: number, live: LivePage | null | "unknown"): Review | null =>
  review !== null && review.nth === nth && review.live === undefined ? { ...review, live } : review;

const samePage = (review: Review, now: ReviewNow) => sameValue(review.profile, now.profile);

/**
 * The review as time passes: null once its draft is gone. A review opened on a page that was still being saved takes the
 * revision that stored that same page, once. It never moves to a later one.
 */
export function followReview(review: Review, now: ReviewNow): Review | null {
  if (!now.showing || now.load !== review.load) return null;
  const target = review.target === null && now.stored !== null && samePage(review, now) ? now.stored : review.target;
  const photo = review.photo === undefined && now.photo !== undefined && samePage(review, now) ? now.photo : review.photo;
  return target === review.target && photo === review.photo ? review : { ...review, target, photo };
}

/** Whether the page or its stored revision is no longer the one reviewed. */
export function reviewIsStale(review: Review, now: ReviewNow): boolean {
  if (now.load !== review.load || !samePage(review, now)) return true;
  return review.target !== null && now.stored !== null && (now.stored.draftId !== review.target.draftId || now.stored.revision !== review.target.revision);
}

/** What a publish request may name: the reviewed revision, or null when nothing reviewed may be published. */
export function publishTarget(review: Review, now: ReviewNow): StoredRevision | null {
  return now.showing && !reviewIsStale(review, now) ? review.target : null;
}

/** The five values a publish request names, all from this review, or null while any of them is missing or no longer holds. */
export function publishRequest(review: Review, now: ReviewNow): PublishRequest | null {
  const target = publishTarget(review, now);
  if (!target || !review.live || review.live === "unknown" || review.photo === undefined) return null;
  return { draftId: target.draftId, draftRevision: target.revision, liveId: review.live.id, liveRevision: review.live.revision, heroSha256: review.photo };
}
