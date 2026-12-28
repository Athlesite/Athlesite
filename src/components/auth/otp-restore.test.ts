import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { MARKER_LIFE_MS, clearOtpMarker, readOtpMarker, writeOtpMarker } from "@/components/auth/otp-marker";
import { hasOtpSendStarted, initialOtpState, otpReducer, type OtpAction } from "@/components/auth/otpMachine";
import { sendEmailOtp } from "@/lib/supabase/auth";

/** Coming back to the code step after a reload, and a code for an athlete who already has an account. */

const run = (...actions: OtpAction[]) => actions.reduce(otpReducer, initialOtpState);
const SIGNED_OUT: OtpAction = { type: "SESSION_CHECKED", email: null };

describe("the note that a code was sent", () => {
  const held = new Map<string, string>();
  beforeEach(() => {
    held.clear();
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) } });
  });

  it("holds a time and which way in it was, and nothing about who", () => {
    writeOtpMarker("k", { at: 1000, newAccount: false, email: "someone@example.test", code: "12345678" } as never);
    assert.deepEqual(JSON.parse(held.get("k")!), { at: 1000, newAccount: false });
    assert.deepEqual(readOtpMarker("k", 2000), { at: 1000, newAccount: false });
    clearOtpMarker("k");
    assert.equal(readOtpMarker("k", 2000), null);
  });
  it("is forgotten after its time, and never believed when it is from the future or not a note", () => {
    writeOtpMarker("k", { at: 1000, newAccount: true });
    assert.ok(readOtpMarker("k", 1000 + MARKER_LIFE_MS));
    assert.equal(readOtpMarker("k", 1001 + MARKER_LIFE_MS), null);
    assert.equal(readOtpMarker("k", 999), null);
    for (const text of ["", "null", "[]", "{", '{"at":"1000","newAccount":true}', '{"at":1000}']) { held.set("k", text); assert.equal(readOtpMarker("k", 2000), null, text); }
  });
  it("costs nothing but the restoring when the browser keeps no storage", () => {
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, get() { throw new Error("blocked"); } });
    writeOtpMarker("k", { at: 1, newAccount: true });
    clearOtpMarker("k");
    assert.equal(readOtpMarker("k"), null);
  });
});

describe("the restored code step", () => {
  const restored = run(SIGNED_OUT, { type: "RESTORED", at: 5000 });
  it("shows the code box, knows no address, keeps the wait before another code, and keeps the age answer locked", () => {
    assert.deepEqual([restored.status, restored.email, restored.lastSentAt, restored.restored], ["collectingCode", "", 5000, true]);
    assert.equal(hasOtpSendStarted(restored), true);
  });
  it("comes only after the session check, and never over a code just sent or an account signed in", () => {
    assert.equal(run({ type: "RESTORED", at: 1 }).status, initialOtpState.status);
    assert.equal(run({ type: "SESSION_CHECKED", email: "a@example.test" }, { type: "RESTORED", at: 1 }).restored, false);
    const sent = run(SIGNED_OUT, { type: "EMAIL_CHANGED", value: "a@example.test" }, { type: "SEND_STARTED" }, { type: "SEND_SUCCEEDED", at: 9 });
    assert.equal(otpReducer(sent, { type: "RESTORED", at: 1 }).lastSentAt, 9);
  });
  it("keeps both boxes when another send fails, and starts over when the athlete asks to", () => {
    const failed = [{ type: "EMAIL_CHANGED", value: "a@example.test" }, { type: "SEND_STARTED" }, { type: "SEND_FAILED", message: "no" }].reduce((s, a) => otpReducer(s, a as OtpAction), restored);
    assert.deepEqual([failed.status, failed.email, failed.error], ["collectingCode", "a@example.test", "no"]);
    const again = otpReducer(restored, { type: "CHANGE_EMAIL" });
    assert.deepEqual([again.status, again.restored, again.lastSentAt], ["collectingEmail", false, null]);
  });
});

describe("a code for someone who has an account", () => {
  const send = async (options: { createAccount?: boolean } | undefined, error: unknown) => {
    const asked: unknown[] = [];
    const client = () => ({ auth: { signInWithOtp: async (given: unknown) => { asked.push(given); return { error }; } } });
    return { result: await sendEmailOtp(" a@example.test ", options, client as never), asked };
  };
  const UNKNOWN = { code: "otp_disabled", message: "Signups not allowed for otp" };

  it("never makes an account, and answers an unknown address exactly like a known one", async () => {
    const known = await send({ createAccount: false }, null);
    const unknown = await send({ createAccount: false }, UNKNOWN);
    assert.deepEqual(known.asked, [{ email: "a@example.test", options: { shouldCreateUser: false } }]);
    assert.deepEqual(unknown.result, known.result);
  });
  it("still says so when nothing was sent for another reason", async () => {
    assert.equal((await send({ createAccount: false }, { status: 429, message: "rate limit" })).result.ok, false);
    assert.equal((await send(undefined, UNKNOWN)).result.ok, false, "and in onboarding, which does make accounts, the refusal is a failure");
  });
  it("onboarding makes the account by sending, as before", async () => {
    assert.deepEqual((await send(undefined, null)).asked, [{ email: "a@example.test", options: { shouldCreateUser: true } }]);
  });
});
