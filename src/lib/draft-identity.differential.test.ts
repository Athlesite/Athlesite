/**
 * B2-S2: the new identity observer (draft-identity.ts over draft-identity-state.ts) against the S1 observer exactly as
 * reviewed (testing/draft-identity-s1-frozen.ts), driven through the SAME seeded adversarial sequences.
 *
 * Every event goes to both: reports (A, B, nobody, malformed), editor checks and `verify`, answers (an account, nobody, a
 * malformed success, an unreadable answer, offline with the stored session naming the reported account, another account or
 * nobody, with or without a late Auth answer), late answers, saves and reads through checked tokens, their responses
 * (saved, no draft, a row, a refused token, lost) and confirmed sign-outs. After every event, everything a caller can
 * observe is compared: every callback (`onChange`, `onAccountSeen`, `onWritesChanged`) in order, every request aborted,
 * every check issued, and `who`, `reportedNow`, `generation`, `withdrawals`, `cleanupPending` and `writesUnsettled`.
 *
 * The two may differ in ONE documented way only (draft-identity-state.ts; docs/proposals/editor-identity.md, "B2-S2"):
 *   D-a  a confirmation from a check issued before the latest epoch, arriving while its account is already in force.
 *        S1 took it as a new confirmation: (a) it re-sighted the account (visible: one more `onAccountSeen`, and other
 *        accounts' write records let go), and it moved the confirmation mark, so (c) a contrary answer from a check
 *        issued after the real latest confirmation was old news in S1 (hide, no drop, one settling check) but is current
 *        evidence now (hide and drop at once, no settling check).
 * The first divergence of every run must be (a) or (c), with exactly that shape; anything else fails, with the trace.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createIdentityObserver as createS2 } from "@/lib/draft-identity";
import { createIdentityObserver as createS1 } from "@/lib/testing/draft-identity-s1-frozen";
import { uncheckedSignIn, type BackendResponse, type DraftBackend, type DraftSignIn } from "@/lib/draft-client";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GARBAGE = "not-an-account";
const DRAFT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NAME: Record<string, string> = { [A]: "A", [B]: "B", [GARBAGE]: "garbage" };
const name = (id: unknown) => (id === null ? "nobody" : id === undefined ? "-" : (NAME[id as string] ?? String(id)));

type Verdict =
  | { kind: "account"; id: string }
  | { kind: "nobody" }
  | { kind: "unreadable" }
  /** The Auth server could not be asked; the stored session names `stored` ("reported": whatever is reported). */
  | { kind: "offline"; stored: string | null | "reported"; late: boolean };
type Response = "saved" | "none" | "row" | "refused" | "lost";

type Event =
  | { type: "report"; raw: unknown }
  | { type: "issue" }
  | { type: "verify" }
  | { type: "answer"; at: number; verdict: Verdict }
  | { type: "late"; at: number; value: string | null | undefined }
  | { type: "save"; at: number }
  | { type: "read"; at: number }
  | { type: "respond"; at: number; response: Response }
  | { type: "signOut" };

const describeEvent = (e: Event) =>
  e.type === "report" ? `report ${name(e.raw)}` : e.type === "answer" ? `answer #${e.at} ${JSON.stringify(e.verdict)}` : JSON.stringify(e);

/**
 * Deliberately broken observers, to show the checker has teeth (B2-S2 review: its first classifier tolerated both):
 *   - "suppress-same-account-sightings": a sighting of the account already in force is swallowed.
 *   - "drop-settling-checks": a check the OBSERVER starts (a settling check) is counted but never made.
 * Implemented around the real observer (its callbacks and backend), never inside it.
 */
type Mutant = "suppress-same-account-sightings" | "drop-settling-checks";

/** One observer, S1 or S2, with a hand-answered backend. Everything it does is written to `log`. */
function rig(create: typeof createS2, mutant?: Mutant) {
  const log: string[] = [];
  /** `generation()` at the moment each request's signal fired. Kept OUT of `log`: it is the documented difference D-b. */
  const abortGenerations: number[] = [];
  /** True only while an editor's own check or `verify` is being started, to tell the observer's settling checks apart. */
  let editorCalling = false;
  /** The account the last `onChange` announced: what was in force before the transition being delivered. */
  let announced: string | null | undefined;
  /** Checks waiting for an answer, oldest first; each knows the order it was issued in. */
  const checks: { ordinal: number; resolve: (v: DraftSignIn | null) => void; reject: (e: unknown) => void }[] = [];
  const lates: { ordinal: number; resolve: (v: string | null | undefined) => void }[] = [];
  const backends: { ordinal: number; who: DraftSignIn }[] = [];
  const requests: { ordinal: number; kind: "save" | "read"; resolve: (v: BackendResponse) => void; reject: (e: unknown) => void }[] = [];
  let issued = 0;
  let requestCount = 0;
  const inner: DraftBackend = {
    signIn: () =>
      new Promise((resolve, reject) => {
        const ordinal = (issued += 1);
        // Mutant: the observer's own settling check is lost: counted, never logged, never answered.
        if (mutant === "drop-settling-checks" && !editorCalling) return;
        log.push(`issue #${ordinal}`);
        checks.push({ ordinal, resolve, reject });
      }),
  };
  const observer = create(
    inner,
    (next, before) => {
      announced = next;
      log.push(`change ${name(before)} -> ${name(next)}`);
    },
    (userId) => {
      // Mutant: the account already in force is sighted again, and nothing happens.
      if (mutant === "suppress-same-account-sightings" && announced === userId) return;
      log.push(`seen ${name(userId)}`);
      // As `sharedIdentity` does on every sighting.
      observer.forgetWritesBut(userId);
    },
    (owner) => log.push(`writes changed ${name(owner)}`)
  );
  const signInOf = (ordinal: number, userId: string): DraftSignIn => {
    const request = (kind: "save" | "read", signal?: AbortSignal) =>
      new Promise<BackendResponse>((resolve, reject) => {
        const id = (requestCount += 1);
        // A signal ALREADY aborted when the request starts fires no event, so it is observed here (B2-S2 review note 3):
        // a retained token used after a switch must never be able to leave.
        log.push(`request ${id} starts${signal?.aborted ? " already aborted" : ""}`);
        signal?.addEventListener(
          "abort",
          () => {
            log.push(`abort request ${id}`);
            abortGenerations.push(observer.generation());
          },
          { once: true }
        );
        requests.push({ ordinal, kind, resolve, reject });
      });
    return { userId, rpc: (_name, _args, signal) => request("save", signal), draftRow: (_columns, signal) => request("read", signal) };
  };
  const editorCheck = () => {
    // The ordinal this check will get, for the token it hands back.
    const ordinal = issued + 1;
    editorCalling = true;
    try {
      void observer.backend.signIn().then(
        (who) => void (who && backends.push({ ordinal, who })),
        () => undefined
      );
    } finally {
      editorCalling = false;
    }
  };
  async function apply(e: Event) {
    if (e.type === "report") observer.reported(e.raw as string | null);
    else if (e.type === "issue") editorCheck();
    else if (e.type === "verify") {
      editorCalling = true;
      try {
        void observer.verify();
      } finally {
        editorCalling = false;
      }
    }
    else if (e.type === "signOut") {
      // As `sharedIdentity.signOutConfirmed` does.
      observer.withdraw();
      observer.forgetWritesBut(null);
    } else if (e.type === "answer") {
      const [check] = checks.splice(e.at, 1);
      const v = e.verdict;
      if (v.kind === "account") check.resolve(signInOf(check.ordinal, v.id));
      else if (v.kind === "nobody") check.resolve(null);
      else if (v.kind === "unreadable") check.reject(new Error("the Auth answer could not be read"));
      else {
        const stored = v.stored === "reported" ? (observer.reportedNow() ?? null) : v.stored;
        let late: Promise<string | null | undefined> | undefined;
        if (v.late) late = new Promise((resolve) => lates.push({ ordinal: check.ordinal, resolve }));
        check.reject(uncheckedSignIn(stored, late));
      }
    } else if (e.type === "late") lates.splice(e.at, 1)[0].resolve(e.value);
    else if (e.type === "save") void backends[e.at].who.rpc("save_profile_draft", { p_draft_id: DRAFT, p_expected_revision: 1 }).catch(() => undefined);
    else if (e.type === "read") void backends[e.at].who.draftRow("draft_id, revision").catch(() => undefined);
    else if (e.type === "respond") {
      const [request] = requests.splice(e.at, 1);
      const r = e.response;
      if (r === "lost") request.reject(new Error("the answer was lost"));
      else if (r === "refused") request.resolve({ data: null, error: { message: "JWT expired" }, status: 401 } as BackendResponse);
      else if (r === "none") request.resolve({ data: null, error: null, status: 200 } as BackendResponse);
      else if (r === "row") request.resolve({ data: { draft_id: DRAFT, revision: 1 }, error: null, status: 200 } as BackendResponse);
      else request.resolve({ data: { draft_id: DRAFT, revision: 2 }, error: null, status: 200 } as BackendResponse);
    }
    for (let i = 0; i < 16; i += 1) await Promise.resolve();
  }
  const snapshot = () => ({
    who: name(observer.who()),
    reported: name(observer.reportedNow()),
    generation: observer.generation(),
    withdrawals: observer.withdrawals(),
    cleanupPending: observer.cleanupPending(),
    unsettledA: observer.writesUnsettled(A),
    unsettledB: observer.writesUnsettled(B),
    checks: checks.length,
    lates: lates.length,
    backends: backends.length,
    requests: requests.length,
    issued,
  });
  return { log, checks, lates, backends, requests, abortGenerations, apply, snapshot };
}

function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
const REPORTS: unknown[] = [A, B, null, GARBAGE];
const VERDICTS: Verdict[] = [
  { kind: "account", id: A },
  { kind: "account", id: B },
  { kind: "account", id: A },
  { kind: "account", id: GARBAGE },
  { kind: "nobody" },
  { kind: "unreadable" },
  { kind: "offline", stored: "reported", late: false },
  { kind: "offline", stored: "reported", late: true },
  { kind: "offline", stored: B, late: true },
  { kind: "offline", stored: A, late: false },
  { kind: "offline", stored: null, late: true },
];
const LATE: (string | null | undefined)[] = [A, B, null, GARBAGE, undefined];
const RESPONSES: Response[] = ["saved", "none", "row", "refused", "lost"];

/** The next event, chosen from what the S1 rig has outstanding (both are identical until they diverge). */
function nextEvent(pick: () => number, r: ReturnType<typeof rig>): Event {
  const choose = <T>(list: readonly T[]) => list[Math.floor(pick() * list.length)];
  for (;;) {
    const roll = pick();
    if (roll < 0.14) return { type: "report", raw: choose(REPORTS) };
    if (roll < 0.3) return { type: "issue" };
    if (roll < 0.34) return { type: "verify" };
    if (roll < 0.62 && r.checks.length > 0) return { type: "answer", at: Math.floor(pick() * r.checks.length), verdict: choose(VERDICTS) };
    if (roll < 0.68 && r.lates.length > 0) return { type: "late", at: Math.floor(pick() * r.lates.length), value: choose(LATE) };
    if (roll < 0.75 && r.backends.length > 0) return { type: "save", at: Math.floor(pick() * r.backends.length) };
    if (roll < 0.8 && r.backends.length > 0) return { type: "read", at: Math.floor(pick() * r.backends.length) };
    if (roll < 0.95 && r.requests.length > 0) return { type: "respond", at: Math.floor(pick() * r.requests.length), response: choose(RESPONSES) };
    if (roll >= 0.97) return { type: "signOut" };
  }
}

type Outcome = {
  kind: "identical" | "D-a visible" | "D-a old-news" | "UNEXPECTED";
  detail: string;
  /** Which form of the documented difference this was, for the record. */
  shape?: string;
  /** Some request in the run started with its signal already aborted (a retained token used after a switch). */
  alreadyAborted: boolean;
};

// ── The independent ordering tracker ─────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accountOf = (raw: unknown): string | null => (typeof raw === "string" && UUID.test(raw) ? raw : null);

/** What an event says to one check's answer: the account found (null: nobody), and whether it is only a hint or a refusal. */
type Planned = { ordinal: number; found: string | null; refused: boolean };
type Facts = Planned & {
  /** Nothing that makes older answers stale has happened since the check was issued. */
  current: boolean;
  reportedBefore: string | null | undefined;
  /** A stale confirmation of the account already in force: the policy ignores it (S1 did not). */
  ignoredConfirmation: boolean;
  /** Such an ignored confirmation happened after this check was issued. */
  ignoredSinceIssue: boolean;
  /** An EFFECTIVE confirmation of the reported account happened after this check was issued: its answer may be old news. */
  confirmedSince: boolean;
};

/**
 * The policy's ordering, kept by the TEST from the record's rules and the identical history of both observers, never from
 * either observer's code (B2-S2 review finding 1: the first classifier inferred staleness from a guess, so it could not tell a
 * legitimate confirmation from an ignored one). One epoch: a report that changes the reported account, any report of nobody,
 * a confirmed sign-out, any answer that hides or does not name the reported account, and any CURRENT answer that confirms it,
 * start a new epoch. A check's answer is current only if it was issued in the epoch it arrives in. A stale confirmation of
 * the account already in force changes nothing: that is D-a. Checked against S1's own `who` and `reportedNow` after every step.
 */
class Order {
  reported: string | null | undefined;
  inForce: string | null | undefined;
  private epoch = 0;
  private issuedIn = new Map<number, number>();
  private ignoredSince = new Map<number, boolean>();
  private confirmedSince = new Map<number, boolean>();

  plan(e: Event, r: ReturnType<typeof rig>): Planned | undefined {
    if (e.type === "answer") {
      const check = r.checks[e.at];
      if (!check) return undefined;
      const v = e.verdict;
      if (v.kind === "account") {
        return accountOf(v.id) !== null ? { ordinal: check.ordinal, found: v.id, refused: false } : { ordinal: check.ordinal, found: null, refused: true };
      }
      if (v.kind === "nobody") return { ordinal: check.ordinal, found: null, refused: false };
      if (v.kind === "unreadable") return { ordinal: check.ordinal, found: null, refused: true };
      // Offline: the stored session was read. It names the reported account (no observation) or another (a hint).
      const stored = v.stored === "reported" ? (this.reported ?? null) : v.stored;
      return stored === this.reported ? undefined : { ordinal: check.ordinal, found: stored, refused: true };
    }
    if (e.type === "late") {
      const late = r.lates[e.at];
      if (!late || e.value === undefined) return undefined;
      return e.value !== null && accountOf(e.value) === null
        ? { ordinal: late.ordinal, found: null, refused: true }
        : { ordinal: late.ordinal, found: e.value, refused: false };
    }
    if (e.type === "respond") {
      const request = r.requests[e.at];
      return request && e.response === "refused" ? { ordinal: request.ordinal, found: null, refused: true } : undefined;
    }
    return undefined;
  }

  facts(p: Planned): Facts {
    const issued = this.issuedIn.get(p.ordinal);
    const current = issued !== undefined && issued === this.epoch;
    return {
      ...p,
      current,
      reportedBefore: this.reported,
      ignoredConfirmation: p.found === this.reported && !current && this.inForce === this.reported,
      ignoredSinceIssue: this.ignoredSince.get(p.ordinal) === true,
      confirmedSince: this.confirmedSince.get(p.ordinal) === true,
    };
  }

  /** The reported account was effectively confirmed (put, or confirmed again, in force by a current word). */
  private confirmed() {
    for (const key of this.confirmedSince.keys()) this.confirmedSince.set(key, true);
  }

  /** The event has happened, identically in both observers; `issuedNow`: the checks it set going (settling ones included). */
  apply(e: Event, planned: Planned | undefined, cleanupPending: boolean, issuedNow: number[]) {
    if (e.type === "report") this.report(e.raw, cleanupPending);
    else if (e.type === "signOut") this.epoch += 1;
    else if (planned) {
      const f = this.facts(planned);
      if (f.ignoredConfirmation) for (const key of this.ignoredSince.keys()) this.ignoredSince.set(key, true);
      else if (!(planned.found === this.reported && !f.current)) {
        this.epoch += 1;
        this.inForce = planned.found;
        if (planned.found === this.reported) this.confirmed();
      }
    }
    for (const ordinal of issuedNow) {
      this.issuedIn.set(ordinal, this.epoch);
      this.ignoredSince.set(ordinal, false);
      this.confirmedSince.set(ordinal, false);
    }
  }

  private report(raw: unknown, cleanupPending: boolean) {
    const id = accountOf(raw);
    if (id === null) this.epoch += 1;
    if (id === this.reported && this.inForce !== undefined) return;
    const settled = this.inForce !== undefined && this.inForce !== null && this.inForce === this.reported && !cleanupPending;
    this.reported = id;
    this.epoch += 1;
    // A change away from a settled account acts at once; any other report hides and lets one settling check decide.
    const hides = id !== null && this.inForce !== undefined && !settled;
    this.inForce = hides ? null : id;
    if (!hides) this.confirmed();
  }
}

// ── Classifying a divergence ─────────────────────────────────────────────────

type Snap = ReturnType<ReturnType<typeof rig>["snapshot"]>;
type Divergence = {
  event: Event;
  before: Snap;
  facts: Facts | undefined;
  /** The check an event answers, whatever it says (used by the previous classifier only). */
  ordinal: number | undefined;
  named: string | null | undefined;
  new1: string[];
  new2: string[];
  after1: Snap;
  after2: Snap;
  olderConfirmedSince: Map<number, boolean>;
};
const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
/** Snapshots equal except the `allowed` keys, each of which must satisfy its own relation. */
function agree(a: Snap, b: Snap, allowed: Partial<{ [K in keyof Snap]: (x: Snap[K], y: Snap[K]) => boolean }>) {
  return (Object.keys(a) as (keyof Snap)[]).every((key) => {
    const rule = allowed[key] as ((x: unknown, y: unknown) => boolean) | undefined;
    return rule ? rule(a[key], b[key]) : a[key] === b[key];
  });
}
/**
 * A sighting of `account` lets every OTHER account's unsaved-save records go: the side that sighted may hold fewer, never more,
 * and the account's own record is untouched.
 */
const forgetting = (account: string, sighted: "S1" | "S2") => {
  const mine = account === A ? "unsettledA" : "unsettledB";
  const other = account === A ? "unsettledB" : "unsettledA";
  const rules: Partial<{ [K in keyof Snap]: (x: Snap[K], y: Snap[K]) => boolean }> = {
    [mine]: (x: unknown, y: unknown) => x === y,
    [other]: (x: unknown, y: unknown) => (sighted === "S1" ? !x || !!y : !y || !!x),
  };
  return rules;
};
const SETTLE_LINE = /^issue #(\d+)$/;

/**
 * THE checker. A divergence is accepted only as the documented difference D-a, with the tracker's proof of its
 * preconditions and EXACTLY its effects:
 *   (a) a stale re-confirmation of the account already in force: S1 sights it again, B2-S2 does nothing;
 *   (c) an answer that does not name the reported account, from a check issued AFTER the last effective confirmation (so it is
 *       not old news), which S1 nevertheless takes for old news because an IGNORED stale confirmation moved S1's confirmation
 *       mark past it since it was issued: S1 asks for one more check where B2-S2 asks for none. If the answer is current and
 *       names an account, B2-S2 also sights it (S1 did not: it was "old news"); a stale answer is sighted by neither.
 */
type Verdict2 = { kind: "D-a visible" | "D-a old-news"; shape: string };
function classifyStrict(d: Divergence): Verdict2 | null {
  const f = d.facts;
  if (!f) return null;
  if (f.ignoredConfirmation && f.found !== null && !f.refused) {
    if (same(d.new1, [`seen ${name(f.found)}`]) && d.new2.length === 0 && agree(d.after1, d.after2, forgetting(f.found, "S1"))) {
      return { kind: "D-a visible", shape: "(a) a stale re-confirmation of the account in force: S1 sights it again, B2-S2 does nothing" };
    }
    return null;
  }
  if (f.ignoredSinceIssue && !f.confirmedSince && f.found !== f.reportedBefore && !f.refused) {
    const first = SETTLE_LINE.exec(d.new1[0] ?? "");
    const sights = f.current && f.found !== null;
    const counted = (n: number) => ({ issued: (x: number, y: number) => x === y + n, checks: (x: number, y: number) => x === y + n });
    const answer = f.current ? (f.found === null ? "a current answer of nobody" : "a current answer naming an account") : "a stale answer";
    const reported = f.reportedBefore === null ? "nobody reported" : "an account reported";
    if (
      first &&
      Number(first[1]) === d.after1.issued &&
      (sights ? d.new2[0] === `seen ${name(f.found)}` && same(d.new1.slice(1), d.new2.slice(1)) : same(d.new1.slice(1), d.new2)) &&
      agree(d.after1, d.after2, { ...counted(1), ...(sights ? forgetting(f.found!, "S2") : {}) })
    ) {
      return { kind: "D-a old-news", shape: `(c) ${answer}, ${reported}: S1 asks for one more check, B2-S2 ${sights ? "sights the account instead" : "asks for none"}` };
    }
    // S1 wanted its check too, but one settling check was already running, which absorbs the request: nothing is visible
    // in S1 at all, while B2-S2 sights the account. (Only this direction: a check S1 never made cannot be a divergence.)
    if (!first && sights && d.new2[0] === `seen ${name(f.found)}` && same(d.new1, d.new2.slice(1)) && agree(d.after1, d.after2, { ...counted(0), ...forgetting(f.found!, "S2") })) {
      return { kind: "D-a old-news", shape: `(c) ${answer}, ${reported}: S1's request for one more check is absorbed by one already running, B2-S2 sights the account` };
    }
  }
  return null;
}

/**
 * The checker as it was (37ec3c2), kept ONLY to show what it tolerated (the two hypothetical regressions below). It infers
 * staleness from a guess: "some older check answered while the reported account was in force".
 */
function classifyLoose(d: Divergence): "D-a visible" | "D-a old-news" | null {
  const without = (lines: string[], prefix: string) => lines.filter((line) => !line.startsWith(prefix));
  const inForce = d.before.who !== "-" && d.before.who === d.before.reported;
  const rest = (keys: (keyof Snap)[]) => agree(d.after1, d.after2, Object.fromEntries(keys.map((key) => [key, () => true])));
  if (
    d.ordinal !== undefined &&
    inForce &&
    d.named !== undefined &&
    name(d.named) === d.before.who &&
    same(without(d.new1, "seen "), d.new2) &&
    d.new1.some((line) => line === `seen ${d.before.who}`) &&
    rest(["unsettledA", "unsettledB"])
  ) {
    return "D-a visible";
  }
  if (
    d.ordinal !== undefined &&
    d.olderConfirmedSince.get(d.ordinal) === true &&
    same(without(d.new1, "issue "), without(d.new2, "seen ")) &&
    d.new1.some((line) => line.startsWith("issue ")) !== d.new2.some((line) => line.startsWith("issue ")) &&
    rest(["checks", "unsettledA", "unsettledB"])
  ) {
    return "D-a old-news";
  }
  return null;
}

/** The check (by issue ordinal) whose answer an event delivers, if it delivers one. */
function answeringOrdinal(e: Event, r: ReturnType<typeof rig>): number | undefined {
  if (e.type === "answer") return r.checks[e.at]?.ordinal;
  if (e.type === "late") return r.lates[e.at]?.ordinal;
  if (e.type === "respond") return r.requests[e.at]?.ordinal;
  return undefined;
}

type Options = {
  /** Runs B2-S2 with one deliberate break (see `Mutant`). */
  mutant?: Mutant;
  /** "strict" (default) is the checker; "loose" is the previous one, kept to show what it tolerated. */
  classifier?: "strict" | "loose";
  /** A fixed sequence of events instead of a seeded random one. */
  script?: Event[];
};

async function compare(seed: number, steps: number, options: Options = {}): Promise<Outcome> {
  const s1 = rig(createS1);
  const s2 = rig(createS2, options.mutant);
  const order = new Order();
  const pick = random(seed);
  const history: string[] = [];
  /** For the PREVIOUS classifier only: whether an older check answered while the reported account was in force. */
  const olderConfirmedSince = new Map<number, boolean>();
  const finish = (kind: Outcome["kind"], detail: string, shape?: string): Outcome => ({ kind, detail, shape, alreadyAborted: history.some((line) => line.includes("already aborted")) });
  const total = options.script ? options.script.length : steps;
  for (let step = 0; step < total; step += 1) {
    const event = options.script ? options.script[step] : nextEvent(pick, s1);
    const before = s1.snapshot();
    const planned = order.plan(event, s1);
    const facts = planned ? order.facts(planned) : undefined;
    const ordinal = answeringOrdinal(event, s1);
    const named = event.type === "answer" && event.verdict.kind === "account" ? event.verdict.id : event.type === "late" ? event.value : undefined;
    const [from1, from2] = [s1.log.length, s2.log.length];
    await s1.apply(event);
    await s2.apply(event);
    const [new1, new2] = [s1.log.slice(from1), s2.log.slice(from2)];
    const [after1, after2] = [s1.snapshot(), s2.snapshot()];
    history.push(`${step}: ${describeEvent(event)}  S1 ${JSON.stringify(new1)}  S2 ${JSON.stringify(new2)}`);
    const trace = () => `seed ${seed}, step ${step}\n${history.join("\n")}\nS1 after ${JSON.stringify(after1)}\nS2 after ${JSON.stringify(after2)}`;
    if (!same(new1, new2) || !same(after1, after2)) {
      const divergence: Divergence = { event, before, facts, ordinal, named, new1, new2, after1, after2, olderConfirmedSince };
      const loose = options.classifier === "loose" ? classifyLoose(divergence) : undefined;
      const verdict = options.classifier === "loose" ? (loose ? { kind: loose, shape: "(previous checker)" } : null) : classifyStrict(divergence);
      return verdict ? finish(verdict.kind, trace(), verdict.shape) : finish("UNEXPECTED", trace());
    }
    order.apply(event, planned, before.cleanupPending, new1.flatMap((line) => SETTLE_LINE.exec(line)?.[1] ?? []).map(Number));
    // The tracker must agree with S1 on what is in force and reported after every identical step, or it proves nothing.
    assert.equal(name(order.reported), after1.reported, `the ordering tracker lost the reported account\n${trace()}`);
    assert.equal(name(order.inForce), after1.who, `the ordering tracker lost the account in force\n${trace()}`);
    // Bookkeeping for the previous classifier, from the identical history.
    for (const line of new1) if (line.startsWith("issue #")) olderConfirmedSince.set(Number(line.slice(7)), false);
    if (ordinal !== undefined && before.who !== "-" && before.who === before.reported) {
      for (const [other] of olderConfirmedSince) if (other > ordinal) olderConfirmedSince.set(other, true);
    }
  }
  return finish("identical", "");
}

const RUNS = Number(process.env.B2_DIFFERENTIAL_RUNS ?? 1500);

describe("B2-S2 observer against the frozen S1 observer, same adversarial sequences", () => {
  test(`${RUNS} runs of 60 events: identical, or the documented difference D-a and nothing else`, async (t) => {
    const tally: Record<string, number> = { identical: 0, "D-a visible": 0, "D-a old-news": 0, alreadyAborted: 0 };
    const unexpected: string[] = [];
    const shapes: Record<string, number> = {};
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const outcome = await compare(seed, 60);
      if (outcome.alreadyAborted) tally.alreadyAborted += 1;
      if (outcome.shape) shapes[outcome.shape] = (shapes[outcome.shape] ?? 0) + 1;
      if (outcome.kind === "UNEXPECTED") unexpected.push(outcome.detail);
      else tally[outcome.kind] += 1;
      // B2_DIFFERENTIAL_TRACE=1 prints every documented divergence in full, for review.
      if (process.env.B2_DIFFERENTIAL_TRACE && outcome.kind !== "identical" && outcome.kind !== "UNEXPECTED") {
        t.diagnostic(`${outcome.kind}\n${outcome.detail}`);
      }
    }
    t.diagnostic(`outcomes: ${JSON.stringify(tally)}`);
    t.diagnostic(`shapes: ${JSON.stringify(shapes, null, 1)}`);
    // Every rejection, in one line each (seed, step, the divergent step), so none hides behind "the first".
    for (const detail of unexpected) {
      const lines = detail.split("\n");
      t.diagnostic(`REJECTED ${lines[0]} :: ${lines.at(-3)}`);
    }
    assert.deepEqual(unexpected.slice(0, 1), [], `${unexpected.length} run(s) diverged in an undocumented way; the first:\n`);
    // Not vacuous: most runs are fully identical, the documented difference really is exercised in BOTH forms, and
    // requests that start already aborted really occur.
    assert.ok(tally.identical > RUNS / 2, `too few identical runs: ${JSON.stringify(tally)}`);
    assert.ok(tally["D-a visible"] > 0, `D-a (a) was never exercised: ${JSON.stringify(tally)}`);
    assert.ok(tally["D-a old-news"] > 0 || RUNS < 3000, `D-a (c) was never exercised: ${JSON.stringify(tally)}`);
    assert.ok(tally.alreadyAborted > 0, `no request ever started already aborted: ${JSON.stringify(tally)}`);
  });
});

// ── The checker has teeth (B2-S2 review finding 1) ───────────────────────────

const answerAs = (at: number, id: string): Event => ({ type: "answer", at, verdict: { kind: "account", id } });
/** Codex's first counterexample: a fresh check answers for the account in force, and an implementation swallows the sighting. */
const FRESH_CONFIRMATION: Event[] = [{ type: "report", raw: A }, { type: "issue" }, answerAs(0, A)];
/**
 * Codex's second: C1 legitimately confirms A (a new epoch), so C2, issued before it, is stale when it answers B. Both
 * observers must hide and ask for one more check; an implementation that omits it is wrong.
 */
const LEGITIMATE_CONFIRMATION_FIRST: Event[] = [{ type: "report", raw: A }, { type: "issue" }, { type: "issue" }, answerAs(0, A), answerAs(0, B)];

describe("the divergence checker accepts the documented difference D-a and nothing else", () => {
  for (const [what, script] of [["a fresh confirmation", FRESH_CONFIRMATION], ["a legitimate confirmation, then an older check's answer", LEGITIMATE_CONFIRMATION_FIRST]] as const) {
    test(`control: B2-S2 behaves exactly as S1 for ${what}`, async () => {
      for (const classifier of ["strict", "loose"] as const) assert.equal((await compare(0, 0, { script, classifier })).kind, "identical");
    });
  }

  test("a swallowed same-account sighting after a FRESH confirmation: the previous checker tolerated it, this one rejects it", async () => {
    const loose = await compare(0, 0, { script: FRESH_CONFIRMATION, mutant: "suppress-same-account-sightings", classifier: "loose" });
    assert.equal(loose.kind, "D-a visible", "the previous checker called this the documented difference");
    const strict = await compare(0, 0, { script: FRESH_CONFIRMATION, mutant: "suppress-same-account-sightings" });
    assert.equal(strict.kind, "UNEXPECTED");
    assert.match(strict.detail, /S1 \["seen A"\]\s+S2 \[\]/, "S1 sighted the account again, the broken observer did not");
  });

  test("an omitted settling check after a LEGITIMATE confirmation: the previous checker tolerated it, this one rejects it", async () => {
    const loose = await compare(0, 0, { script: LEGITIMATE_CONFIRMATION_FIRST, mutant: "drop-settling-checks", classifier: "loose" });
    assert.equal(loose.kind, "D-a old-news", "the previous checker called this the documented difference");
    const strict = await compare(0, 0, { script: LEGITIMATE_CONFIRMATION_FIRST, mutant: "drop-settling-checks" });
    assert.equal(strict.kind, "UNEXPECTED");
  });

  test("in random runs each broken observer is caught (the unbroken one is the main test above)", async (t) => {
    for (const mutant of ["suppress-same-account-sightings", "drop-settling-checks"] as const) {
      let caught = 0;
      for (let seed = 1; seed <= 300; seed += 1) if ((await compare(seed, 60, { mutant })).kind === "UNEXPECTED") caught += 1;
      t.diagnostic(`${mutant}: caught in ${caught} of 300 runs`);
      // (Many runs end first on a legitimate D-a divergence, before the broken behaviour shows: the count is not 300.)
      assert.ok(caught > 50, `${mutant}: caught in only ${caught} of 300 runs`);
    }
  });
});

// ── Requests that start already aborted, and sign-out timing ─────────────────

describe("what a retained token can do after a switch, and when a confirmed sign-out becomes visible", () => {
  const SWITCHED_AWAY: Event[] = [{ type: "report", raw: A }, { type: "issue" }, answerAs(0, A), { type: "report", raw: B }, { type: "read", at: 0 }];

  test("a token obtained for A, used after the tab switched to B, starts already aborted, identically in both", async () => {
    const result = await compare(0, 0, { script: SWITCHED_AWAY });
    assert.equal(result.kind, "identical");
    assert.equal(result.alreadyAborted, true, "the request really started with an aborted signal");
  });

  test("D-b: a synchronous abort listener reading generation() during a confirmed sign-out sees the NEW value in B2-S2, the old in S1", async () => {
    const script: Event[] = [{ type: "report", raw: A }, { type: "issue" }, answerAs(0, A), { type: "save", at: 0 }, { type: "signOut" }];
    const [s1, s2] = [rig(createS1), rig(createS2)];
    for (const event of script.slice(0, -1)) {
      await s1.apply(event);
      await s2.apply(event);
    }
    const generation = s1.snapshot().generation;
    assert.equal(s2.snapshot().generation, generation);
    await s1.apply(script.at(-1)!);
    await s2.apply(script.at(-1)!);
    assert.deepEqual(s1.abortGenerations, [generation], "S1 aborts first, then moves the generation");
    assert.deepEqual(s2.abortGenerations, [generation + 1], "B2-S2 moves the state first, then aborts");
    // Nothing else differs: afterwards the two agree, and the request was aborted in both.
    assert.equal(s1.snapshot().generation, generation + 1);
    assert.deepEqual(s1.snapshot(), s2.snapshot());
    assert.ok(s1.log.includes("abort request 1") && s2.log.includes("abort request 1"));
  });
});
