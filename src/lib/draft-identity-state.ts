/**
 * B2-S2: the tab's ONE account-transition state, and the pure rules that move it. Used by
 * draft-identity.ts only, which runs the effects (it tells editors, withdraws requests and starts settling checks).
 *
 * Every rule of the identity observer that decides what is in force lives here, as a pure function of the state and
 * one event. Nothing here waits, calls anyone or keeps a reference outside the state, so the rules can be checked
 * exhaustively (draft-identity-state.test.ts, and the model oracle in draft-identity.model.test.ts).
 *
 * ORDERING: ONE epoch (B2-S2). It replaces the observer's issue clock and its `awayAt` mark: every event that changes
 * what is in force, or that makes earlier answers stale, starts a new epoch. A check records the epoch it was ISSUED in
 * (`CheckStamp`), and its answer is CURRENT only if no epoch began since. An answer is evidence about the token the check
 * read when it was issued, so a late answer from an older check is never newer evidence, however late it comes.
 *
 *   - A current answer naming the reported account restores it (or confirms it again); a stale one never does.
 *   - Any other answer, or nobody, is put in force at once (fail closed) and starts a new epoch.
 *   - Only a CURRENT Auth answer drops other accounts' work (the sighting). Its own earlier unverified hint (a stored
 *     session read when the Auth server could not be asked) does not make a check's late answer stale (`ownNews`).
 *
 * One more mark remains, `confirmedIn`, for LIVENESS only (never safety): an answer that hides the reported account,
 * from a check issued before that account was last confirmed, may be old news, so one fresh check settles it.
 *
 * Deliberate differences from S1 (draft-identity.ts at 8d5147c), documented in docs/proposals/editor-identity.md, "B2-S2":
 *   D-a  a confirmation from a check issued before the latest epoch, arriving while its account is already in force, now
 *        changes nothing. S1 treated it as a new confirmation: it re-sighted the account (a redundant drop) and moved the
 *        confirmation mark, so a contrary answer from a check issued after the real latest confirmation counted as old
 *        news (hide, then one settling check, then drop) rather than as current evidence (hide and drop at once; a stale
 *        one asks for no extra check).
 *   D-b  (timing) the new state is committed BEFORE the effects run, so a synchronous abort listener sees the new
 *        generation during a confirmed sign-out where S1 showed the old one. No real listener reads it.
 */

/** A check's place in the order: the epoch it was issued in. One object per check; compared by identity. */
export type CheckStamp = { readonly issuedIn: number };

export type IdentityState = {
  /** The account the auth library last reported (the browser's stored session); undefined before any report. */
  readonly reported: string | null | undefined;
  /** The account the latest observation put in force; undefined before any. */
  readonly inForce: string | null | undefined;
  /** THE ordering counter: a new epoch begins with every event that makes earlier answers stale. */
  readonly epoch: number;
  /** The epoch in which the reported account was last put (back) in force: liveness only (see the module comment). */
  readonly confirmedIn: number;
  /** A check whose own away answer began the current epoch, while it was current: its later answer is not stale. */
  readonly ownNews: CheckStamp | null;
  /** Changes whenever the account in force or the reported account changes, or a sign-out is confirmed (tickets). */
  readonly generation: number;
  /** Counts withdrawals of the requests not yet sent. A checked token may be used only within the count it answered in. */
  readonly withdrawals: number;
};

/** What the observer must do, IN THIS ORDER, while the transition is being applied. */
export type IdentityEffect =
  /** A current sighting: drop every other account's private data (queued before the change it accompanies). */
  | { type: "sight"; userId: string }
  /** Abort every request still waiting to leave. */
  | { type: "withdraw" }
  /** The account in force changed: tell the editors (queued). */
  | { type: "change"; next: string | null; before: string | null | undefined }
  /** One fresh settling check (subject to the observer's settling budget). */
  | { type: "settle" };

export type Transition = { state: IdentityState; effects: IdentityEffect[] };

export function initialIdentityState(): IdentityState {
  return { reported: undefined, inForce: undefined, epoch: 0, confirmedIn: 0, ownNews: null, generation: 0, withdrawals: 0 };
}

/** A check issued now. */
export const issueCheck = (state: IdentityState): CheckStamp => ({ issuedIn: state.epoch });

/** Whether nothing that makes answers stale happened since `check` was issued. */
export const isCurrent = (state: IdentityState, check: CheckStamp) => check.issuedIn === state.epoch;

/** A mutable draft of the state for one transition, and the effects it emits in order. */
function begin(previous: IdentityState) {
  const s = { ...previous };
  const effects: IdentityEffect[] = [];
  /** A new epoch: every answer from a check issued before now is stale. */
  const newEpoch = () => {
    s.epoch += 1;
    s.ownNews = null;
  };
  /** `restoring`: back to the reported account, which withdraws nothing. */
  const put = (next: string | null, restoring = false) => {
    const before = s.inForce;
    s.inForce = next;
    if (before !== next) s.generation += 1;
    if (next === s.reported) {
      newEpoch();
      s.confirmedIn = s.epoch;
    }
    if (before !== next && before !== undefined && !restoring) {
      s.withdrawals += 1;
      effects.push({ type: "withdraw" });
    }
    if (before !== next) effects.push({ type: "change", next, before });
  };
  return { s, effects, newEpoch, put };
}

/**
 * An answer to `check`: `found` is the account the Auth server named (null: nobody). `refused`: not an Auth answer naming
 * an account but evidence of a switch or of a refused token (a stored session, a malformed success, a Data API refusal):
 * it hides like any other, but never drops anything and never asks for an old-news recheck. `othersSettling`: a settling
 * check other than this one is out, so this answer makes it too old to restore and one more must follow (B1 review 5).
 */
export function answered(
  previous: IdentityState,
  check: CheckStamp,
  found: string | null,
  refused: boolean,
  othersSettling: boolean
): Transition {
  const { s, effects, newEpoch, put } = begin(previous);
  const current = isCurrent(previous, check);
  if (found === s.reported) {
    if (!current) {
      // Too old to restore. If the reported account is not in force, one fresh check settles it, so recovery is never
      // stranded by a newer answer that only outran this one (B2 review 10). If it is in force, this changes nothing.
      if (s.inForce !== s.reported) effects.push({ type: "settle" });
      return { state: s, effects };
    }
    if (found !== null && !refused) effects.push({ type: "sight", userId: found });
    if (found !== s.inForce) put(found, true);
    else {
      newEpoch();
      s.confirmedIn = s.epoch;
    }
    return { state: s, effects };
  }
  // Newer than every other answer already in, or its own earlier hint the only thing since (B2 reviews 3 and 7).
  const fresh = current || previous.ownNews === check;
  // Anyone else, or nobody: in force at once (fail closed), even if already in force, so a check issued before this
  // answer can no longer restore.
  if (found !== null && !refused && fresh) effects.push({ type: "sight", userId: found });
  newEpoch();
  if (fresh) s.ownNews = check;
  put(found);
  // Issued before the reported account was last confirmed, it may be old news: a fresh check settles it. And any
  // answer other than a settling check's own makes the one out too old to restore: one more follows it.
  const oldNews = !refused && check.issuedIn < previous.confirmedIn;
  if (oldNews || othersSettling) effects.push({ type: "settle" });
  return { state: s, effects };
}

/**
 * A sign-in report from the auth library, already parsed (`parseReportId`: anything but a valid account id is null).
 * `cleanupPending`: a sighting's cleanup is still queued, so the record is not settled (B2 review 12).
 * `settleAfter`: start one settling check AFTER the transition's notices are delivered. `repeated`: the same account
 * again; nothing is put in force, so there is nothing to apply or deliver (only the epoch, for a report of nobody).
 */
export function reportedAs(
  previous: IdentityState,
  userId: string | null,
  cleanupPending: boolean
): Transition & { settleAfter: boolean; repeated: boolean } {
  const { s, effects, newEpoch, put } = begin(previous);
  // Every report of nobody, a repeated one included, is news no older check can outrank (B2 review 13).
  if (userId === null) newEpoch();
  // A report of the same account again is no proof against a check that found another (the library may not have seen
  // the switch yet). It asks for one fresh check, which restores the account if it finds it.
  if (userId === s.reported && s.inForce !== undefined) {
    return { state: s, effects, settleAfter: s.inForce !== userId, repeated: true };
  }
  // A report is the browser's stored session, never an Auth server answer (B2 report trust). Only a change away from a
  // SETTLED account is put in force at once (founder decision 3): everything else hides, drops nothing, and lets one
  // settling check decide.
  const settledOnReported = s.inForce !== undefined && s.inForce !== null && s.inForce === s.reported && !cleanupPending;
  if (userId !== null && s.inForce !== undefined && !settledOnReported) {
    s.reported = userId;
    s.generation += 1;
    // Only a check issued after this report may restore (B2 review 10).
    newEpoch();
    put(null);
    return { state: s, effects, settleAfter: true, repeated: false };
  }
  if (userId !== null) effects.push({ type: "sight", userId });
  if (s.reported !== userId) s.generation += 1;
  s.reported = userId;
  put(userId);
  return { state: s, effects, settleAfter: false, repeated: false };
}

/** A confirmed sign-out: every request not yet sent is withdrawn, and no check issued before it may restore anything. */
export function signedOut(previous: IdentityState): Transition {
  const { s, effects, newEpoch } = begin(previous);
  s.withdrawals += 1;
  effects.push({ type: "withdraw" });
  newEpoch();
  s.generation += 1;
  return { state: s, effects };
}
