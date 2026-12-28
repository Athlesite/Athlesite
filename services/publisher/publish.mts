/**
 * The trusted publisher's work for one request: from what an athlete reviewed to the page, or to an honest "not known".
 * Specification: docs/proposals/private-draft-m1-spec.md, section 7. The database decides; this keeps the order and the bytes.
 *
 *   1. the athlete's token says who they are; nothing in the request may;
 *   2. publication_status: is this review published, over, or under way already? If that cannot be asked, nothing is begun;
 *   3. begin_publication AS THE ATHLETE, only when there is no open attempt for these five values;
 *   4. the photo: read as the athlete, checked against the size, first bytes and SHA-256 of the review, and those bytes stored once at
 *      the place the database named, never after the attempt expired;
 *   5. commit_publication with the publisher's identity, alone, always with the SAME id;
 *   6. publication_status again. ONLY ITS WORD COUNTS: "published" is said when it says committed, "refused" when it says that this
 *      review can never be published any more. Everything else is "unknown", with what stood in the way, and `check` goes on from there.
 *      A begin that was refused is such an obstacle and no more: the same review pressed in another tab may be on its way behind it, and
 *      an ended session, a switch or a taken name can change back. (A request that is not five values is refused: it names no review.)
 *
 * It keeps nothing between requests, so it may be stopped at any moment, and any number of them may run at once.
 */
import type { Log } from "./log.mts";
import { PHOTO_TYPES, draftKind, photoProblem, publishedKind } from "./photo.mts";
import type { Platform, Verdict } from "./platform.mts";

/** Shorter than the 30 seconds the Studio waits, so that the athlete hears this answer and not a time limit. */
export const REQUEST_LIMIT_MS = 25_000;
const LIMITS = { user: 5_000, status: 8_000, begin: 12_000, read: 10_000, store: 12_000, commit: 12_000 };
const PAUSE_MS = 150;

/**
 * How much at once. Asking who somebody is comes first and is counted apart, so that requests without a valid session never hold a place
 * of an athlete's work, and one account cannot take all of them. What is over the limit is told so at once and not kept waiting.
 */
const MOST_LOOKUPS = 32;
const MOST_WORK = 32;
const MOST_PER_ACCOUNT = 4;

const ARGUMENTS = ["p_draft_id", "p_draft_revision", "p_hero_sha256", "p_live_id", "p_live_revision"];
export type Review = { p_draft_id: string; p_draft_revision: number; p_live_id: string; p_live_revision: number; p_hero_sha256: string | null };

export type Reply = { status: number; body: { outcome: "published"; still_published: boolean } | { outcome: "refused"; code: string; detail: string | null } | { outcome: "unknown"; code?: string; detail?: string | null } };

/** The status of each known verdict. The Studio reads the body, not this. */
const HTTP: Record<string, number> = { PT409: 409, "42501": 403, "23514": 400, "23505": 409, PT503: 503, PT429: 429, REQUEST: 400 };
const UNKNOWN: Reply = { status: 202, body: { outcome: "unknown" } };
const BUSY: Reply = { status: 503, body: { outcome: "unknown" } };
const SIGNED_OUT: Reply = { status: 401, body: { outcome: "unknown", code: "SIGN_IN", detail: null } };
const refused = (code: string, detail: string | null = null): Reply => ({ status: HTTP[code] ?? 409, body: { outcome: "refused", code, detail } });
/** That ONE attempt has ended, or the reviewed rows moved: publication_status says what that means for the review. */
const ONLY_THIS_ATTEMPT = ["expired", "abandoned", "switched-off", "draft", "live"];
const waiting = (obstacle: Verdict | null): Reply =>
  obstacle && !(obstacle.code === "PT409" && ONLY_THIS_ATTEMPT.includes(obstacle.detail ?? "")) ? { status: 202, body: { outcome: "unknown", ...obstacle } } : UNKNOWN;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const isRevision = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) < 2 ** 31;

/** The five values and nothing else, or null. Whether they are right is the database's to say. */
export function reviewOf(body: unknown): Review | null {
  if (!isObject(body) || Object.keys(body).sort().join() !== ARGUMENTS.join()) return null;
  if (!isUuid(body.p_draft_id) || !isUuid(body.p_live_id) || !isRevision(body.p_draft_revision) || !isRevision(body.p_live_revision)) return null;
  if (body.p_hero_sha256 !== null && (typeof body.p_hero_sha256 !== "string" || body.p_hero_sha256.length > 200)) return null;
  return { p_draft_id: body.p_draft_id, p_draft_revision: body.p_draft_revision, p_live_id: body.p_live_id, p_live_revision: body.p_live_revision, p_hero_sha256: body.p_hero_sha256 };
}

type Attempt = { id: string; expiresAt: number; photo: { source: string; destination: string; sha256: string; kind: "jpg" | "png" | "webp" } | null };

/** The recorded attempt, or null when it is not this athlete's and this review's in every part. Then nothing is done with it. */
export function attemptOf(value: unknown, owner: string, review: Review): Attempt | null {
  if (!isObject(value) || !isUuid(value.publication_id) || typeof value.expires_at !== "string") return null;
  const expiresAt = Date.parse(value.expires_at);
  if (!Number.isFinite(expiresAt) || value.sha256 !== review.p_hero_sha256) return null;
  const { source_path: source, destination_path: destination, sha256 } = value;
  if (sha256 === null) return source === null && destination === null ? { id: value.publication_id, expiresAt, photo: null } : null;
  const kind = publishedKind(destination, owner);
  if (kind === null || draftKind(source, owner) !== kind) return null;
  return { id: value.publication_id, expiresAt, photo: { source: source as string, destination: destination as string, sha256: sha256 as string, kind } };
}

type Status = { kind: "committed"; id: string; still: boolean } | { kind: "refused"; reason: string } | { kind: "pending"; attempt: Attempt } | { kind: "unknown" };

export type PublisherOptions = { platform: Platform; log: Log; now?: () => number; limitMs?: number };

export function createPublisher({ platform, log, now = Date.now, limitMs = REQUEST_LIMIT_MS }: PublisherOptions) {
  /** The same request twice at once, here: one of them works. Two programs are kept apart by the database. */
  const working = new Map<string, Promise<Reply>>();
  let lookups = 0;
  let jobs = 0;
  const perAccount = new Map<string, number>();

  type Job = { token: string; owner: string; review: Review; until: number };
  const left = (job: { until: number }, most: number) => Math.min(most, job.until - now());

  /** Null when it could not be asked, or was not understood. That says nothing about the attempt. */
  async function statusOf(job: Job): Promise<Status | null> {
    for (let n = 0; n < 2; n += 1) {
      const answer = await platform.asPublisher("publication_status", { p_owner: job.owner, ...job.review }, left(job, LIMITS.status));
      if (answer.kind === "ok" && isObject(answer.value)) {
        const { value } = answer;
        if (value.status === "committed" && isUuid(value.publication_id) && typeof value.still_published === "boolean") return { kind: "committed", id: value.publication_id, still: value.still_published };
        if (value.status === "refused" && (value.reason === "draft" || value.reason === "live")) return { kind: "refused", reason: value.reason };
        if (value.status === "unknown") return { kind: "unknown" };
        const attempt = value.status === "pending" ? attemptOf(value, job.owner, job.review) : null;
        if (attempt) return { kind: "pending", attempt };
        log({ event: "status-not-understood" });
        return null;
      }
      if (answer.kind !== "lost") break;
      await pause(job);
    }
    return null;
  }

  const pause = (job: Job) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, left(job, PAUSE_MS))));

  function replyFor(status: Status | null, obstacle: Verdict | null = null): Reply {
    if (status?.kind === "committed") return { status: 200, body: { outcome: "published", still_published: status.still } };
    if (status?.kind === "refused") return refused("PT409", status.reason);
    return waiting(obstacle);
  }

  /** Null when the copy is there. "lost": nobody knows, and it may still arrive. */
  async function copyPhoto(job: Job, attempt: Attempt): Promise<Verdict | "lost" | null> {
    const { photo } = attempt;
    if (photo === null) return null;
    let source = await platform.readDraftPhoto(job.token, photo.source, left(job, LIMITS.read));
    if (source.kind === "lost") { await pause(job); source = await platform.readDraftPhoto(job.token, photo.source, left(job, LIMITS.read)); }
    if (source.kind === "lost") return "lost";
    if (source.kind === "missing") return { code: "PHOTO", detail: "photo-missing" };
    const problem = photoProblem(source.bytes, photo.kind, photo.sha256);
    if (problem) return { code: "PHOTO", detail: problem };
    for (let n = 0; n < 2; n += 1) {
      // No copy starts after the attempt expired, and none is waited for beyond that.
      const stored = await platform.storePublishedPhoto(photo.destination, source.bytes, PHOTO_TYPES[photo.kind], Math.min(left(job, LIMITS.store), attempt.expiresAt - now()));
      log({ event: "photo", publication_id: attempt.id, result: stored });
      if (stored === "stored" || stored === "exists") return null;
      if (stored === "refused") return { code: "PT409", detail: "expired" }; // the record is not open any more, or the athlete may not publish
      await pause(job);
    }
    return "lost";
  }

  /** From a recorded attempt to what is known of it. Safe to run again, and by two at once, for the same attempt. */
  async function finish(job: Job, attempt: Attempt): Promise<Reply> {
    let obstacle: Verdict | null = null;
    const problem = await copyPhoto(job, attempt);
    if (problem !== null && problem !== "lost") obstacle = problem;
    // When the copy is uncertain the commit is still worth asking for: the database looks whether it is there.
    if (obstacle === null) {
      for (let n = 0; n < 2; n += 1) {
        const answer = await platform.asPublisher("commit_publication", { p_publication_id: attempt.id, p_owner: job.owner }, left(job, LIMITS.commit));
        log({ event: "commit", publication_id: attempt.id, result: answer.kind, code: answer.kind === "refused" ? answer.code : null });
        if (answer.kind === "refused") obstacle = { code: answer.code, detail: answer.detail };
        if (answer.kind !== "lost") break;
        await pause(job); // then once more, with the same id: committing it twice changes nothing
      }
    }
    const status = await statusOf(job);
    log({ event: "outcome", publication_id: attempt.id, status: status?.kind ?? "not-asked", code: obstacle?.code ?? null, detail: obstacle?.detail ?? null });
    return replyFor(status, obstacle);
  }

  async function begin(job: Job): Promise<Reply> {
    const before = await statusOf(job);
    if (before?.kind === "pending") return finish(job, before.attempt);
    if (before?.kind !== "unknown") return replyFor(before);

    const begun = await platform.asAthlete(job.token, "begin_publication", { ...job.review }, left(job, LIMITS.begin));
    if (begun.kind === "ok") {
      const attempt = attemptOf(begun.value, job.owner, job.review);
      if (attempt) return finish(job, attempt);
      log({ event: "attempt-not-understood" });
      return UNKNOWN;
    }
    // It may have been recorded although nobody heard. A refusal says only that THIS request began nothing.
    const after = await statusOf(job);
    if (after?.kind === "pending" && begun.kind === "lost") return finish(job, after.attempt);
    if (begun.kind === "lost") return replyFor(after);
    return replyFor(after, begun.kind === "refused" ? { code: begun.code, detail: begun.detail } : { code: "SIGN_IN", detail: null });
  }

  async function run(token: string | null, body: unknown, work: (job: Job) => Promise<Reply>): Promise<Reply> {
    if (!token) return SIGNED_OUT;
    const review = reviewOf(body);
    if (review === null) return refused("REQUEST");
    const until = now() + limitMs;
    if (lookups >= MOST_LOOKUPS) return BUSY;
    lookups += 1;
    let who;
    try { who = await platform.user(token, Math.min(LIMITS.user, limitMs)); } finally { lookups -= 1; }
    if (who.kind !== "ok") return who.kind === "signed-out" ? SIGNED_OUT : UNKNOWN;
    const key = JSON.stringify([who.uid, review.p_draft_id, review.p_draft_revision, review.p_live_id, review.p_live_revision, review.p_hero_sha256]);
    // `check` never begins, so it may share the answer of a publish, and not the other way round.
    const same = working.get(key);
    if (same) return same;
    const own = perAccount.get(who.uid) ?? 0;
    if (jobs >= MOST_WORK || own >= MOST_PER_ACCOUNT) return BUSY;
    jobs += 1;
    perAccount.set(who.uid, own + 1);
    const job = work({ token, owner: who.uid, review, until });
    if (work === begin) working.set(key, job);
    try { return await job; } finally {
      if (work === begin) working.delete(key);
      jobs -= 1;
      const others = (perAccount.get(who.uid) ?? 1) - 1;
      if (others > 0) perAccount.set(who.uid, others); else perAccount.delete(who.uid);
    }
  }

  return {
    /** The athlete pressed Publish. */
    publish: (token: string | null, body: unknown) => run(token, body, begin),
    /** What became of it. Finishes an attempt that is still open, and never begins one. */
    check: (token: string | null, body: unknown) => run(token, body, async (job) => {
      const status = await statusOf(job);
      return status?.kind === "pending" ? finish(job, status.attempt) : replyFor(status);
    }),
  };
}
