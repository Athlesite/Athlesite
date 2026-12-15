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
 * - A change of the reported account is put in force. A REPEATED report of the same account
 *   is no proof against a check that found another (the library may not have seen the switch
 *   yet): it asks for one fresh check, which restores the account if it finds it.
 * - A check that cannot be made (offline, no answer) is no observation. It neither hides
 *   nor confirms.
 * - A request whose access token the Data API refuses is an answer of "nobody" for the
 *   check that token came from.
 * - Every request made with a checked token carries a withdrawal signal that fires when
 *   anyone but the reported account is observed, or the reported account changes. A request
 *   still waiting to leave (the library waits for its token first) then never leaves, from
 *   any operation, current, superseded or disposed. One already sent is not waited for, and
 *   its outcome is unknown, as with any lost answer.
 * - The observation is applied before the caller sees the answer, so nothing acting on
 *   the answer can run ahead of it.
 * So a stale check can never reopen a hidden draft, while any check, superseded or not,
 * that finds another account hides it at once.
 *
 * What it cannot do: notice a switch before something looks. Between the browser changing
 * account and the next check or report there is always a window, as long as one round trip
 * of a check. No check is made on a timer; the editor checks when it loads, saves, creates,
 * rechecks, and when the tab is shown again (`verify`).
 */

import { anyOf, isRejectedToken, type BackendResponse, type DraftBackend } from "@/lib/draft-client";

export type IdentityObserver = {
  /** The backend to use everywhere. Its sign-in checks are observations. */
  backend: DraftBackend;
  /** A sign-in report from the auth library. */
  reported(userId: string | null): void;
  /** The account the latest observation found; undefined before any. */
  who(): string | null | undefined;
  /** One fresh check. Never throws. */
  verify(): Promise<void>;
};

export function createIdentityObserver(
  inner: DraftBackend,
  /** Called when the account in force changes, before the caller of the check goes on. */
  onChange: (next: string | null, before: string | null | undefined) => void
): IdentityObserver {
  /** Checks issued so far. A check's number is this count when it was issued. */
  let issued = 0;
  let current: string | null | undefined;
  /** The account the auth library last reported. */
  let reportedWho: string | null | undefined;
  /** The count when the latest answer naming anyone but the reported account came in. */
  let awayAt = 0;
  /** The count when the reported account was last put (back) in force. */
  let trustedAt = 0;
  /** The number of the fresh check out to settle an answer that may be old news. */
  let settlingNumber: number | null = null;

  /** Fires when what is in force stops being an account requests may be sent for. */
  let withdraw = new AbortController();

  /** `restoring`: back to the reported account, which withdraws nothing. */
  function put(next: string | null, restoring = false) {
    const before = current;
    current = next;
    if (next === reportedWho) trustedAt = issued;
    if (before !== next && before !== undefined && !restoring) {
      withdraw.abort();
      withdraw = new AbortController();
    }
    if (before !== next) onChange(next, before);
  }

  /** `refused`: the Data API refused this check's token. That is a fact, not old news: no settling check. */
  function checked(number: number, found: string | null, refused = false) {
    // The settling check has answered: whatever it says is the newest word.
    if (number === settlingNumber) settlingNumber = null;
    if (found === reportedWho) {
      // Back to the reported account only on a check issued after every answer that said
      // otherwise had come in. Anything older could have looked before them.
      if (number <= awayAt) return;
      if (found !== current) put(found, true);
      else trustedAt = issued;
      return;
    }
    // Anyone else, or nobody: in force at once (fail closed), even if already in force, so a
    // check issued before this answer can no longer restore.
    awayAt = issued;
    put(found);
    // Issued before the reported account was last confirmed, it may be old news: one fresh
    // check settles it. A settling check still out that this answer has made too old (it can
    // no longer restore) is replaced, whatever this answer was, so recovery is never stranded.
    const stale = settlingNumber !== null && settlingNumber <= awayAt;
    if (stale || (!refused && settlingNumber === null && number <= trustedAt)) settle();
  }

  async function check(number: number) {
    // A check that throws is no observation.
    const found = await inner.signIn();
    checked(number, found ? found.userId : null);
    if (!found) return found;
    const watch = async (response: Promise<BackendResponse>) => {
      const answer = await response;
      if (isRejectedToken(answer.error?.code ?? undefined)) checked(number, null, true);
      return answer;
    };
    // Taken when the request is made: an account seen after that withdraws it.
    const withdrawn = (signal?: AbortSignal) => (signal ? anyOf(signal, withdraw.signal) : withdraw.signal);
    return {
      ...found,
      rpc: (name: string, args?: Record<string, unknown>, signal?: AbortSignal) => watch(found.rpc(name, args, withdrawn(signal))),
      draftRow: (columns: string, signal?: AbortSignal) => watch(found.draftRow(columns, withdrawn(signal))),
    };
  }

  const backend: DraftBackend = {
    signIn: () => check((issued += 1)),
  };

  function settle() {
    const number = (issued += 1);
    settlingNumber = number;
    void check(number)
      .catch(() => {
        // Not knowing changes nothing; what is hidden stays hidden.
      })
      .finally(() => {
        if (settlingNumber === number) settlingNumber = null;
      });
  }

  async function verify() {
    try {
      await backend.signIn();
    } catch {
      // Not knowing changes nothing.
    }
  }

  return {
    backend,
    reported(userId) {
      issued += 1;
      // A report of the same account again is no proof against a check that found another
      // (the library may not have seen the switch yet). It asks for one fresh check, which
      // restores the account if it finds it.
      if (userId === reportedWho && current !== undefined) {
        if (current !== userId && (settlingNumber === null || settlingNumber <= awayAt)) settle();
        return;
      }
      reportedWho = userId;
      put(userId);
    },
    who: () => current,
    verify,
  };
}
