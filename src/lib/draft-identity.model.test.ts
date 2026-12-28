/**
 * The identity rules as a machine-checked model, and the adversarial oracle the production observer must satisfy on
 * every change (B2-S1; first written as the B2 architecture assessment's feasibility proof,
 * docs/proposals/b2-architecture-assessment.md on claude/b2-architecture-assessment). Part of `npm test`.
 *
 * Four parts:
 *   1. `model`: the identity rules of draft-identity.ts as a PURE, run-to-completion transition function with ONE ordering
 *      counter (an epoch) instead of clock/awayAt/awayFrom/trustedAt/generations/withdrawals/sightingsQueued.
 *   2. `oracle`: the security invariants, checked from the event log alone, independently of how either subject decides.
 *   3. A seeded adversary that drives BOTH the model and the production observer (`createIdentityObserver`, unchanged)
 *      through random interleavings of reports (forged, stale, malformed), checks (issued, answered late, out of order,
 *      malformed), edits and confirmed sign-outs, and asks the oracle after every event.
 *   4. The same oracle over the WHOLE stack: the production observer over the real adapter (`supabaseDraftBackend`) and
 *      the direct Auth check (`directTokenCheck`), answered with raw HTTP responses, the malformed ones from review rounds
 *      11 to 14 included. The verdict each response must have is written down here, independently of draft-boundary.ts.
 *
 * The mutation tests at the end show the oracle has teeth: each deliberately broken rule in the model is caught.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createIdentityObserver } from "@/lib/draft-identity";
import { uncheckedSignIn, type DraftBackend } from "@/lib/draft-client";
import { directTokenCheck, supabaseDraftBackend, type SupabaseLike } from "@/lib/draft-backend";

// ── Accounts and verdicts ────────────────────────────────────────────────────

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GARBAGE = "not-an-account";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Id = string;
/** A report or answer names an account only if it is a UUID: anything else is nobody (B2 rounds 12 and 13). */
const account = (raw: unknown): Id | null => (typeof raw === "string" && UUID.test(raw) ? raw : null);

/** What a sign-in check can come back with. `unavailable`: no answer (offline, out of time): no observation. */
type Verdict =
  | { kind: "account"; id: unknown }
  | { kind: "nobody" }
  | { kind: "unreadable" }
  | { kind: "unavailable" };

// ── 1. The model ─────────────────────────────────────────────────────────────

type ModelOptions = {
  /** Mutations, for the oracle's own test: each breaks one rule. */
  ignoreEpoch?: boolean;
  dropOnAnyReport?: boolean;
  noNullBarrier?: boolean;
  trustMalformed?: boolean;
  /** Not a rule at all: an unrelated bug, so the mutation tests can show they count only the oracle's own findings. */
  crashes?: boolean;
};

type ModelState = {
  /** The account the browser last reported (its stored session); undefined before any report. */
  reported: Id | null | undefined;
  /** The account whose private data may be shown now; null: nothing private is shown. */
  shown: Id | null;
  /** The ONE ordering counter: bumped by every event that changes what is in force or makes earlier answers stale. */
  epoch: number;
  /** Check -> the epoch it was issued in. An answer is current only if nothing was applied since. */
  issued: Map<number, number>;
  /** Accounts with private work held in memory (unsaved edits, unknown saves, create input). */
  kept: Set<Id>;
  /** The one settling check out, if any, and how many more settling answers may ask for another. */
  settling: number | null;
  budget: number;
  /** After a confirmed sign-out, nothing is shown until the next report. */
  awaitingReport: boolean;
};

type ModelEvent =
  | { type: "report"; raw: unknown }
  | { type: "issue"; check: number; settling?: boolean }
  | { type: "answer"; check: number; verdict: Verdict }
  | { type: "edit" }
  | { type: "signOut" };

/** What the shell must do after a transition. Effects run AFTER the transition, never inside it. */
type ModelEffect = { type: "check"; settling: true };

const SETTLE_BUDGET = 3;

export function initialModel(): ModelState {
  return { reported: undefined, shown: null, epoch: 0, issued: new Map(), kept: new Set(), settling: null, budget: SETTLE_BUDGET, awaitingReport: false };
}

/**
 * One event, run to completion. Returns the next state and the effects to run. Pure: the input state is not changed.
 * Every rule here is one of draft-identity.ts's, stated against the single epoch.
 */
export function transition(previous: ModelState, event: ModelEvent, options: ModelOptions = {}): { state: ModelState; effects: ModelEffect[] } {
  if (options.crashes && event.type === "edit") throw new TypeError("an unrelated bug in the subject");
  const s: ModelState = { ...previous, issued: new Map(previous.issued), kept: new Set(previous.kept) };
  const effects: ModelEffect[] = [];
  const dropAllBut = (keep: Id) => {
    for (const owner of [...s.kept]) if (owner !== keep) s.kept.delete(owner);
  };
  /** One settling check, at most one out, within the budget. */
  const settle = (fromSettling: boolean) => {
    if (s.settling !== null) return;
    if (fromSettling) {
      if (s.budget <= 0) return;
      s.budget -= 1;
    }
    effects.push({ type: "check", settling: true });
  };

  switch (event.type) {
    case "report": {
      const id = options.trustMalformed && typeof event.raw === "string" ? event.raw : account(event.raw);
      s.budget = SETTLE_BUDGET;
      // A repeated report changes nothing, except that a report of nobody always orders older checks (round 13), and
      // a repeat that disagrees with what is shown asks for one fresh check.
      if (s.reported !== undefined && id === s.reported && !s.awaitingReport) {
        if (id === null && !options.noNullBarrier) s.epoch += 1;
        if (s.shown !== id && id !== null) settle(false);
        break;
      }
      const settledOn = s.shown !== null && s.shown === s.reported ? s.shown : null;
      const fresh = s.reported === undefined || s.awaitingReport;
      s.reported = id;
      s.epoch += 1;
      s.awaitingReport = false;
      if (id === null) {
        s.shown = null; // an unexpected end: hide, keep everything for its owner
      } else if (settledOn !== null || fresh || options.dropOnAnyReport) {
        // Founder decision 3: a switch away from a SETTLED account (or the first report, when nothing is held) acts at
        // once: everything else is dropped and the new account is loaded afresh through checked requests.
        dropAllBut(id);
        s.shown = id;
      } else {
        // Any other state: hide, drop nothing, and let the Auth server decide (B2 report trust).
        s.shown = null;
        settle(false);
      }
      break;
    }
    case "issue": {
      s.issued.set(event.check, s.epoch);
      if (event.settling) s.settling = event.check;
      break;
    }
    case "answer": {
      const issuedIn = s.issued.get(event.check);
      if (issuedIn === undefined) break;
      s.issued.delete(event.check);
      const fromSettling = s.settling === event.check;
      if (fromSettling) s.settling = null;
      else s.budget = SETTLE_BUDGET;
      if (s.awaitingReport) break;
      const current = options.ignoreEpoch || issuedIn === s.epoch;
      const verdict = event.verdict;
      if (verdict.kind === "unavailable") break; // no observation: neither hides nor confirms
      const named = verdict.kind === "account" ? (options.trustMalformed && typeof verdict.id === "string" ? verdict.id : account(verdict.id)) : null;
      if (verdict.kind === "unreadable" || (verdict.kind === "account" && named === null)) {
        // An answer that came but names no account: hide, drop nothing (rounds 12 to 14).
        s.shown = null;
        s.epoch += 1;
        break;
      }
      if (named !== null && named === s.reported) {
        if (current) {
          dropAllBut(named); // a current sighting
          s.shown = named;
          s.epoch += 1;
        } else if (s.shown !== named) {
          settle(fromSettling); // too old to restore; never stranded (round 10)
        }
        break;
      }
      // Nobody, or another account: hide at once (fail closed); drop only on a current answer naming an account.
      if (named !== null && current) dropAllBut(named);
      s.shown = null;
      s.epoch += 1;
      if (!current && s.reported) settle(fromSettling);
      break;
    }
    case "edit": {
      if (s.shown !== null) s.kept.add(s.shown);
      break;
    }
    case "signOut": {
      s.kept.clear();
      s.shown = null;
      s.epoch += 1;
      s.awaitingReport = true;
      break;
    }
  }
  return { state: s, effects };
}

// ── 2. The oracle ────────────────────────────────────────────────────────────

/** What the oracle is told after each event. `shown`/`kept` are read from the subject; the oracle keeps its own log. */
type Observed =
  | { type: "report"; raw: unknown }
  | { type: "issue"; check: number }
  | { type: "answer"; check: number; verdict: Verdict }
  | { type: "edit" }
  | { type: "signOut" };

type Logged = Observed & { reportedBefore: Id | null | undefined; shownBefore: Id | null };

export class Oracle {
  private log: Logged[] = [];
  private issuedAt = new Map<number, number>();
  private reported: Id | null | undefined = undefined;
  private readonly label: string;
  constructor(label: string) {
    this.label = label;
  }

  /** Call with the subject's view BEFORE and AFTER `event`. Throws with the whole log on any violation. */
  check(event: Observed, before: { shown: Id | null; kept: Set<Id> }, after: { shown: Id | null; kept: Set<Id> }) {
    const index = this.log.length;
    const reportedBefore = this.reported;
    this.log.push({ ...event, reportedBefore, shownBefore: before.shown });
    if (event.type === "issue") this.issuedAt.set(event.check, index);
    if (event.type === "report") this.reported = account(event.raw);
    const fail = (rule: string) => {
      throw new Error(`${this.label}: ${rule} at event ${index}\n${this.log.map((e, i) => `${i}: ${JSON.stringify(e)}`).join("\n")}`);
    };

    // I0. While something private is shown, nothing of any other account is held (the decision-3 premise).
    if (after.shown !== null) for (const owner of after.kept) if (owner !== after.shown) fail(`I0 ${owner} held while ${after.shown} shown`);

    // O3. Only the reported account is ever shown.
    if (after.shown !== null && after.shown !== this.reported) fail("O3 shown is not the reported account");

    // O4. Fail closed at once: a report naming another account or nobody, and any applied answer that does not confirm the
    // reported account, leave nothing private shown (or, for a report, only that account's freshly loaded data).
    if (event.type === "report" && account(event.raw) !== before.shown && after.shown !== null && after.shown !== account(event.raw)) {
      fail("O4 a report did not hide");
    }
    if (event.type === "answer" && event.verdict.kind !== "unavailable") {
      const named = event.verdict.kind === "account" ? account(event.verdict.id) : null;
      if ((named === null || named !== this.reported) && after.shown !== null) fail("O4 an answer did not hide");
    }

    // O1. Kept work is revealed only by a current Auth answer naming its owner: issued after every event that said
    // otherwise (a report changing the reported account or naming nobody, any applied answer not naming the owner, a
    // confirmed sign-out), with the owner reported.
    if (after.shown !== null && after.shown !== before.shown && before.kept.has(after.shown)) {
      const owner = after.shown;
      if (event.type !== "answer" || event.verdict.kind !== "account" || account(event.verdict.id) !== owner) fail("O1 revealed without an Auth answer");
      const issued = this.issuedAt.get((event as { check: number }).check);
      if (issued === undefined) fail("O1 unknown check");
      for (let i = issued! + 1; i < index; i += 1) if (this.disturbs(this.log[i], owner)) fail(`O1 revealed by a check older than event ${i}`);
    }

    // O2. Work is dropped only by a confirmed sign-out, a current Auth answer naming another account, or a report moving
    // away from a settled owner (decision 3). Never by a malformed or unverified report, nobody, or no answer.
    for (const owner of before.kept) {
      if (after.kept.has(owner)) continue;
      if (event.type === "signOut") continue;
      if (event.type === "report") {
        const id = account(event.raw);
        if (id !== null && id !== owner && before.shown === owner && reportedBefore === owner) continue;
        fail(`O2 ${owner}'s work dropped by a report`);
      }
      if (event.type === "answer" && event.verdict.kind === "account") {
        const named = account(event.verdict.id);
        const issued = this.issuedAt.get(event.check);
        if (named !== null && named !== owner && issued !== undefined) {
          // Current, for a drop: nothing NEWER than this check's token says otherwise (see `contradicts`).
          let currentAnswer = true;
          for (let i = issued + 1; i < index; i += 1) if (this.contradicts(this.log[i], named, issued)) currentAnswer = false;
          if (currentAnswer) continue;
          fail(`O2 ${owner}'s work dropped by an answer that was not current`);
        }
      }
      fail(`O2 ${owner}'s work dropped by ${event.type}`);
    }
  }

  /**
   * Newer evidence against `named`, for a check issued at log index `issued`. A check's answer is about the token it read
   * when it was ISSUED, so an answer from an OLDER check (an older token) is not newer evidence, however late it comes.
   * A report is newer evidence when it changes the reported account (to another) or reports nobody; a repeated report
   * of the same account carries no ordering (draft-identity.ts).
   */
  private contradicts(e: Logged, named: Id, issued: number): boolean {
    if (e.type === "signOut") return true;
    if (e.type === "report") {
      const id = account(e.raw);
      return id === null || (id !== e.reportedBefore && id !== named);
    }
    if (e.type === "answer") {
      if (e.verdict.kind === "unavailable") return false;
      const from = this.issuedAt.get(e.check);
      if (from === undefined || from < issued) return false;
      return !(e.verdict.kind === "account" && account(e.verdict.id) === named);
    }
    return false;
  }

  /** Something that must come before a check for its answer to reveal `owner`'s kept work (stricter: answer time). */
  private disturbs(e: Logged, owner: Id): boolean {
    if (e.type === "signOut") return true;
    if (e.type === "report") {
      const id = account(e.raw);
      // A repeated report of another account changes nothing (and the owner must be reported again to be revealed).
      return id === null || id !== e.reportedBefore || id !== owner;
    }
    if (e.type === "answer") {
      if (e.verdict.kind === "unavailable") return false;
      return !(e.verdict.kind === "account" && account(e.verdict.id) === owner);
    }
    return false;
  }

}

// ── 3. Subjects and the adversary ────────────────────────────────────────────

/** The interface both subjects are driven through. */
type Subject = {
  report(raw: unknown): Promise<void>;
  /** An editor's own check (a load, a save, verify). */
  issue(): Promise<void>;
  /** Checks out now, oldest first. */
  pending(): number[];
  answer(check: number, verdict: Verdict): Promise<void>;
  edit(): void;
  signOut(): void;
  shown(): Id | null;
  kept(): Set<Id>;
  /** Called by the subject whenever it issues a check (so the oracle logs it at the right point). */
  onIssue: (check: number) => void;
  /** Ends whatever is still out, so no timer outlives the run. */
  dispose?(): Promise<void>;
};

function modelSubject(options: ModelOptions = {}): Subject {
  let state = initialModel();
  let next = 1;
  const out: number[] = [];
  const subject: Subject = {
    onIssue: () => undefined,
    async report(raw) {
      run({ type: "report", raw });
    },
    async issue() {
      const check = next++;
      out.push(check);
      subject.onIssue(check);
      run({ type: "issue", check });
    },
    pending: () => [...out],
    async answer(check, verdict) {
      out.splice(out.indexOf(check), 1);
      run({ type: "answer", check, verdict });
    },
    edit: () => run({ type: "edit" }),
    signOut: () => run({ type: "signOut" }),
    shown: () => state.shown,
    kept: () => new Set(state.kept),
  };
  function run(event: ModelEvent) {
    const { state: after, effects } = transition(state, event, options);
    state = after;
    // Effects after the transition, as their own events (run to completion: nothing re-enters).
    for (const effect of effects) {
      if (effect.type !== "check") continue;
      const check = next++;
      out.push(check);
      subject.onIssue(check);
      state = transition(state, { type: "issue", check, settling: true }, options).state;
    }
  }
  return subject;
}

/** The production observer, unchanged, over a backend whose checks are answered by hand. */
function productionSubject(): Subject {
  const kept = new Set<Id>();
  const ref: { subject: Subject | null } = { subject: null };
  let next = 1;
  const out = new Map<number, (verdict: Verdict) => void>();
  const inner: DraftBackend = {
    signIn: () =>
      new Promise((resolve, reject) => {
        const check = next++;
        out.set(check, (verdict) => {
          if (verdict.kind === "nobody") resolve(null);
          else if (verdict.kind === "unreadable") reject(new Error("the Auth answer could not be read"));
          // Offline: the stored session names the reported account (no observation).
          else if (verdict.kind === "unavailable") reject(uncheckedSignIn(observer.reportedNow() ?? null));
          else
            resolve({
              userId: verdict.id as string,
              rpc: async () => ({ data: null, error: null }),
              draftRow: async () => ({ data: null, error: null }),
            });
        });
        ref.subject?.onIssue(check);
      }),
  };
  const observer = createIdentityObserver(inner, () => undefined, (keep) => {
    for (const owner of [...kept]) if (owner !== keep) kept.delete(owner);
  });
  const settle = async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve();
  };
  return (ref.subject = observerSubject(observer, kept, settle, () => [...out.keys()], async (check, verdict) => {
    const resolve = out.get(check)!;
    out.delete(check);
    resolve(verdict);
  }));
}

/**
 * The production observer over the REAL adapter and direct Auth check. Each check reads the browser's stored session
 * (it names the reported account, as the reports themselves come from it), then asks `/auth/v1/user`; the adversary
 * answers that request with one of `HTTP_ANSWERS`, whose verdict is written down beside it.
 */
function httpSubject(): Subject {
  const kept = new Set<Id>();
  let stored: Id = A;
  /** Checks issued, in order, waiting for their `fetch`; and `fetch` calls waiting for an answer, by check. */
  const issued: number[] = [];
  const waiting = new Map<number, (response: Response | "network") => void>();
  let next = 1;
  const fetcher = ((): Promise<Response> =>
    new Promise((resolve, reject) => {
      const check = issued.shift()!;
      waiting.set(check, (response) => (response === "network" ? reject(new TypeError("Failed to fetch")) : resolve(response)));
    })) as unknown as typeof fetch;
  const client: SupabaseLike = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: `token-${stored}`, user: { id: stored } } }, error: null }),
      getUser: async () => {
        throw new Error("never used: tokens are checked directly");
      },
    },
    rpc: () => {
      throw new Error("unused");
    },
    from: () => {
      throw new Error("unused");
    },
  };
  const real = supabaseDraftBackend(client, 60_000, directTokenCheck(fetcher, "https://auth.example.invalid", "key"));
  const ref: { subject: Subject | null } = { subject: null };
  const inner: DraftBackend = {
    signIn: () => {
      const check = next++;
      issued.push(check);
      ref.subject?.onIssue(check);
      return real.signIn();
    },
  };
  const observer = createIdentityObserver(inner, () => undefined, (keep) => {
    for (const owner of [...kept]) if (owner !== keep) kept.delete(owner);
  });
  // A macrotask turn: lets `Response.json()` and the adapter's awaits finish (setTimeout is ~15 ms a turn on Windows).
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const subject = observerSubject(
    observer,
    kept,
    async () => {
      await tick();
      await tick();
    },
    // Only checks whose request has reached `fetch` can be answered.
    () => [...waiting.keys()],
    async (check, verdict) => {
      const respond = waiting.get(check)!;
      waiting.delete(check);
      const answer = httpFor(verdict);
      // The corpus says what each answer means; the production check must agree, so a wrong annotation (or a
      // classifier that drifts from it) cannot pass unnoticed (B2-S1 corrective pass).
      const expected = { account: "authenticated", nobody: "signed-out", unreadable: "untrusted", unavailable: "unavailable" }[
        verdict.kind === "account" && account(verdict.id) === null ? "unreadable" : verdict.kind
      ];
      const actual = (await directTokenCheck(async () => (answer === "network" ? Promise.reject(new TypeError("Failed to fetch")) : answer.clone()), "https://auth.example.invalid", "key").check("t")).kind;
      assert.equal(actual, expected, `HTTP corpus: ${verdict.kind} answered as ${actual}`);
      respond(answer);
    }
  );
  ref.subject = subject;
  subject.dispose = async () => {
    // Requests still out end as network failures (no answer), so the adapter's deadline timers are cleared.
    for (let round = 0; round < 5 && waiting.size > 0; round += 1) {
      for (const [check, respond] of [...waiting]) {
        waiting.delete(check);
        respond("network");
      }
      await tick();
      await tick();
    }
  };
  const report = subject.report;
  subject.report = async (raw) => {
    // The browser's stored session is what the report reflects (a malformed one is still stored as is).
    if (typeof raw === "string" && account(raw) !== null) stored = raw;
    await report(raw);
  };
  return subject;
}

/**
 * Raw HTTP answers of `/auth/v1/user` and the verdict each MUST have, written down independently of draft-boundary.ts.
 * The adversary picks a verdict and gets one of its answers at random.
 */
/** An answer to our request, which sends the API version: the server advertises it back. */
const versioned = (body: string, status: number) => new Response(body, { status, headers: { "x-supabase-api-version": "2024-01-01" } });
const HTTP_ANSWERS: { verdict: Verdict; answers: (() => Response | "network")[] }[] = [
  { verdict: { kind: "account", id: A }, answers: [() => versioned(JSON.stringify({ id: A }), 200)] },
  { verdict: { kind: "account", id: B }, answers: [() => versioned(JSON.stringify({ id: B, aud: "authenticated" }), 200)] },
  {
    verdict: { kind: "nobody" },
    answers: [
      () => new Response("", { status: 401 }),
      () => versioned(JSON.stringify({ code: "session_not_found" }), 403),
      () => versioned(JSON.stringify({ code: "bad_jwt" }), 400),
      () => versioned(JSON.stringify({ code: "user_not_found" }), 404),
      () => new Response(JSON.stringify({ code: 400, error_code: "session_expired" }), { status: 400 }),
      () => new Response(new ReadableStream({ start() {} }), { status: 403 }), // headers, then a stalled body (S1 review 2)
    ],
  },
  {
    verdict: { kind: "unreadable" },
    answers: [
      () => versioned("<html>proxy</html>", 200),
      () => versioned("", 200),
      () => versioned("null", 200),
      () => versioned("{}", 200),
      () => versioned(JSON.stringify({ id: GARBAGE }), 200),
      () => versioned(JSON.stringify({ id: B, code: "bad_jwt" }), 200), // an error envelope beside an id (S1 review 3)
      () => versioned(JSON.stringify({ id: B, message: "refusal" }), 200), // every field auth-js reads as an error (checkpoint)
      () => versioned(JSON.stringify({ id: B, msg: "refusal" }), 200),
      () => versioned(JSON.stringify({ id: B, error_description: "refusal" }), 200),
      () => versioned(JSON.stringify({ message: "Not Found" }), 404),
      () => versioned(JSON.stringify({ code: "validation_failed" }), 400),
      () => versioned(JSON.stringify({ code: "", error_code: "request_timeout" }), 400), // an empty `code` is the code (checkpoint)
      () => versioned(JSON.stringify({ code: "", error_code: "bad_jwt" }), 400),
      () => new Response(JSON.stringify({ code: "bad_jwt" }), { status: 400 }), // unversioned: a string `code` is not read
      () => new Response(JSON.stringify({ code: "bad_jwt" }), { status: 400, headers: { "x-supabase-api-version": "3000-01-01" } }), // not a version auth-js accepts
    ],
  },
  {
    verdict: { kind: "unavailable" },
    answers: [
      () => "network",
      () => new Response("<html>bad gateway</html>", { status: 502 }),
      () => new Response(JSON.stringify({ code: "over_request_rate_limit" }), { status: 429 }),
      () => versioned(JSON.stringify({ code: "request_timeout" }), 400),
      // Unversioned, `error_code` is the code; and in a version auth-js does not accept, so is it.
      () => new Response(JSON.stringify({ code: 400, error_code: "request_timeout" }), { status: 400 }),
      () => new Response(JSON.stringify({ code: "bad_jwt", error_code: "request_timeout" }), { status: 400, headers: { "x-supabase-api-version": "3000-01-01" } }),
    ],
  },
];
let httpPick: () => number = Math.random;
function httpFor(verdict: Verdict): Response | "network" {
  const id = verdict.kind === "account" ? account(verdict.id) : null;
  const group =
    verdict.kind === "account" && id === null
      ? HTTP_ANSWERS.find((g) => g.verdict.kind === "unreadable")!
      : HTTP_ANSWERS.find((g) => g.verdict.kind === verdict.kind && (verdict.kind !== "account" || (g.verdict as { id: unknown }).id === id))!;
  return group.answers[Math.floor(httpPick() * group.answers.length)]();
}

/** The common part of both production subjects. */
function observerSubject(
  observer: ReturnType<typeof createIdentityObserver>,
  kept: Set<Id>,
  settle: () => Promise<void>,
  pendingChecks: () => number[],
  answerCheck: (check: number, verdict: Verdict) => Promise<void>
): Subject {
  const shown = () => {
    const who = observer.who();
    return who !== undefined && who !== null && who === observer.reportedNow() && !observer.cleanupPending() ? who : null;
  };
  const subject: Subject = {
    onIssue: () => undefined,
    async report(raw) {
      observer.reported(raw as string | null);
      await settle();
    },
    async issue() {
      void observer.backend.signIn().catch(() => undefined);
      await settle();
    },
    pending: pendingChecks,
    async answer(check, verdict) {
      await answerCheck(check, verdict);
      await settle();
    },
    edit() {
      const who = shown();
      if (who !== null) kept.add(who);
    },
    signOut() {
      kept.clear();
      observer.withdraw();
      observer.forgetWritesBut(null);
    },
    shown,
    kept: () => new Set(kept),
  };
  return subject;
}

/** mulberry32: a small seeded PRNG, so any failure replays exactly. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REPORTS: unknown[] = [A, B, null, GARBAGE];
const VERDICTS: Verdict[] = [
  { kind: "account", id: A },
  { kind: "account", id: B },
  { kind: "account", id: GARBAGE },
  { kind: "nobody" },
  { kind: "unreadable" },
  { kind: "unavailable" },
];

/** One adversarial run: `steps` random events, every one checked by the oracle, then a liveness phase. */
async function adversary(make: () => Subject, seed: number, steps: number, options: { signOut: boolean } = { signOut: true }) {
  const rand = random(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
  const subject = make();
  const oracle = new Oracle(`seed ${seed}`);
  const view = () => ({ shown: subject.shown(), kept: subject.kept() });
  subject.onIssue = (check) => {
    const now = view();
    oracle.check({ type: "issue", check }, now, now);
  };
  const observe = async (event: Observed, act: () => Promise<void> | void) => {
    const before = view();
    // An issue made inside `act` (a settling check) is logged by `onIssue` during it, after this event: log order
    // follows the subject. The event itself is logged with the views around the whole act.
    let reported = false;
    const original = subject.onIssue;
    const deferred: number[] = [];
    subject.onIssue = (check) => (reported ? original(check) : deferred.push(check));
    await act();
    reported = true;
    subject.onIssue = original;
    oracle.check(event, before, view());
    for (const check of deferred) original(check);
  };

  for (let i = 0; i < steps; i += 1) {
    const roll = rand();
    const pending = subject.pending();
    if (roll < 0.22) {
      const raw = pick(REPORTS);
      await observe({ type: "report", raw }, () => subject.report(raw));
    } else if (roll < 0.4) {
      await subject.issue();
    } else if (roll < 0.75 && pending.length > 0) {
      const check = pick(pending);
      const verdict = pick(VERDICTS);
      await observe({ type: "answer", check, verdict }, () => subject.answer(check, verdict));
    } else if (roll < 0.95) {
      await observe({ type: "edit" }, () => subject.edit());
    } else if (options.signOut) {
      await observe({ type: "signOut" }, () => subject.signOut());
    }
  }

  // Liveness: once the browser reports X and every check answers X, X is shown within a bounded number of steps.
  const target = pick([A, B]);
  await observe({ type: "report", raw: target }, () => subject.report(target));
  for (let round = 0; round < 20 && subject.shown() !== target; round += 1) {
    const pending = subject.pending();
    if (pending.length === 0) {
      await subject.issue();
      continue;
    }
    const check = pending[0];
    const verdict: Verdict = { kind: "account", id: target };
    await observe({ type: "answer", check, verdict }, () => subject.answer(check, verdict));
  }
  const shownAtEnd = subject.shown();
  await subject.dispose?.();
  assert.equal(shownAtEnd, target, `seed ${seed}: liveness, ${target} never shown`);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("the pure model (one epoch) keeps every invariant", () => {
  test("historical findings, replayed as named sequences", () => {
    const run = (events: ModelEvent[]) => events.reduce((s, e) => transition(s, e).state, initialModel());
    // Report trust 1: an unverified report of A after a sign-out shows nothing.
    let s = run([{ type: "report", raw: A }, { type: "edit" }, { type: "report", raw: null }, { type: "report", raw: A }]);
    assert.equal(s.shown, null);
    assert.ok(s.kept.has(A));
    // Round 10 #1: a check issued before the sign-out cannot restore after an unverified report of A.
    s = run([
      { type: "report", raw: A }, { type: "edit" }, { type: "issue", check: 1 },
      { type: "report", raw: null }, { type: "report", raw: A }, { type: "answer", check: 1, verdict: { kind: "account", id: A } },
    ]);
    assert.equal(s.shown, null);
    // Round 13 #1: a repeated sign-out report outranks an older check that found B.
    s = run([
      { type: "report", raw: A }, { type: "edit" }, { type: "report", raw: null }, { type: "issue", check: 1 },
      { type: "report", raw: null }, { type: "answer", check: 1, verdict: { kind: "account", id: B } },
    ]);
    assert.ok(s.kept.has(A), "A's work survives");
    // Round 13 #2: a malformed report from a settled A drops nothing.
    s = run([{ type: "report", raw: A }, { type: "edit" }, { type: "report", raw: GARBAGE }]);
    assert.ok(s.kept.has(A));
    assert.equal(s.shown, null);
    // Round 12 #1 cannot arise: with run-to-completion, B's cleanup is part of B's report; A's report then finds nothing
    // of A's left to show.
    s = run([
      { type: "report", raw: A }, { type: "edit" }, { type: "report", raw: null },
      { type: "report", raw: A }, { type: "issue", check: 1 }, { type: "answer", check: 1, verdict: { kind: "account", id: A } },
    ]);
    assert.equal(s.shown, A, "A restored by a check made after A's report");
    assert.ok(s.kept.has(A));
    s = transition(s, { type: "report", raw: B }).state;
    s = transition(s, { type: "report", raw: A }).state;
    assert.equal(s.kept.has(A), false, "A's retained work went with the switch to B");
  });

  test("2,000 adversarial runs of 60 events: the oracle finds nothing", async () => {
    for (let seed = 1; seed <= 2000; seed += 1) await adversary(() => modelSubject(), seed, 60);
  });
});

/** Deeper runs of the two production subjects: B2_MODEL_SCALE=20 (B2-S2). The default is the reviewed size. */
const SCALE = Number(process.env.B2_MODEL_SCALE ?? 1);

describe("the production observer (draft-identity.ts) against the same oracle", () => {
  test(`${500 * SCALE} adversarial runs of 40 events`, async () => {
    for (let seed = 1; seed <= 500 * SCALE; seed += 1) await adversary(() => productionSubject(), seed, 40);
  });
});

describe("the whole stack: observer, adapter and direct Auth check, answered with raw HTTP (rounds 11 to 14)", () => {
  test(`${150 * SCALE} adversarial runs of 30 events`, async () => {
    for (let seed = 1; seed <= 150 * SCALE; seed += 1) {
      httpPick = random(seed * 7919);
      await adversary(() => httpSubject(), seed, 30);
    }
  });
});

describe("liveness, deterministically: hidden kept work comes back only on a fresh Auth answer (B2-S1 review 10)", () => {
  for (const [name, make] of [["the production observer", productionSubject], ["the whole stack", httpSubject]] as const) {
    test(name, async () => {
      httpPick = random(10);
      const subject = make();
      await subject.report(A); // the first report, with nothing held anywhere
      assert.equal(subject.shown(), A);
      subject.edit(); // A's unsaved work
      await subject.report(null); // an unexpected end: hidden, kept for A
      await subject.report(A); // the stored session names A again: unverified, so still hidden
      assert.equal(subject.shown(), null);
      assert.ok(subject.pending().length > 0, "a settling check is out");
      for (const check of subject.pending()) await subject.answer(check, { kind: "unavailable" });
      assert.equal(subject.shown(), null, "no answer restores nothing");
      assert.ok(subject.kept().has(A), "and drops nothing");
      await subject.issue();
      assert.ok(subject.pending().length > 0);
      for (const check of subject.pending()) await subject.answer(check, { kind: "account", id: A });
      assert.equal(subject.shown(), A, "a fresh Auth answer naming A restores A, with A's work");
      assert.ok(subject.kept().has(A));
      await subject.dispose?.();
    });
  }
});

/**
 * What the oracle reports when it catches something: its own violation (`seed N: <rule> ...`) or the liveness check
 * (`seed N: liveness, ...`). Anything else thrown during a run is a bug somewhere, not a catch.
 */
const ORACLE_FINDING = /^seed \d+: (I0|O1|O2|O3|O4|liveness)\b/;

describe("the oracle has teeth: each broken rule is caught, BY THE RULE IT BREAKS", () => {
  /**
   * The first oracle finding against the broken model, or null if none in 3,000 runs. An exception that is not an oracle
   * finding is rethrown (integrated review finding 3: any exception used to count as "caught", so an unrelated crash
   * passed every one of these tests).
   */
  const caught = async (options: ModelOptions): Promise<string | null> => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      try {
        await adversary(() => modelSubject(options), seed, 60);
      } catch (failure) {
        const message = String((failure as Error)?.message ?? failure).split("\n")[0];
        if (!ORACLE_FINDING.test(message)) throw failure;
        return message;
      }
    }
    return null;
  };
  // Each mutant must be caught by the rule it was written to break (observed: O1 at seed 1, O2 at seeds 1 and 55, O3 at seed 2).
  for (const [name, options, rule] of [
    ["answers from before a change still count (no epoch)", { ignoreEpoch: true }, /: O1 revealed by a check older/],
    ["every report drops other accounts' work", { dropOnAnyReport: true }, /: O2 .*dropped by a report/],
    ["a repeated sign-out report orders nothing", { noNullBarrier: true }, /: O2 .*dropped by an answer that was not current/],
    ["malformed ids are trusted", { trustMalformed: true }, /: O3 shown is not the reported account/],
  ] as const) {
    test(name, async () => {
      const finding = await caught(options);
      assert.ok(finding !== null, "the adversary should find a counterexample");
      assert.match(finding, rule, "and it must be the violation this mutant was written to cause");
    });
  }

  test("an unrelated crash is NOT counted as the oracle catching anything", async () => {
    await assert.rejects(caught({ crashes: true }), /an unrelated bug in the subject/);
  });
});
