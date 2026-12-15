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
 *   - A report, or a check issued after the account in force last changed, is put in force,
 *     whichever account it names: it looked later than whatever caused that change.
 *   - A check issued BEFORE the last change may have looked before it, or after: that cannot
 *     be told. It is never allowed to RESTORE: an answer naming the reported account is
 *     ignored. An answer naming any other account, or nobody, is put in force (fail closed),
 *     and one fresh check is made at once to settle it, since it may be old news. So a stale
 *     check can never reopen a hidden draft, while a superseded check that finds another
 *     account hides it at once.
 *   - A check that cannot be made (offline, no answer) is no observation: it neither hides
 *     nor confirms anything. What is hidden stays hidden until a newer check answers.
 *   - The observation is applied before the caller sees the answer, so nothing acting on
 *     the answer can run ahead of it.
 *
 * What it cannot do: notice a switch before something looks. Between the browser changing
 * account and the next check or report there is always a window, as long as one round trip
 * of a check. No check is made on a timer; the editor checks when it loads, saves, creates,
 * rechecks, and when the tab is shown again (`verify`).
 */

import type { DraftBackend } from "@/lib/draft-client";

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
  let issued = 0;
  let current: string | null | undefined;
  /** The number of the last check issued when `current` last changed. */
  let changedAt = 0;
  /** The account the auth library last reported. */
  let reportedWho: string | null | undefined;
  /** A fresh check made to settle an older answer is out. */
  let settling = false;

  function put(next: string | null) {
    const before = current;
    current = next;
    changedAt = issued;
    onChange(next, before);
  }

  function checked(number: number, found: string | null) {
    if (found === current) return;
    if (number > changedAt) return put(found);
    // Older than the last change. Never a way back to the reported account.
    if (found === reportedWho) return;
    put(found);
    if (!settling) {
      settling = true;
      void verify().finally(() => (settling = false));
    }
  }

  const backend: DraftBackend = {
    async signIn() {
      const number = (issued += 1);
      // A check that throws is no observation.
      const found = await inner.signIn();
      checked(number, found ? found.userId : null);
      return found;
    },
  };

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
      reportedWho = userId;
      if (userId !== current) put(userId);
    },
    who: () => current,
    verify,
  };
}
