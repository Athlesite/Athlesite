// FROZEN REFERENCE, TEST-ONLY (B2-S2). The S1 identity observer exactly as reviewed (src/lib/draft-identity.ts at
// 8d5147c, unchanged through 27f6606), below this header byte for byte. Imported ONLY by
// draft-identity.differential.test.ts, which drives it and the B2-S2 observer through the same adversarial sequences.
// Never import it from application code, and never edit it: it is the yardstick, not an implementation.

/**
 * The one record, for an editor, of who is signed in in this browser.
 *
 * NOT CONNECTED. Used by draft-editor.ts only.
 *
 * Every layer checks the sign-in before it acts: the draft session before a save or a
 * read-back, a create before it sends, the editor before it shows a draft. Each used to
 * keep what it found to itself, and threw it away when its own operation was no longer
 * current. A check is evidence about the BROWSER, though, not about the operation that
 * made it: a superseded load, a late recheck or a disposed autosave that finds another
 * account has found that the account changed. So every check goes through here first.
 *
 *   - Every sign-in check made through `backend`, and every sign-in report, is an
 *     observation. Checks are numbered when they are ISSUED; when a check actually looks at
 *     the browser is not known, only that it is after it was issued and before it answers.
 *
 * Rules (see docs/proposals/editor-identity.md):
 * - An answer naming anyone but the reported account, or nobody, is put in force at once
 *   (fail closed), even if it is already in force: from then on no check issued before that
 *   answer came in can restore.
 * - An answer naming the reported account restores it only if the check was issued after
 *   every answer that said otherwise had come in.
 * - An "away" answer from a check issued before the reported account was last confirmed may
 *   be old news: one fresh check settles it. A settling check made too old by a newer away
 *   answer is replaced, so recovery is never stranded.
 * - A report is the browser's STORED session (auth-js reads it from storage, or relays another
 *   tab's snapshot), never an Auth server answer. A change of the reported account, made while
 *   an account is in force and is the reported one, is put in force: it hides, drops the old
 *   account's work (founder decision 3) and loads afresh. Made in any other state (after a
 *   sign-out, an unverified report, a check that disagreed), it hides and drops nothing; one
 *   settling check shows the account, and drops other accounts' work, only if the Auth server
 *   finds it (B2 report trust: kept work is never shown on a report alone).
 * - A REPEATED report of the same account is no proof against a check that found another (the
 *   library may not have seen the switch yet): it asks for one fresh check, which restores the
 *   account if it finds it.
 * - A check that cannot be made (offline, no answer) is no observation. It neither hides
 *   nor confirms.
 * - A request whose access token the Data API refuses is an answer of "nobody" for the
 *   check that token came from.
 * - A check that could not be completed, while the browser's own stored session names an
 *   account other than the reported one, hides (that session is evidence of a switch); it
 *   never confirms, and starts no settling check (which would fail the same way).
 * - Every request made with a checked token carries a withdrawal signal of that check. It is
 *   withdrawn from the start if the check's answer is not the account in force and reported
 *   (a stale answer included), and at the moment anyone but the reported account is observed
 *   or the reported account changes. A request still waiting to leave (the library waits for
 *   its token first) then never leaves, from any operation, current, superseded or disposed.
 *   One already sent is not waited for; its outcome is unknown, as with any lost answer.
 * - The observation is applied before the caller sees the answer, so nothing acting on
 *   the answer can run ahead of it.
 * So a stale check can never reopen a hidden draft, while any check, superseded or not,
 * that finds another account hides it at once.
 *
 * B1: a CURRENT sighting of an account (a report made while the reported account was settled, or an
 * Auth-server answer to a check issued after the reported account was last confirmed) is also passed to `onAccountSeen`, before the change
 * is applied, so the editor can drop every OTHER account's private data. Hiding needs any evidence;
 * dropping needs a current Auth server answer, or a report of a change away from a settled account (the
 * browser's session store now names another account; isolation first), so a stale check or an unverified
 * stored session never destroys work, and kept work is never shown on a report alone.
 *
 * What it cannot do: notice a switch before something looks. Between the browser changing
 * account and the next check or report there is always a window, as long as one round trip
 * of a check. No check is made on a timer; the editor checks when it loads, saves, creates,
 * rechecks, and when the tab is shown again (`verify`).
 */

import { anyOf, lateUserOf, storedUserOf, type BackendResponse, type DraftBackend } from "@/lib/draft-client";
import { isUserId, parseDraftRead, parseReportId, parseSaveAnswer, refusesToken } from "@/lib/draft-boundary";
import { forgetOthers, type Creations } from "@/lib/draft-create";

/** What one editor hears from the tab's shared observer. */
export type IdentityListener = {
  onChange(next: string | null, before: string | null | undefined): void;
  /** Drops other accounts' data WITHOUT telling anyone yet; true if anything was dropped. */
  onAccountSeen(userId: string): boolean;
  /** Called after EVERY editor has dropped, for those that did: now they may show it. */
  afterSeen(): void;
  /** A deliberate sign-out was confirmed, step 1 of 2: hide at once, show and accept nothing, say nothing (B2 review). */
  onSignOutGate(): void;
  /** Step 2, once EVERY editor is gated: drop every account's private editing data, telling nobody yet. */
  onSignOut(): void;
  /** Step 3, once EVERY editor has dropped: show it. A report made in reply finds nothing left anywhere. */
  afterSignOut(): void;
  /** Sends what is waiting for `owner` (a retry if sending had stopped). */
  flushFor(owner: string): Promise<void>;
  /** What this editor would leave behind for `owner` NOW, synchronously. */
  leftBehind(owner: string): "clean" | "unsaved" | "unconfirmed";
  /** Whether the tab has saves unsettled for `owner` changed: say so on screen (B2 review 10). */
  onWritesChanged?(owner: string): void;
};

/**
 * ONE observer per tab, shared by every editor in it (B1 review). A check is evidence about the BROWSER,
 * so a check started by an editor that has since stopped (a remount) still counts for the editor that
 * replaced it; and a transition is applied once, to the one record, before any editor is told, so no
 * editor can still act on the account before while another is being told. Keyed by the tab's create
 * records, so tests with their own stand-in world get their own. ONE backend per scope: an editor with a
 * different backend while others are live would split the tab's identity and its cleanup (B2 review 5), so it
 * is refused (fail closed), for the life of the scope.
 */
type Shared = { observer: IdentityObserver; listeners: Set<IdentityListener>; inner: DraftBackend; auth: object | undefined };
const shared = new WeakMap<object, Shared>();
/**
 * `auth`: the tab's one sign-in source. As with the backend, an editor with a different one is refused (B2 review 10:
 * two sources let one editor's stale report pass its own gate while the shared record followed the other).
 */
export function sharedIdentity(
  key: object,
  inner: DraftBackend,
  auth?: object
): {
  observer: IdentityObserver;
  listen(listener: IdentityListener): () => void;
  signOutConfirmed(): void;
  prepareSignOut(owner: string): Promise<"clean" | "unsaved" | "unconfirmed">;
  /** The tab's answer for `owner` NOW, synchronously, with no flush. */
  leftNow(owner: string): "clean" | "unsaved" | "unconfirmed";
} {
  let entry = shared.get(key);
  // Never replaced, even after every editor stopped: a check started by a stopped editor may still answer, and its
  // answer must reach whatever editor comes next (B2 review 6).
  if (entry && entry.inner !== inner) throw new Error("every draft editor of a tab must use the same backend");
  if (entry && auth !== undefined) {
    if (entry.auth === undefined) entry.auth = auth;
    else if (entry.auth !== auth) throw new Error("every draft editor of a tab must use the same sign-in source");
  }
  if (!entry) {
    const listeners = new Set<IdentityListener>();
    const observer = createIdentityObserver(
      inner,
      (next, before) => { for (const l of [...listeners]) l.onChange(next, before); },
      // Two steps, so no editor's screen update can run while another editor still holds the account
      // before (B1 review): every editor drops first, then the ones that changed are shown.
      (userId) => {
        // The tab's create records belong to the tab, not to an editor: dropped here, whether or not any
        // editor is still listening (B1 review 4: an editor stopped mid-transition used to skip it).
        forgetOthers(key as Creations, userId);
        observer.forgetWritesBut(userId);
        const changed = [...listeners].filter((l) => l.onAccountSeen(userId));
        for (const l of changed) l.afterSeen();
      },
      (owner) => {
        for (const l of [...listeners]) l.onWritesChanged?.(owner);
      }
    );
    shared.set(key, (entry = { observer, listeners, inner, auth }));
  }
  const { observer, listeners } = entry;
  return {
    observer,
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /**
     * Founder decision 1 (B2): a deliberate sign-out, confirmed by the athlete, clears the tab's private
     * editing data for EVERY account: every editor's drafts and edits, and the tab's create records. Requests
     * not yet sent are withdrawn; one already sent cannot be taken back, and nothing will show its answer.
     */
    signOutConfirmed() {
      const all = [...listeners];
      // Every editor hides first, so none can still be shown, report work or take input while another is told.
      for (const l of all) l.onSignOutGate();
      observer.withdraw();
      forgetOthers(key as Creations, null);
      observer.forgetWritesBut(null);
      for (const l of all) l.onSignOut();
      // Only now is anything shown: a reaction (a report of A in reply, say) can no longer reach an editor that
      // still holds private data (B2 review 3).
      for (const l of all) l.afterSignOut();
    },
    /**
     * The whole tab's answer for `owner` (B2 review: one editor answering "clean" for itself let a confirmed
     * sign-out discard another editor's work). The worst answer wins: unconfirmed, then unsaved, then clean.
     */
    async prepareSignOut(owner) {
      await Promise.all([...listeners].map((l) => l.flushFor(owner)));
      return leftNow(owner);
    },
    leftNow,
  };
  function leftNow(owner: string): "clean" | "unsaved" | "unconfirmed" {
    // Decided in one synchronous pass AFTER every flush, so nothing typed or sent meanwhile in any editor can
    // be missed (B2 review 2: an earlier per-editor answer could be stale by the time the last one came).
    const answers = [...listeners].map((l) => l.leftBehind(owner));
    // The tab's create record: a request out, or an outcome unknown, may yet be stored; input kept on record
    // (for instance after its editor stopped) is not stored (B2 review 2).
    const record = (key as Creations).get(owner);
    if (answers.includes("unconfirmed") || record?.running || record?.unconfirmed === true || observer.writesUnsettled(owner)) {
      return "unconfirmed";
    }
    if (answers.includes("unsaved") || (record !== undefined && Object.keys(record.entered).length > 0)) return "unsaved";
    return "clean";
  }
}

export type IdentityObserver = {
  /** The backend to use everywhere. Its sign-in checks are observations. */
  backend: DraftBackend;
  /** A sign-in report from the auth library. */
  reported(userId: string | null): void;
  /** The account the latest observation found; undefined before any. */
  who(): string | null | undefined;
  /** True while a sighting's cleanup is queued: nothing private may be shown or accepted (B2 review 12). */
  cleanupPending(): boolean;
  /** Counts withdrawals. Something read while it changed may be another account's, or cut off. */
  withdrawals(): number;
  /** One fresh check. Never throws. */
  verify(): Promise<void>;
  /**
   * Marks that something outside the editors' own checks happened (a report, the athlete's recheck, the tab
   * shown again). Every editor sharing this observer can tell by comparing `outsideCount` (B1 review 8).
   */
  markOutside(): void;
  outsideCount(): number;
  /** Withdraws every request not yet sent (a deliberate sign-out). */
  withdraw(): void;
  /**
   * A save for `owner` is out, or ended with no answer and no read has looked since (B2 review 8): kept here, for
   * the tab, so a reload that drops the session tracking it cannot make the sign-out check answer "clean".
   */
  writesUnsettled(owner: string): boolean;
  /**
   * Lets go of every other account's saves, unknown or still out (a verified switch; with null, a confirmed sign-out).
   * A save still out is retired: when it ends, it changes nothing here (B2 review 10).
   */
  forgetWritesBut(keep: string | null): void;
  /** The account the auth library last reported, shared by every editor of the tab (B2 review 10). */
  reportedNow(): string | null | undefined;
  /**
   * Changes whenever the account in force or the reported account changes, or a sign-out is confirmed. Something
   * decided at one generation (a sign-out check, say) is out of date at another (B2 review 10).
   */
  generation(): number;
};

export function createIdentityObserver(
  inner: DraftBackend,
  /** Called when the account in force changes, before the caller of the check goes on. */
  onChange: (next: string | null, before: string | null | undefined) => void,
  /**
   * Called, BEFORE `onChange` (so whatever `onChange` sets off, a report in reply included, starts from a
   * state that already holds nothing of another account), for every CURRENT sighting of an account: a report from the
   * auth library of a change away from a settled account (the stored session, not the Auth server: see `reported`),
   * or a check the Auth server answered that was issued after the reported account was last confirmed (so not old
   * news). Never for "nobody", never for an unverified stored session, never
   * for a check that may be old news. The editor uses it to drop every OTHER account's private data
   * (account isolation outranks keeping unsaved edits; docs/proposals/editor-identity.md, B1).
   */
  onAccountSeen: (userId: string) => void = () => undefined,
  /** Called when whether `owner` has saves unsettled (`writesUnsettled`) changes, so every editor can say so (B2 review 10). */
  onWritesChanged: (owner: string) => void = () => undefined
): IdentityObserver {
  /**
   * Telling listeners is queued (B1 review 3). A transition updates the record first, then its notices
   * (a sighting, then the change) are delivered in order, each to every listener. A transition set off by a
   * listener (a report in reply, say) updates the record at once, so the newest word always wins, and its
   * notices are delivered after the ones already queued: no listener can be left on an older one.
   */
  const notices: (() => void)[] = [];
  let depth = 0;
  let delivering = false;
  function transition(apply: () => void) {
    depth += 1;
    try {
      apply();
    } finally {
      depth -= 1;
    }
    if (depth > 0 || delivering) return;
    delivering = true;
    try {
      while (notices.length > 0) notices.shift()!();
    } finally {
      delivering = false;
    }
  }
  /**
   * Sightings queued but not yet delivered: every other account's data is still held somewhere until they are. While any
   * is, the record is not "settled" (a report then cannot act on it alone) and no editor shows anything private (B2
   * review 12: a report made in reply, between a report of B and B's queued cleanup, reopened A's retained draft).
   */
  let sightingsQueued = 0;
  const seeAccount = (userId: string) => {
    sightingsQueued += 1;
    notices.push(() => {
      // Counted down as its cleanup begins: the cleanup itself tells no screen until every editor has dropped.
      sightingsQueued -= 1;
      onAccountSeen(userId);
    });
  };
  /** Settling answers may ask for this many more in a row before something else must happen (B1 review 5). */
  const SETTLE_CHAIN_LIMIT = 3;
  /** Checks and reports issued so far. A check's number is this count when it was issued. */
  let clock = 0;
  const issuedNow = () => clock;
  const issue = () => (clock += 1);
  let current: string | null | undefined;
  /** The account the auth library last reported. */
  let reportedWho: string | null | undefined;
  /** The count when the latest answer naming anyone but the reported account came in. */
  let awayAt = 0;
  /** The check whose answer set `awayAt`, if that answer was newer than every answer before it; else -1. */
  let awayFrom = -1;
  /** The count when the reported account was last put (back) in force. */
  let trustedAt = 0;

  /** Outside events so far (see `markOutside`). */
  let outside = 0;
  /** Counts withdrawals. A check's token may be used only within the count it answered in. */
  let withdrawals = 0;
  /**
   * Saves out now, by account, one token each. Retiring an account (`forgetWritesBut`) drops its set: a retired
   * save's end then finds its token gone and changes nothing (B2 review 10: it used to put its unknown outcome back).
   */
  const writesOut = new Map<string, Set<object>>();
  /**
   * Saves that ended with no answer, by account: the draft and the revision each was made against, and when it was
   * recorded (`at`). Such a save can still be stored until the draft is seen past that revision (or gone), whatever a
   * read at that revision says (B2 review 9: a read of the old revision used to clear it, though the write could
   * still land).
   */
  const writesUnknown = new Map<string, { draftId: unknown; expected: number; at: number }[]>();
  /** Counts unknown outcomes recorded. A look that began at count n says nothing of an outcome recorded after n. */
  let unknownCount = 0;
  const unsettled = (owner: string) => writesOut.has(owner) || writesUnknown.has(owner);
  /**
   * Makes a change to `owner`'s saves, and tells the editors if whether it has any unsettled changed. The notice waits
   * behind a transition being applied or delivered (B2 review 11: a screen update made in the middle of one could set
   * off a report before every editor had dropped the account before).
   */
  function changingWrites(owner: string, change: () => void) {
    const before = unsettled(owner);
    change();
    if (unsettled(owner) === before) return;
    if (depth > 0 || delivering) notices.push(() => onWritesChanged(owner));
    else onWritesChanged(owner);
  }
  /**
   * What a READ says is stored, if it can be used as evidence (B2 reviews 10 to 13, now draft-boundary.ts
   * `parseDraftRead`): no draft (null), a draft with its id and revision, or nothing usable (undefined).
   */
  function readOf(answer: BackendResponse, columns: string): { draftId: string; revision: number } | null | undefined {
    // Only a row holding every column the read asked for is evidence (B2-S1 review 6), as for `fetchDraft`.
    const read = parseDraftRead(answer, columns);
    if (read.kind === "none") return null;
    return read.kind === "row" ? { draftId: read.draftId, revision: read.revision } : undefined;
  }
  /**
   * Something stored for `owner` was seen by a look that began at unknown-outcome count `began`: unknown saves it rules
   * out (they can no longer be stored) are let go. The same draft past a save's revision rules it out whenever the look
   * began (revisions only go up). No draft, or another one, rules out only saves already unknown when the look began:
   * a save recorded since may be to a draft made after the look (B2 review 10: an old empty read used to clear it).
   */
  function sawStored(owner: string, row: { draftId: string; revision: number } | null | undefined, began: number) {
    if (row === undefined) return;
    changingWrites(owner, () => {
      const unknown = writesUnknown.get(owner);
      if (!unknown) return;
      const left = unknown.filter((w) =>
        row !== null && row.draftId === w.draftId ? !(row.revision > w.expected) : w.at > began
      );
      if (left.length > 0) writesUnknown.set(owner, left);
      else writesUnknown.delete(owner);
    });
  }
  /** Checks with a request in flight, to be withdrawn at once. Only those: nothing accumulates. */
  const inFlight = new Set<AbortController>();
  function withdrawAll() {
    withdrawals += 1;
    for (const controller of inFlight) controller.abort();
    inFlight.clear();
  }

  /** See `generation`. */
  let generations = 0;
  /** `restoring`: back to the reported account, which withdraws nothing. */
  function put(next: string | null, restoring = false) {
    const before = current;
    current = next;
    if (before !== next) generations += 1;
    if (next === reportedWho) trustedAt = issuedNow();
    if (before !== next && before !== undefined && !restoring) withdrawAll();
    if (before !== next) notices.push(() => onChange(next, before));
  }

  /** `refused`: the Data API refused this check's token. That is a fact, not old news: no settling check. */
  function checked(number: number, found: string | null, refused = false) {
    transition(() => apply(number, found, refused));
  }

  function apply(number: number, found: string | null, refused: boolean) {
    // Any answer that is not a settling check's own is something else happening: the settling budget starts
    // afresh (B1 review 6: a confirming answer used to return before it could reset it).
    if (!settlers.has(number)) settleChain = 0;
    if (found === reportedWho) {
      // Back to the reported account only on a check issued after every answer that said
      // otherwise had come in. Anything older could have looked before them.
      if (number <= awayAt) {
        // Too old to restore, but the reported account is not in force: one fresh check settles it, so recovery is
        // never stranded by a newer answer that only outran this one (B2 review 10: a settling check's "nobody"
        // overtook a later confirmation, and nothing followed).
        if (current !== reportedWho) settleAgain(number);
        return;
      }
      if (found !== null && !refused) seeAccount(found);
      if (found !== current) put(found, true);
      else trustedAt = issuedNow();
      return;
    }
    // Decided before this answer moves `trustedAt`: a check issued after the reported account was last
    // confirmed is current evidence, not old news.
    // Newer than every other answer already in, away answers included (B2 review 3: a B answer older than a
    // "nobody" answer that already came in used to count as current, and drop the owner's work).
    // (Its own earlier hint, an unverified stored session before its late verified answer, does not count.)
    const fresh = number > trustedAt && (number > awayAt || awayFrom === number);
    // Anyone else, or nobody: in force at once (fail closed), even if already in force, so a
    // check issued before this answer can no longer restore.
    if (found !== null && !refused && fresh) seeAccount(found);
    // The exception for its own hint holds only if that hint was itself newer than every answer already in: a
    // hint that came after a newer answer (a timeout after a newer "nobody") carries no ordering (B2 review 7).
    awayFrom = number > awayAt || awayFrom === number ? number : -1;
    awayAt = issuedNow();
    put(found);
    // Issued before the reported account was last confirmed, it may be old news: a fresh check settles it
    // (a settling check's own answer included: the account was confirmed after it was issued, which only
    // something outside the settling can do). And an answer from any OTHER check while a settling check is
    // out makes that one too old to restore: one more follows it. A settling check's own current answer is
    // the newest word and asks for nothing, on time or late (B1 review 4).
    const oldNews = !refused && number <= trustedAt;
    // Any answer other than the settling check's own (a late one from an older settling check included) makes
    // the one out too old to restore: one more follows it (B1 review 5).
    const outran = settleRunning && number !== runningSettle;
    if (oldNews || outran) settleAgain(number);
  }

  /**
   * One more settling check, asked for by the answer of check `number`. Settling answers asking for more settling, with
   * nothing else happening, stop after a few: a report, any other check, the tab being shown again (`verify`) or an
   * editor's own operation starts afresh.
   */
  function settleAgain(number: number) {
    const fromSettler = settlers.has(number);
    if (!fromSettler || settleChain < SETTLE_CHAIN_LIMIT) {
      if (fromSettler) settleChain += 1;
      settle();
    }
  }

  async function check(number: number) {
    let found: Awaited<ReturnType<DraftBackend["signIn"]>>;
    try {
      found = await inner.signIn();
    } catch (failure) {
      const stored = storedUserOf(failure);
      // The Auth server could not be asked, but the browser's own stored session was read: it names the
      // reported account (offline editing goes on: no observation) or another one (unverified, but enough
      // to hide; never to restore or to drop anything).
      // No account could be established at all (the session itself could not be read): fail closed, as
      // nobody, without a settling check; a later check that works restores (B1 review).
      if (stored === undefined) tell(number, null, true);
      else if (stored !== reportedWho) tell(number, stored, true);
      // The Auth server may still answer after the deadline: that answer counts when it comes.
      const late = lateUserOf(failure);
      if (late) {
        void late
          .then((who) => {
            if (who === undefined) return;
            // A late success naming no account hides and drops nothing (B2 review 12).
            if (who !== null && !isUserId(who)) tell(number, null, true);
            else tell(number, who, false);
          })
          .finally(() => settlers.delete(number));
      }
      throw failure;
    }
    // Taken before the answer is applied: whatever `onChange` does in reply (a report, say)
    // counts as after it.
    const answeredIn = withdrawals;
    // An Auth success that names no account (B2 review 12: an empty user object) is no account: it hides and drops
    // nothing, as a check that could not be made, and the caller hears it as one.
    if (found && !isUserId(found.userId)) {
      tell(number, null, true);
      throw new Error("the sign-in check named no account");
    }
    tell(number, found ? found.userId : null, false);
    if (!found) return found;
    // This token may be used while its account is the one in force and reported, and nothing
    // has been withdrawn since the check answered (its own answer withdrawing nothing).
    const usable = () => withdrawals === answeredIn && found.userId === current && current === reportedWho;
    // Its own answer may have withdrawn (an away answer): then it is not usable either way.
    const own = new AbortController();
    let pending = 0;
    const send = async (make: (signal: AbortSignal) => Promise<BackendResponse>, signal?: AbortSignal) => {
      if (!usable()) own.abort();
      if (!own.signal.aborted) inFlight.add(own);
      pending += 1;
      try {
        const answer = await make(signal ? anyOf(signal, own.signal) : own.signal);
        // A refused token, coded or not (B2 review 14: PostgREST can answer 401 with a plain-text body and no code). A
        // save stays unknown unless a code proves it was refused before running (`parseSaveAnswer`).
        if (refusesToken(answer)) tell(number, null, true);
        return answer;
      } finally {
        pending -= 1;
        if (pending === 0) inFlight.delete(own);
      }
    };
    return {
      ...found,
      rpc: (name: string, args?: Record<string, unknown>, signal?: AbortSignal) =>
        name === "save_profile_draft"
          ? write(found.userId, args, () => send((s) => found.rpc(name, args, s), signal))
          : send((s) => found.rpc(name, args, s), signal),
      draftRow: async (columns: string, signal?: AbortSignal) => {
        const began = unknownCount;
        const answer = await send((s) => found.draftRow(columns, s), signal);
        // Only a row past an unknown save's revision, another draft, or no draft at all rules it out.
        sawStored(found.userId, readOf(answer, columns), began);
        return answer;
      },
    };
  }

  async function write(owner: string, args: Record<string, unknown> | undefined, make: () => Promise<BackendResponse>): Promise<BackendResponse> {
    const token = {};
    changingWrites(owner, () => {
      const out = writesOut.get(owner) ?? new Set<object>();
      out.add(token);
      writesOut.set(owner, out);
    });
    const began = unknownCount;
    let answered = false;
    try {
      const answer = await make();
      // As the session classifies it (one rule for both, B2 review 11, now draft-boundary.ts `parseSaveAnswer`): its own
      // draft at the next revision, a conflict or a refusal made before anything was written is an answer; anything else
      // may have been stored.
      const verdict = parseSaveAnswer({ draftId: args?.p_draft_id, expectedRevision: args?.p_expected_revision }, answer);
      answered = verdict.kind !== "unknown";
      if (verdict.kind === "saved") sawStored(owner, { draftId: verdict.draftId, revision: verdict.revision }, began);
      return answer;
    } finally {
      changingWrites(owner, () => {
        const out = writesOut.get(owner);
        // Retired meanwhile (a verified switch, a confirmed sign-out): its end records nothing (B2 review 10).
        if (!out?.has(token)) return;
        out.delete(token);
        if (out.size === 0) writesOut.delete(owner);
        const expected = args?.p_expected_revision;
        if (!answered) {
          const unknown = writesUnknown.get(owner) ?? [];
          // A save with no revision to go by is never ruled out by a revision: only a draft gone or replaced.
          unknown.push({ draftId: args?.p_draft_id, expected: typeof expected === "number" ? expected : Infinity, at: (unknownCount += 1) });
          writesUnknown.set(owner, unknown);
        }
      });
    }
  }

  const backend: DraftBackend = {
    signIn: () => check(issue()),
  };

  const tell = checked;

  /**
   * Settling: at most ONE settling check out at a time (B1 reviews 3 and 4). Asked for while one is out, one
   * more runs after it, and only if the record still disagrees with the report then. Settling checks' numbers
   * are kept, so their answers are known for what they are even when they arrive late, after a time-out.
   * Bounded: a new settling check is only ever asked for by an answer from another check or a report, or by an
   * answer that a later confirmation made old news, and each request runs at most one check.
   */
  const settlers = new Set<number>();
  let runningSettle: number | null = null;
  /** Consecutive settling checks asked for only by settling answers. */
  let settleChain = 0;
  let settleRunning = false;
  let settleWanted = false;
  function settle() {
    settleWanted = true;
    if (settleRunning) return;
    settleRunning = true;
    settleWanted = false;
    const number = issue();
    settlers.add(number);
    runningSettle = number;
    void check(number)
      .then(() => settlers.delete(number))
      .catch((failure: unknown) => {
        // Not knowing changes nothing; what is hidden stays hidden. A late Auth answer may still come: its
        // number is kept until then, so it is known for a settling answer (B2 review: kept for ever before).
        if (!lateUserOf(failure)) settlers.delete(number);
      })
      .finally(() => {
        settleRunning = false;
        runningSettle = null;
        const again = settleWanted;
        settleWanted = false;
        if (again && current !== reportedWho) settle();
      });
  }

  async function verify() {
    settleChain = 0;
    try {
      await backend.signIn();
    } catch {
      // Not knowing changes nothing.
    }
  }

  return {
    backend,
    reported(reportedId) {
      issue();
      settleChain = 0;
      // A report naming no valid account (a malformed session) names nobody: it hides and drops nothing, like an
      // unexpected session end (B2 review 13: a non-UUID id counted as another account, and dropped the owner's work).
      const userId = parseReportId(reportedId);
      if (userId === null) {
        // Every report of nobody, a repeated one included, is news no older check can outrank (B2 review 13: a check
        // that captured B before a repeated sign-out report could still count as current and drop A's kept work).
        awayAt = issuedNow();
        awayFrom = -1;
      }
      // A report of the same account again is no proof against a check that found another
      // (the library may not have seen the switch yet). It asks for one fresh check, which
      // restores the account if it finds it.
      if (userId === reportedWho && current !== undefined) {
        if (current !== userId) settle();
        return;
      }
      // A report is the browser's stored session (auth-js reads it from storage, or relays another tab's), never
      // an Auth server answer (B2 report trust). While an account is in force and is the reported one, every
      // other account's work has already been dropped, so a report of another account can only hide, drop and
      // load afresh (founder decision 3: isolation first). Otherwise (after a sign-out, an unverified report, or
      // a check that disagreed), work may be kept for the account now reported: nothing is shown, and nothing of
      // anyone is dropped, until a check the Auth server answers finds that account. Its restore is the sighting.
      // Not while a sighting's cleanup is still queued: until it runs, another account's data may still be held.
      const settledOnReported = current !== undefined && current !== null && current === reportedWho && sightingsQueued === 0;
      if (userId !== null && current !== undefined && !settledOnReported) {
        transition(() => {
          reportedWho = userId;
          generations += 1;
          // Only a check issued after this report may restore (B2 review 10: a check issued before a sign-out,
          // answering after an unverified report of the same account, reopened its kept work).
          awayAt = issuedNow();
          awayFrom = -1;
          put(null);
        });
        settle();
        return;
      }
      transition(() => {
        if (userId !== null) seeAccount(userId);
        if (reportedWho !== userId) generations += 1;
        reportedWho = userId;
        put(userId);
      });
    },
    who: () => current,
    cleanupPending: () => sightingsQueued > 0,
    withdrawals: () => withdrawals,
    verify,
    markOutside: () => void (outside += 1),
    withdraw: () => {
      withdrawAll();
      // A confirmed sign-out: no check issued before it may restore anything (B2 review 10).
      awayAt = issuedNow();
      awayFrom = -1;
      generations += 1;
    },
    outsideCount: () => outside,
    writesUnsettled: unsettled,
    forgetWritesBut: (keep) => {
      // Silently (B2 review 11): this runs while editors are dropping an account, or signing out, and a screen update
      // from here could set off a report before every editor has dropped. Each editor is shown afterwards anyway.
      for (const owner of [...writesUnknown.keys(), ...writesOut.keys()]) {
        if (owner === keep) continue;
        writesUnknown.delete(owner);
        writesOut.delete(owner);
      }
    },
    reportedNow: () => reportedWho,
    generation: () => generations,
  };
}
