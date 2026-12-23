/** What the deletion tool tells whoever runs it, and its exit code. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { report } from "./report.mjs";

const UID = "11111111-1111-4111-8111-111111111111";
const inventory = { operationId: "op-test-000000001", uid: UID, environment: "0123456789abcdef" };
function say(result, options) {
  const lines = [];
  const print = (line) => lines.push(line);
  const code = report({ steps: [], inventory, ...result }, { ...options, print, printError: print });
  return { code, text: lines.join("\n") };
}
const COMPLETE = /verified complete/i;
const done = { ok: true, checkpoint: "verified-complete", complete: true, verdict: { publicState: "absent", clean: true } };

describe("what the deletion tool reports (PUB-002F)", () => {
  test("complete: said once, after the verification, and exit code 0", () => {
    const { code, text } = say(done);
    assert.equal(code, 0);
    assert.match(text, /VERIFICATION[^]*verified complete/);
    assert.doesNotMatch(text, /NOT COMPLETE/);
  });

  // A stored checkpoint is what an earlier run concluded. It says nothing about this one.
  for (const [name, result] of [
    ["the stored checkpoint says complete, but this verification failed", { ...done, verdict: { clean: false } }],
    ["the stored checkpoint says complete, and nothing was verified now", { ...done, verdict: undefined }],
    ["the stored checkpoint says complete, but the run does not", { ...done, complete: undefined }],
    ["an owner verification, however clean", { ok: true, checkpoint: "profile-absent", verdict: { clean: true } }],
    ["an owner verification of an operation recorded as complete", { ok: true, checkpoint: "verified-complete", verdict: { clean: true } }],
    ["the handoff", { ok: true, checkpoint: "profile-absent", handoff: { uid: UID, resumeWith: "--mode verify-public" } }],
    ["a step finished, others left", { ok: true, checkpoint: "media-absent" }],
    ["clean is not exactly true", { ...done, verdict: { clean: "yes" } }],
    ["a refusal", { ok: false, refusal: "LOCK_HELD", heldBy: "op-other", checkpoint: "verified-complete" }],
    ["a refusal that carries a verdict", { ...done, ok: false, refusal: "STILL_PUBLIC" }],
  ]) {
    test(`${name}: NOT COMPLETE, exit code 1, and never the word`, () => {
      const { code, text } = say(result);
      assert.equal(code, 1);
      assert.match(text, /NOT COMPLETE/);
      assert.doesNotMatch(text, COMPLETE);
      assert.doesNotMatch(text, /may now be discarded/);
    });
  }

  test("the handoff names the exact account, and says what is left", () => {
    const { text } = say({ ok: true, checkpoint: "profile-absent", handoff: { uid: UID, resumeWith: "--mode verify-public" } });
    assert.match(text, new RegExp(`${UID}[^]*verify-public[^]*NOT COMPLETE`));
  });

  test("a plan changed nothing, says so, and claims nothing else", () => {
    const objects = Array.from({ length: 25 }, (_, n) => `${UID}/hero/${n}.jpg`);
    const plan = { ok: true, plan: true, checkpoint: "bound", objects };
    const short = say(plan);
    assert.equal(short.code, 0);
    assert.match(short.text, /PLAN \(nothing was changed\)[^]*and 5 more/);
    assert.doesNotMatch(short.text, COMPLETE);
    assert.match(say(plan, { fullKeys: true }).text, new RegExp(objects[24]));
    assert.match(say({ ...plan, steps: ["execute would be refused [X]: y"] }).text, /execute would be refused \[X\]/);
  });
});
