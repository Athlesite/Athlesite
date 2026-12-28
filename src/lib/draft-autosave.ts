/**
 * Autosave for one private draft: what stands between a draft session (draft-client.ts)
 * and an editor.
 *
 * Used by the Studio, which the app shows only while its pilot switch is on (studio-pilot.ts; off by default).
 *
 * The editor calls `edit` on every change and shows `snapshot()`. This module decides
 * when to send:
 *   - after a pause in typing, or after a longest wait if the typing never pauses;
 *   - one request at a time;
 *   - a save whose outcome is unknown is only ever READ BACK, never resent. If the read
 *     does not find it, sending stops until the athlete asks (`retry`);
 *   - nothing is sent while signed out, as another account, without eligibility, after a
 *     conflict, or after `dispose`.
 *
 * Use one controller for each session. After `dispose`, fetch the draft and open a new
 * session: a second controller would not know that a save had gone unconfirmed.
 *
 * Edits live in the session, in memory. Leaving the page loses whatever `dispose` returns
 * unless the editor keeps it.
 */

import { said, type DraftParticipationStatus, type DraftSession, type Outstanding, type SaveDraftResult } from "@/lib/draft-client";
import type { DraftViolation } from "@/lib/draft-fields";

export type AutosavePhase =
  | "saved"
  /** Edits are waiting to be sent. */
  | "unsaved"
  | "saving"
  /** Nothing to send, but some input is not acceptable. See `held` and `problems`. */
  | "invalid"
  /** The last save's outcome is unknown and is being read back. */
  | "uncertain"
  /** The draft changed elsewhere. Reload; this controller sends no more. */
  | "conflict"
  /** Sending is stopped. See `blocked`. */
  | "blocked"
  | "closed";

export type AutosaveBlock =
  | "signed-out"
  /** Somebody else is signed in. Nothing of the draft is shown. */
  | "account-changed"
  /** See `participation`: for instance `not_invited` or `revoked`. */
  | "not-eligible"
  /** The server could not be reached, and nothing was sent. */
  | "offline"
  | "not-available"
  /** A save could not be confirmed and was not found. The athlete chooses to save again. */
  | "not-confirmed";

export type AutosaveSnapshot = Outstanding & {
  phase: AutosavePhase;
  blocked: AutosaveBlock | null;
  participation: DraftParticipationStatus | null;
  /** Input that was not accepted, held or not. */
  problems: DraftViolation[];
  /** Fields that may or may not be stored. Read the draft before trusting either way. */
  unconfirmed: string[];
  revision: number;
};

export type AutosaveTimers = {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

export type AutosaveOptions = {
  /** How long typing must pause before a save begins. */
  pauseMs?: number;
  /** The longest an edit waits while typing goes on. */
  maxWaitMs?: number;
  /** When to read an unknown save back. After the last, `retry` asks again. */
  recheckMs?: readonly number[];
  timers?: AutosaveTimers;
  onChange?: (snapshot: AutosaveSnapshot) => void;
};

export type Autosave = {
  snapshot(): AutosaveSnapshot;
  edit(changes: Record<string, unknown>): void;
  /** Sends what is waiting, now. For leaving the page. Does not override a block. */
  flush(): Promise<AutosaveSnapshot>;
  /** The athlete asked to try again. */
  retry(): Promise<AutosaveSnapshot>;
  /** Tell it who is signed in whenever that changes. */
  /**
   * `renew`: the owner's return came from outside the editor's own checks (a sign-in report, the athlete's
   * recheck, the tab shown again), so the read-back schedule starts afresh. Returns found by the editor's own
   * checks do not renew it, so hide-and-restore cycles cannot buy endless read-backs (B1 review 6).
   */
  authChanged(userId: string | null, renew?: boolean): void;
  /**
   * Stops for good and returns what was not saved. A save still checking the sign-in is
   * withdrawn. A request already sent cannot be taken back and may still be stored: its
   * fields are in `unconfirmed`, and must not be replayed without reading the draft first.
   */
  dispose(): AutosaveSnapshot;
};

const browserTimers: AutosaveTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const fieldOf = (violation: DraftViolation) => violation.field.split(/[.[]/)[0];

export function createAutosave(session: DraftSession, ownerUserId: string, options: AutosaveOptions = {}): Autosave {
  const {
    pauseMs = 1500,
    maxWaitMs = 10_000,
    recheckMs = [0, 2000, 5000, 15_000],
    timers = browserTimers,
    onChange,
  } = options;

  let block: AutosaveBlock | null = null;
  // Kept apart from `block`, so that signing back in cannot lift any other block.
  let signedOut = false;
  let participation: DraftParticipationStatus | null = null;
  let problems: DraftViolation[] = [];
  let foreign = false;
  // Counts what the editor has said about who is signed in, so that an older failure
  // cannot overrule newer news.
  let authNews = 0;
  // Counts departures of the owner. A save begun before one stays withdrawn, even if the
  // owner is back by the time it would leave.
  let departures = 0;
  let closed = false;
  // Counts every block raised, so that a retry can tell one found after it was asked for.
  let raised = 0;
  let running: Promise<void> | null = null;
  let checks = 0;
  let pause: unknown = null;
  let longest: unknown = null;
  let recheck: unknown = null;

  const stopSaveTimers = () => {
    for (const handle of [pause, longest]) if (handle !== null) timers.clear(handle);
    pause = longest = null;
  };
  const stopTimers = () => {
    stopSaveTimers();
    if (recheck !== null) timers.clear(recheck);
    recheck = null;
  };

  function halt(reason: AutosaveBlock) {
    if (reason === "signed-out") signedOut = true;
    else block = reason;
    raised += 1;
  }

  const waiting = () => Object.keys(session.outstanding().unsaved).length > 0;
  const stopped = (): AutosaveBlock | null => (signedOut ? "signed-out" : block);
  const maySend = () =>
    !closed && !foreign && !stopped() && !running && session.state() === "ready" && waiting();

  function snapshot(): AutosaveSnapshot {
    const revision = session.current().revision;
    // Another account must not see this athlete's text.
    if (foreign) {
      return {
        phase: closed ? "closed" : "blocked", blocked: "account-changed", participation: null,
        unsaved: {}, held: {}, problems: [], unconfirmed: [], revision,
      };
    }
    const { unsaved, held } = session.outstanding();
    const state = session.state();
    const phase: AutosavePhase = closed ? "closed"
      : state === "stale" ? "conflict"
      : running && state !== "uncertain" ? "saving"
      : state === "uncertain" ? "uncertain"
      : stopped() ? "blocked"
      : Object.keys(unsaved).length > 0 ? "unsaved"
      : Object.keys(held).length > 0 || problems.length > 0 ? "invalid"
      : "saved";
    return {
      phase, blocked: stopped(), participation, unsaved, held, problems: [...problems],
      unconfirmed: session.unconfirmed(), revision,
    };
  }

  function emit() {
    if (closed) return;
    try {
      onChange?.(snapshot());
    } catch {
      // A fault in the screen must not stop saving.
    }
  }

  /** A later value for a field answers its problems, unless something of it is still held. */
  function note(given: string[], violations: DraftViolation[]) {
    const { held } = session.outstanding();
    const answered = new Set([...given.filter((name) => !(name in held)), ...violations.map(fieldOf)]);
    problems = [...problems.filter((problem) => !answered.has(fieldOf(problem))), ...violations].slice(-40);
  }

  /** Waits for a pause in typing, but never longer than `maxWaitMs` from the first edit. */
  function scheduleSave() {
    if (pause !== null) timers.clear(pause);
    pause = null;
    if (!maySend()) return stopSaveTimers();
    pause = timers.set(fire, pauseMs);
    longest ??= timers.set(fire, maxWaitMs);
  }

  function fire() {
    stopSaveTimers();
    void send();
  }

  /** A read already due stays due: typing must not put it off. */
  function scheduleRecheck() {
    if (recheck !== null) return;
    if (closed || foreign || running || signedOut || session.state() !== "uncertain") return;
    const delay = recheckMs[checks];
    if (delay === undefined) return;
    recheck = timers.set(() => {
      recheck = null;
      void readBack();
    }, delay);
  }

  /** Runs one request at a time, then decides what comes next. */
  function start(work: () => Promise<void>): Promise<void> {
    stopTimers();
    running = work()
      .catch(() => {
        // The session reports its failures as results. Anything else stops sending.
        halt("offline");
      })
      .finally(() => {
        running = null;
        if (closed) return;
        scheduleRecheck();
        scheduleSave();
        emit();
      });
    emit();
    return running;
  }

  /**
   * Sends in a row that never reached the database (withdrawn by an account change, or overtaken by one).
   * Each queues another send; capped, so sign-in answers that keep flipping cannot keep it sending for ever
   * (B1 review 7). The athlete's retry, or a return from outside, starts afresh.
   */
  let fruitless = 0;
  /** Aborted by `dispose`. */
  const disposal = new AbortController();
  const FRUITLESS_LIMIT = 3;
  function send(): Promise<void> {
    if (!maySend()) return running ?? Promise.resolve();
    return start(async () => {
      const news = authNews;
      const left = departures;
      const result = await session.save({}, { cancelled: () => closed || departures !== left, signal: disposal.signal });
      // Nothing was sent or stored under either of these, so it is safe to try again.
      if (result.status === "cancelled" || ((result.status === "signed-out" || result.status === "account-changed") && news !== authNews)) {
        fruitless += 1;
        if (fruitless >= FRUITLESS_LIMIT) halt("offline");
        return;
      }
      fruitless = 0;
      settle(result);
    });
  }

  function settle(result: SaveDraftResult) {
    switch (result.status) {
      case "saved":
        block = null;
        break;
      case "refused":
        note([], result.violations);
        // An earlier save is still unconfirmed. Writing again is the athlete's choice.
        if (session.unconfirmed().length > 0) halt("not-confirmed");
        break;
      case "uncertain":
        checks = 0;
        break;
      case "not-eligible":
        halt("not-eligible");
        participation = result.participation;
        break;
      case "signed-out":
        halt("signed-out");
        break;
      case "account-changed":
        foreign = true;
        break;
      case "unavailable":
        halt("offline");
        break;
      case "not-available":
        halt("not-available");
        break;
    }
  }

  function readBack(): Promise<void> {
    if (closed || foreign || running || session.state() !== "uncertain") return running ?? Promise.resolve();
    return start(async () => {
      checks += 1;
      const news = authNews;
      const result = await session.reconcile(disposal.signal);
      if (result.status === "account-changed" && news === authNews) foreign = true;
      if (result.status === "signed-out" && news === authNews) halt("signed-out");
      if (result.status === "saved") block = null;
      // A read that could not be made leaves the outcome unknown; the next one is scheduled.
      // Not found. Sending it again is for the athlete to decide.
      else if (result.status === "not-saved") halt("not-confirmed");
    });
  }

  return {
    snapshot,

    edit(changes) {
      // While another account is signed in, what arrives may be theirs.
      if (closed || foreign) return;
      const violations = session.edit(changes);
      // Only an edit answers a problem with the input as a whole (field "").
      const given = Object.entries(Object(changes)).filter(([, value]) => said(value) !== undefined);
      note(["", ...given.map(([name]) => name)], violations);
      if (waiting()) scheduleSave();
      else stopSaveTimers();
      scheduleRecheck();
      emit();
    },

    async flush() {
      await running;
      // Each pass either empties the queue, is refused a field, or blocks.
      for (let pass = 0; pass < 3 && maySend(); pass += 1) await send();
      return snapshot();
    },

    async retry() {
      fruitless = 0;
      const seen = raised;
      await running;
      // Asking lifts only what stood in the way at the time, never something found since,
      // even behind a block that was already there.
      if (closed || foreign || raised !== seen) return snapshot();
      block = null;
      signedOut = false;
      participation = null;
      checks = 0;
      if (session.state() === "uncertain") await readBack();
      else await send();
      emit();
      return snapshot();
    },

    authChanged(userId, renew = false) {
      if (closed) return;
      authNews += 1;
      if (userId === ownerUserId) {
        foreign = false;
        signedOut = false;
        // Restarted only for a return from outside (see `renew`); otherwise it goes on where it was, and once it
        // has run out the athlete's retry reads again (B1 review 6).
        if (renew) {
          checks = 0;
          fruitless = 0;
          // "offline" means nothing was sent (a lost connection, or sends withdrawn in a row): a return from
          // outside is as good a reason to try again as the athlete's retry.
          if (block === "offline") block = null;
        }
        scheduleRecheck();
        scheduleSave();
      } else {
        stopTimers();
        departures += 1;
        if (userId === null) halt("signed-out");
        else foreign = true;
      }
      emit();
    },

    dispose() {
      stopTimers();
      closed = true;
      // A save still waiting to leave (the library first waits for its token) never leaves now (B2 review).
      disposal.abort();
      return snapshot();
    },
  };
}
