/**
 * B2-S2: the pure account-transition rules (draft-identity-state.ts), one rule at a time, and the one documented
 * difference from S1 (D-a) as named scenarios taken from the differential's traces (draft-identity.differential.test.ts).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  answered,
  initialIdentityState,
  isCurrent,
  issueCheck,
  reportedAs,
  signedOut,
  type CheckStamp,
  type IdentityEffect,
  type IdentityState,
} from "@/lib/draft-identity-state";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A tiny driver: the state, and every effect so far. */
function tab() {
  let state: IdentityState = initialIdentityState();
  const effects: IdentityEffect[] = [];
  const kinds = () => effects.map((e) => (e.type === "sight" ? `sight ${e.userId === A ? "A" : "B"}` : e.type));
  return {
    get state() {
      return state;
    },
    issue: (): CheckStamp => issueCheck(state),
    report(id: string | null, cleanupPending = false) {
      const t = reportedAs(state, id, cleanupPending);
      state = t.state;
      effects.push(...t.effects);
      if (t.settleAfter) effects.push({ type: "settle" });
      return t;
    },
    answer(check: CheckStamp, found: string | null, refused = false, othersSettling = false) {
      const from = effects.length;
      const t = answered(state, check, found, refused, othersSettling);
      state = t.state;
      effects.push(...t.effects);
      return effects.slice(from).map((e) => (e.type === "sight" ? `sight ${e.userId === A ? "A" : "B"}` : e.type));
    },
    signOut() {
      const t = signedOut(state);
      state = t.state;
      effects.push(...t.effects);
    },
    kinds,
    clear: () => void (effects.length = 0),
  };
}

describe("the pure account-transition rules", () => {
  test("pure: the input state is never changed", () => {
    const before = initialIdentityState();
    const frozen = JSON.stringify(before);
    reportedAs(before, A, false);
    answered(before, issueCheck(before), B, false, false);
    signedOut(before);
    assert.equal(JSON.stringify(before), frozen);
  });

  test("the first report puts its account in force and sights it", () => {
    const t = tab();
    t.report(A);
    assert.equal(t.state.inForce, A);
    assert.equal(t.state.reported, A);
    assert.deepEqual(t.kinds(), ["sight A", "change"]);
  });

  test("a current answer naming another account hides, sights it, withdraws, and starts a new epoch", () => {
    const t = tab();
    t.report(A);
    const check = t.issue();
    const epoch = t.state.epoch;
    assert.deepEqual(t.answer(check, B), ["sight B", "withdraw", "change"]);
    assert.equal(t.state.inForce, B);
    assert.equal(t.state.reported, A, "an answer never changes what is reported");
    assert.ok(t.state.epoch > epoch);
  });

  test("a STALE answer naming another account hides at once but drops nothing", () => {
    const t = tab();
    t.report(A);
    const old = t.issue();
    t.answer(t.issue(), A); // a newer confirmation: a new epoch
    assert.equal(isCurrent(t.state, old), false);
    assert.deepEqual(t.answer(old, B), ["withdraw", "change", "settle"], "hidden; no sighting; old news, so one fresh check");
    assert.equal(t.state.inForce, B);
  });

  test("nobody, or a refused/unverified answer, hides and never sights", () => {
    for (const [found, refused] of [[null, false], [null, true], [B, true]] as const) {
      const t = tab();
      t.report(A);
      const effects = t.answer(t.issue(), found, refused);
      assert.ok(!effects.some((e) => e.startsWith("sight")), `${String(found)} refused=${refused}`);
      assert.equal(t.state.inForce, found);
    }
  });

  test("a stale answer naming the reported account never restores it; it asks for one fresh check", () => {
    const t = tab();
    t.report(A);
    const old = t.issue();
    t.answer(t.issue(), B); // hides A
    assert.deepEqual(t.answer(old, A), ["settle"]);
    assert.equal(t.state.inForce, B, "still hidden");
  });

  test("a current answer naming the reported account restores it and sights it, withdrawing nothing", () => {
    const t = tab();
    t.report(A);
    t.answer(t.issue(), B);
    assert.deepEqual(t.answer(t.issue(), A), ["sight A", "change"]);
    assert.equal(t.state.inForce, A);
  });

  test("its own earlier unverified hint does not make a check's late verified answer stale (B2 review 7)", () => {
    const t = tab();
    t.report(A);
    const check = t.issue();
    t.answer(check, B, true); // the stored session names B: hide, drop nothing
    assert.equal(isCurrent(t.state, check), false);
    assert.deepEqual(t.answer(check, B), ["sight B"], "the late Auth answer naming B is current: it drops");
  });

  test("...but anything else since its hint makes it stale", () => {
    const t = tab();
    t.report(A);
    const check = t.issue();
    t.answer(check, B, true);
    t.report(null); // any other ordering event
    assert.ok(!t.answer(check, B).includes("sight B"));
  });

  test("every report of nobody, a repeated one included, starts a new epoch (B2 review 13)", () => {
    const t = tab();
    t.report(null);
    const check = t.issue();
    const repeated = t.report(null);
    assert.equal(repeated.repeated, true);
    assert.equal(isCurrent(t.state, check), false);
  });

  test("a repeated report of the same account is no ordering event; if another account is in force it asks for a check", () => {
    const t = tab();
    t.report(A);
    const check = t.issue();
    t.answer(t.issue(), B);
    t.clear();
    const epoch = t.state.epoch;
    const r = t.report(A);
    assert.equal(r.repeated, true);
    assert.equal(r.settleAfter, true);
    assert.equal(t.state.epoch, epoch);
    void check;
  });

  test("a report of another account while one is SETTLED acts at once: sight, drop, load afresh (founder decision 3)", () => {
    const t = tab();
    t.report(A);
    t.clear();
    const r = t.report(B);
    assert.deepEqual(t.kinds(), ["sight B", "withdraw", "change"]);
    assert.equal(r.settleAfter, false);
    assert.equal(t.state.inForce, B);
  });

  test("a report while NOT settled hides, drops nothing, and lets one settling check decide (B2 report trust)", () => {
    for (const unsettled of ["hidden", "cleanup pending"] as const) {
      const t = tab();
      t.report(A);
      if (unsettled === "hidden") t.answer(t.issue(), null);
      t.clear();
      const r = t.report(B, unsettled === "cleanup pending");
      assert.ok(!t.kinds().some((e) => e.startsWith("sight")), unsettled);
      assert.equal(t.state.inForce, null);
      assert.equal(r.settleAfter, true);
    }
  });

  test("a confirmed sign-out withdraws, starts a new epoch and a new generation", () => {
    const t = tab();
    t.report(A);
    const check = t.issue();
    const { generation, withdrawals } = t.state;
    t.signOut();
    assert.equal(t.state.withdrawals, withdrawals + 1);
    assert.equal(t.state.generation, generation + 1);
    assert.equal(isCurrent(t.state, check), false);
    assert.deepEqual(t.answer(check, A), [], "a check from before the sign-out restores nothing");
  });

  test("an answer while another settling check is out asks for one more (B1 review 5)", () => {
    const t = tab();
    t.report(A);
    assert.ok(t.answer(t.issue(), null, false, true).includes("settle"));
  });
});

describe("D-a, the one documented difference from S1, as replayed from the differential", () => {
  test("(a) seed 22: a check from before a settled report confirms the reported account: nothing happens (S1 re-sighted)", () => {
    const t = tab();
    t.report(B);
    const before = t.issue();
    t.report(A); // settled on B: decision 3 puts A in force and sights it
    const generation = t.state.generation;
    assert.deepEqual(t.answer(before, A), [], "S1: [sight A], a redundant drop; S2: nothing");
    assert.equal(t.state.inForce, A, "A stays in force");
    assert.equal(t.state.generation, generation, "no ticket is invalidated");
  });

  test("(a) seeds 148 and 162: of two overlapping confirmations, only the newer one counts", () => {
    const t = tab();
    t.report(A);
    t.answer(t.issue(), null); // hide
    const older = t.issue();
    const newer = t.issue();
    assert.deepEqual(t.answer(newer, A), ["sight A", "change"]);
    assert.deepEqual(t.answer(older, A), [], "S1: [sight A]; S2: nothing");
  });

  test("(c) seed 181: a contrary answer from a check issued after the LAST real confirmation is current evidence", () => {
    const t = tab();
    t.report(null);
    const older = t.issue();
    const confirming = t.issue();
    t.answer(confirming, null, true); // confirms nobody, current: a new epoch
    const newer = t.issue();
    // The older check's malformed success: S1 took it as a fresh confirmation (moving its mark past `newer`); S2 ignores it.
    assert.deepEqual(t.answer(older, null, true), []);
    // `newer` was issued after everything that said otherwise, so its Auth answer naming A is current: hide (A is not
    // reported, so nothing of A is shown) and sight A. S1: hide, no sighting, one settling check (then the sighting).
    assert.deepEqual(t.answer(newer, A), ["sight A", "withdraw", "change"]);
    assert.equal(t.state.reported, null, "nobody is reported: nothing private can be shown");
  });

  test("(c) never on an UNVERIFIED answer: a refused or stored-session answer from that check still drops nothing", () => {
    const t = tab();
    t.report(null);
    const older = t.issue();
    const confirming = t.issue();
    t.answer(confirming, null, true);
    const newer = t.issue();
    t.answer(older, null, true);
    assert.ok(!t.answer(newer, A, true).some((e) => e.startsWith("sight")));
  });
});
