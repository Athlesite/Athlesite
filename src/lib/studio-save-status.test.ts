import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { AutosaveBlock, AutosavePhase, AutosaveSnapshot } from "@/lib/draft-autosave";
import type { DraftView } from "@/lib/draft-editor";
import { signedOutWords, toStudioStatus, toStudioStatusForView } from "@/lib/studio-save-status";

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
      if (blocked === "account-changed") assert.doesNotMatch(status.detail, /kept|edits|unsaved/i, "another account is told nothing about the first one's work");
      else assert.match(status.detail, /kept/, blocked);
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

describe("the status of a whole editor view", () => {
  const ready = (over: Record<string, unknown> = {}) =>
    ({ status: "ready", draftKey: 1, fields: {}, values: {}, save: snap(), earlierSaveUnconfirmed: false, edit() {}, async flush() { return true; }, async retry() {}, ...over }) as unknown as DraftView;

  test("a loaded draft says what its autosave says", () => {
    assert.equal(toStudioStatusForView(ready()).kind, "saved");
    assert.equal(toStudioStatusForView(ready({ save: snap({ phase: "conflict" }) })).kind, "conflict");
  });

  test("saved is never said while an earlier save from this tab may still be stored", () => {
    const status = toStudioStatusForView(ready({ earlierSaveUnconfirmed: true }));
    assert.equal(status.kind, "checking");
    assert.equal(status.studioState, "error");
    assert.equal(status.confirmed, false);
  });

  test("every view that shows nothing private says nothing private", () => {
    const views: DraftView[] = [
      { status: "loading" },
      { status: "unavailable" },
      { status: "signed-out", keepingChanges: true, async recheck() {} },
      { status: "account-changed", keepingChanges: true, async recheck() {} },
    ];
    for (const view of views) {
      const status = toStudioStatusForView(view, { notStored: ["jerseyNumber"], issues: ["Video 1: x"] });
      assert.equal(status.confirmed, false, view.status);
      assert.deepEqual(status.pending, [], view.status);
      assert.deepEqual(status.notStored, [], view.status);
      assert.deepEqual(status.issues, [], view.status);
      assert.notEqual(status.kind, "saved", view.status);
    }
  });

  test("the sign-in states offer a recheck, and an unreachable server a retry", () => {
    assert.deepEqual(toStudioStatusForView({ status: "signed-out", keepingChanges: false, async recheck() {} }).actions, ["recheck"]);
    assert.deepEqual(toStudioStatusForView({ status: "account-changed", keepingChanges: false, async recheck() {} }).actions, ["recheck"]);
    assert.deepEqual(toStudioStatusForView({ status: "unavailable" }).actions, ["retry"]);
  });

  test("no draft: told apart from not invited, and a mock is labelled", () => {
    const none = (participation: string | null) => ({ status: "no-draft", participation, canCreate: false, entered: {}, problem: null, edit() {}, async create() {} }) as unknown as DraftView;
    assert.equal(toStudioStatusForView(none("not_invited")).kind, "not-invited");
    assert.equal(toStudioStatusForView(none("adult_approved")).kind, "no-draft");
    assert.equal(toStudioStatusForView(ready(), { mock: true }).mock, true);
  });

  test("making a draft and a draft already there are never 'saved'", () => {
    for (const view of [{ status: "creating", entered: {} }, { status: "create-unconfirmed", entered: {}, async check() {} }, { status: "draft-exists", entered: {}, open() {} }] as unknown as DraftView[]) {
      const status = toStudioStatusForView(view);
      assert.notEqual(status.kind, "saved", view.status);
      assert.equal(status.confirmed, false, view.status);
    }
  });
});

describe("the words for a signed-out Studio say only what its state holds", () => {
  const out = (ended: Parameters<typeof signedOutWords>[0]) => toStudioStatusForView({ status: "signed-out", keepingChanges: false, async recheck() {} }, { ended });

  test("a first visit, or a reload: nothing is open, and nothing is promised", () => {
    const status = out(null);
    assert.equal(status.text, "Signed out");
    assert.equal(status.title, "Sign in to edit your page");
    assert.equal(status.detail, "Your Studio opens after you sign in.");
    assert.equal(status.signInLabel, "Sign in");
    assert.doesNotMatch(status.detail, /still here|kept|discarded/);
  });

  test("a session that ended with work waiting says it is still here, for the same account, until the page is closed or reloaded", () => {
    const status = out({ reason: "session", kept: true });
    assert.equal(status.text, "Signed out", "the top bar always says Signed out");
    assert.equal(status.title, "You’ve been signed out");
    assert.equal(status.detail, "Sign in again with the same account to keep editing. Your changes are still here, as long as you don’t close or reload this page.");
    assert.equal(status.signInLabel, "Sign in again");
  });

  test("a session that ended with nothing waiting promises nothing to keep", () => {
    const status = out({ reason: "session", kept: false });
    assert.equal(status.title, "You’ve been signed out");
    assert.equal(status.detail, "Sign in again to keep editing your page.");
    assert.doesNotMatch(status.detail, /still here|changes/);
    assert.equal(status.signInLabel, "Sign in again");
  });

  test("a deliberate sign-out says what was discarded only when something was, and never claims a retained change", () => {
    const discarded = out({ reason: "deliberate", discarded: true });
    assert.equal(discarded.title, "You’re signed out");
    assert.match(discarded.detail, /^Your unsaved changes were discarded\./);
    assert.doesNotMatch(discarded.detail, /still here/);
    const clean = out({ reason: "deliberate", discarded: false });
    assert.equal(clean.title, "You’re signed out");
    assert.doesNotMatch(clean.detail, /discarded/);
    assert.match(clean.detail, /Nothing of your draft is kept in this tab/);
    assert.equal(clean.text, "Signed out");
    assert.equal(clean.signInLabel, "Sign in");
  });

  test("every signed-out state offers the recheck, is an error state, and is never 'saved'", () => {
    for (const ended of [null, { reason: "session", kept: true }, { reason: "session", kept: false }, { reason: "deliberate", discarded: true }, { reason: "deliberate", discarded: false }] as const) {
      const status = out(ended);
      assert.deepEqual(status.actions, ["recheck"]);
      assert.equal(status.studioState, "error");
      assert.equal(status.confirmed, false);
      assert.deepEqual(status.pending, []);
      assert.deepEqual(status.refused, []);
      assert.equal(status.text, "Signed out");
    }
  });

  test("another account: no word of any retained work, kept or discarded", () => {
    const status = toStudioStatusForView({ status: "account-changed", keepingChanges: true, async recheck() {} }, { ended: { reason: "session", kept: true } });
    assert.equal(status.text, "Another account is signed in");
    assert.doesNotMatch(status.detail, /kept|discard|unsaved|edits|changes|still here/i);
    assert.equal(status.signInLabel, undefined, "no sign-in wording is offered for another account");
  });
});

describe("the top bar says what Willy's wording says, and only when it is true", () => {
  test("saving, saved, failed, conflict and signed out", () => {
    assert.equal(toStudioStatus(snap({ phase: "saving", unsaved: { bio: "x" } })).text, "Saving…");
    assert.equal(toStudioStatus(snap()).text, "Draft saved");
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "offline", unsaved: { bio: "x" } })).text, "Some changes didn’t save");
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "not-confirmed", unsaved: { bio: "x" } })).text, "Some changes didn’t save");
    assert.equal(toStudioStatus(snap({ phase: "invalid", held: { bio: "x" } })).text, "Some changes didn’t save");
    assert.equal(toStudioStatus(snap({ phase: "conflict" })).text, "Changed in another tab");
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "signed-out" })).text, "Signed out");
  });

  test("the failure says nothing failed to save when nothing is waiting", () => {
    const status = toStudioStatus(snap({ phase: "blocked", blocked: "offline" }));
    assert.notEqual(status.text, "Some changes didn’t save");
    assert.equal(status.studioState, "error");
  });

  test("a failure is never turned into a success, and an unknown outcome stays unknown", () => {
    for (const over of [{ phase: "blocked", blocked: "offline", unsaved: { bio: "x" } }, { phase: "invalid", held: { bio: "x" } }, { phase: "conflict" }, { phase: "uncertain", unsaved: { bio: "x" } }] as const) {
      const status = toStudioStatus(snap(over));
      assert.equal(status.studioState, "error");
      assert.notEqual(status.kind, "saved");
      assert.equal(status.confirmed, false);
      assert.doesNotMatch(status.text, /^draft saved|^saved/i);
    }
    assert.equal(toStudioStatus(snap({ phase: "uncertain" })).text, "Not sure your last change saved");
  });

  test("the compact forms for narrow bars are short, and never say saved for a failure", () => {
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "offline", unsaved: { bio: "x" } })).short, "Didn’t save");
    assert.equal(toStudioStatus(snap({ phase: "invalid", held: { bio: "x" } })).short, "Didn’t save");
    assert.equal(toStudioStatus(snap({ phase: "conflict" })).short, "Changed elsewhere");
    assert.equal(toStudioStatus(snap({ phase: "blocked", blocked: "signed-out" })).short, "Signed out");
  });

  test("the conflict detail says saving is paused and the edits are kept, in sentences, not a status phrase", () => {
    const status = toStudioStatus(snap({ phase: "conflict" }));
    assert.match(status.detail, /^Saving is paused here so nothing gets overwritten\./);
    assert.match(status.detail, /kept/);
    assert.deepEqual(status.actions, ["resolve-conflict"]);
  });

  test("the top-bar phrase is a phrase: no sentence stops, in any state", () => {
    const states = [snap(), snap({ phase: "saving" }), snap({ phase: "conflict" }), snap({ phase: "invalid", held: { bio: "x" } }), snap({ phase: "blocked", blocked: "offline", unsaved: { bio: "x" } }), snap({ phase: "blocked", blocked: "signed-out", unsaved: { bio: "x" } })];
    for (const state of states) assert.doesNotMatch(toStudioStatus(state).text, /\.\s|\.$/);
  });
});

describe("a refused field is named only when the editor names it", () => {
  test("a field a check named is reported against that field", () => {
    const status = toStudioStatus(snap({ phase: "invalid", held: { bio: "typed", first_name: "x" }, problems: [{ field: "first_name", code: "too-long" } as never, { field: "bio", code: "invalid-characters" } as never] }));
    assert.deepEqual(status.refused, ["bio", "firstName"]);
  });

  test("held input no check named is not blamed on a field: when the database refuses a save without naming one, everything sent is held", () => {
    const status = toStudioStatus(snap({ phase: "invalid", held: { bio: "typed", position: "x" }, problems: [] }));
    assert.deepEqual(status.refused, []);
    assert.equal(status.text, "Some changes didn’t save", "still said, as a general error");
  });

  test("waiting, unsaved and unconfirmed fields are not refused fields", () => {
    const status = toStudioStatus(snap({ phase: "blocked", blocked: "offline", unsaved: { bio: "x" }, unconfirmed: ["position"] }));
    assert.deepEqual(status.pending, ["bio", "position"]);
    assert.deepEqual(status.refused, [], "a failure that is not about one field's content blames no field");
  });

  test("nested design and social paths are never a field's inline error", () => {
    const status = toStudioStatus(snap({ phase: "invalid", held: { design_settings: {}, social_instagram: "x" }, problems: [{ field: "design_settings.layout.cover", code: "wrong-type" } as never, { field: "social_instagram", code: "too-long" } as never] }));
    assert.deepEqual(status.refused, []);
  });

  test("every state that hides the draft refuses nothing and names no field", () => {
    for (const status of ["signed-out", "account-changed", "loading", "unavailable"] as const) {
      const view = { status, keepingChanges: true, async recheck() {} } as unknown as DraftView;
      assert.deepEqual(toStudioStatusForView(view).refused, [], status);
    }
  });
});
