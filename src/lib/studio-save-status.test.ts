import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { AutosaveBlock, AutosavePhase, AutosaveSnapshot } from "@/lib/draft-autosave";
import { toStudioStatus } from "@/lib/studio-save-status";

const snap = (over: Partial<AutosaveSnapshot> = {}): AutosaveSnapshot => ({
  phase: "saved",
  blocked: null,
  participation: null,
  unsaved: {},
  held: {},
  problems: [],
  unconfirmed: [],
  revision: 1,
  ...over,
});

describe("saved means saved", () => {
  test("only a settled snapshot reads as saved", () => {
    const phases: AutosavePhase[] = ["unsaved", "saving", "invalid", "uncertain", "conflict", "blocked", "closed"];
    for (const phase of phases) {
      const status = toStudioStatus(snap({ phase, blocked: phase === "blocked" ? "offline" : null }));
      assert.notEqual(status.studioState, "saved", phase);
      assert.notEqual(status.kind, "saved", phase);
      assert.equal(status.confirmed, false, phase);
    }
    assert.equal(toStudioStatus(snap()).studioState, "saved");
  });

  test("every state that needs the athlete is an error, and the ones still moving are saving", () => {
    const moving = ["unsaved", "saving"] as const;
    for (const phase of moving) assert.equal(toStudioStatus(snap({ phase })).studioState, "saving");
    for (const phase of ["invalid", "uncertain", "conflict", "closed"] as const) {
      assert.equal(toStudioStatus(snap({ phase })).studioState, "error", phase);
    }
  });

  test("a mock is never described as stored on a server", () => {
    const real = toStudioStatus(snap(), { mock: false });
    const mock = toStudioStatus(snap(), { mock: true });
    assert.equal(real.confirmed, true);
    assert.equal(mock.confirmed, false, "a mock save is not confirmed by a server");
    assert.match(mock.text, /mock: not on a server/);
    assert.equal(mock.mock, true);
  });

  test("the short label never says saved unless it is", () => {
    for (const phase of ["unsaved", "saving", "invalid", "uncertain", "conflict", "blocked", "closed"] as const) {
      const status = toStudioStatus(snap({ phase, blocked: phase === "blocked" ? "offline" : null }), { mock: true, notStored: ["a"] });
      assert.doesNotMatch(status.short, /^(draft )?saved/i, phase);
    }
    assert.equal(toStudioStatus(snap(), { mock: true }).short, "Saved (mock)");
    assert.equal(toStudioStatus(snap(), { mock: true, notStored: ["a", "b"] }).short, "Saved (mock) · 2 not stored");
    assert.equal(toStudioStatus(snap()).short, "Draft saved");
    // "Last save not found" and "Not sure your last change saved" are not claims of success.
    assert.doesNotMatch(toStudioStatus(snap({ phase: "uncertain" })).short, /^saved|draft saved/i);
  });

  test("fields with nowhere to be saved are said out loud beside 'saved'", () => {
    const status = toStudioStatus(snap(), { notStored: ["jerseyNumber", "stats"] });
    assert.equal(status.studioState, "saved");
    assert.match(status.text, /with exceptions/);
    assert.match(status.detail, /2 Studio fields have nowhere to be saved yet: jerseyNumber, stats/);
    assert.deepEqual(status.notStored, ["jerseyNumber", "stats"]);
  });
});

describe("what each state says and offers", () => {
  const cases: [Partial<AutosaveSnapshot>, string, string[]][] = [
    [{ phase: "conflict" }, "conflict", ["resolve-conflict"]],
    [{ phase: "uncertain" }, "checking", []],
    [{ phase: "blocked", blocked: "signed-out" }, "signed-out", ["recheck"]],
    [{ phase: "blocked", blocked: "account-changed" }, "account-changed", ["recheck"]],
    [{ phase: "blocked", blocked: "not-eligible", participation: "not_invited" }, "not-invited", ["retry"]],
    [{ phase: "blocked", blocked: "not-eligible", participation: "revoked" }, "not-eligible", ["retry"]],
    [{ phase: "blocked", blocked: "offline" }, "offline", ["retry"]],
    [{ phase: "blocked", blocked: "not-available" }, "not-available", ["retry"]],
    [{ phase: "blocked", blocked: "not-confirmed" }, "not-confirmed", ["retry"]],
    [{ phase: "invalid", held: { bio: "x" } }, "invalid", []],
  ];
  for (const [over, kind, actions] of cases) {
    test(`${kind}`, () => {
      const status = toStudioStatus(snap(over));
      assert.equal(status.kind, kind);
      assert.deepEqual(status.actions, actions);
      assert.ok(status.text.length > 0 && status.detail.length > 0);
    });
  }

  test("a blocked state says the edits are kept and nothing is sent", () => {
    for (const blocked of ["signed-out", "account-changed", "offline", "not-confirmed"] as AutosaveBlock[]) {
      const status = toStudioStatus(snap({ phase: "blocked", blocked, unsaved: { bio: "x" } }));
      assert.match(status.detail, /kept/, blocked);
    }
  });

  test("pending changes are named the way the Studio names them", () => {
    const status = toStudioStatus(snap({ phase: "unsaved", unsaved: { first_name: "A", social_instagram: "@a" } }));
    assert.deepEqual(status.pending, ["firstName", "social.instagram"]);
  });

  test("no draft, and no snapshot yet", () => {
    assert.equal(toStudioStatus(null, { noDraft: true }).kind, "no-draft");
    assert.equal(toStudioStatus(null, { noDraft: true }).studioState, "error");
    assert.equal(toStudioStatus(null).studioState, "saving");
  });
});

describe("problems found before sending", () => {
  test("a problem the athlete must fix is never saved or unsaved, whatever the controller says", () => {
    for (const phase of ["saved", "unsaved", "invalid"] as const) {
      const status = toStudioStatus(snap({ phase }), { issues: ['Video 2 "Old one": Use https:// at the start.'] });
      assert.equal(status.kind, "invalid", phase);
      assert.equal(status.studioState, "error", phase);
      assert.equal(status.confirmed, false);
      assert.match(status.detail, /Video 2 "Old one": Use https:\/\//);
      assert.match(status.detail, /kept here and not saved/);
      assert.deepEqual(status.issues, ['Video 2 "Old one": Use https:// at the start.']);
    }
  });

  test("no problems leaves every state as it was", () => {
    assert.equal(toStudioStatus(snap(), { issues: [] }).kind, "saved");
    assert.deepEqual(toStudioStatus(snap()).issues, []);
  });

  test("a block is still a block: the problems do not hide why nothing is sent", () => {
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "offline" }), { issues: ["x."] }).kind, "offline");
    assert.equal(toStudioStatus(snap({ phase: "conflict" }), { issues: ["x."] }).kind, "conflict");
  });

  test("the committed status is named in the saved detail and the draft is said to keep the old one", () => {
    const status = toStudioStatus(snap(), { notStored: ["recruitingStatus (committed)", "jerseyNumber"] });
    assert.equal(status.kind, "saved");
    assert.match(status.text, /with exceptions/);
    assert.match(status.detail, /"committed" cannot be saved yet/);
    assert.match(status.detail, /earlier status/);
    assert.doesNotMatch(toStudioStatus(snap(), { notStored: ["jerseyNumber"] }).detail, /committed/);
  });
});
