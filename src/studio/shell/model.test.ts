import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MERGE_MS, canRedo, canUndo, chooseLook, describeSave, getAt, initialState, moveSection, reduce, setAt, toggleSection,
  type ShellState,
} from "@/studio/shell/model";
import { lookCatalog } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { editorOrder, normalizeForEditing, type Profile } from "@/lib/studio-render/sections";

const slugs = Object.keys(EXAMPLES);
const profileOf = (slug = slugs[0]): Profile => normalizeForEditing(EXAMPLES[slug]);
const catalog = lookCatalog();
const edit = (state: ShellState, path: (string | number)[], value: unknown, key: string | null = path.join("."), now = 1000): ShellState =>
  reduce(state, { type: "commit", change: (p) => setAt(p, path, value), key, now });

describe("studio shell model: edits and history", () => {
  it("an edit changes the profile, and the original is untouched", () => {
    const original = profileOf();
    const state = initialState(original);
    const next = edit(state, ["data", "firstName"], "Zed");
    assert.equal(next.profile.data.firstName, "Zed");
    assert.notEqual(original.data.firstName, "Zed");
    assert.equal(state.profile.data.firstName, original.data.firstName);
  });

  it("a change that changes nothing is not a step", () => {
    const state = initialState(profileOf());
    const next = edit(state, ["data", "firstName"], state.profile.data.firstName);
    assert.equal(next, state);
    assert.equal(canUndo(next), false);
  });

  it("undo and redo walk the history; a new edit clears redo", () => {
    let state = initialState(profileOf());
    const first = String(state.profile.data.firstName);
    state = edit(state, ["data", "firstName"], "One", "a", 0);
    state = edit(state, ["data", "firstName"], "Two", "b", 5000);
    assert.equal(canUndo(state), true);
    state = reduce(state, { type: "undo" });
    assert.equal(state.profile.data.firstName, "One");
    assert.equal(canRedo(state), true);
    state = reduce(state, { type: "undo" });
    assert.equal(state.profile.data.firstName, first);
    assert.equal(reduce(state, { type: "undo" }), state, "nothing left to undo");
    state = reduce(state, { type: "redo" });
    assert.equal(state.profile.data.firstName, "One");
    state = edit(state, ["data", "lastName"], "X", "c", 9000);
    assert.equal(canRedo(state), false);
  });

  it("a burst of typing in one field is one undo step, a pause or another field is a new one", () => {
    let state = initialState(profileOf());
    const first = state.profile.data.bio;
    for (const [i, text] of ["a", "ab", "abc"].entries()) state = edit(state, ["data", "bio"], text, "data.bio", 100 + i * 100);
    assert.equal(state.past.length, 1);
    state = edit(state, ["data", "bio"], "abcd", "data.bio", 100 + 300 + MERGE_MS + 1);
    assert.equal(state.past.length, 2);
    state = edit(state, ["data", "tagline"], "t", "data.tagline", 100 + 301 + MERGE_MS + 2);
    assert.equal(state.past.length, 3);
    state = reduce(reduce(reduce(state, { type: "undo" }), { type: "undo" }), { type: "undo" });
    assert.equal(state.profile.data.bio, first);
  });

  it("history is bounded", () => {
    let state = initialState(profileOf());
    for (let i = 0; i < 150; i += 1) state = edit(state, ["data", "bio"], "x" + i, null, i);
    assert.equal(state.past.length, 100);
  });

  it("setAt never writes through a prototype key, and creates what is missing", () => {
    const profile = profileOf();
    setAt(profile, ["data", "__proto__", "polluted"], 1);
    setAt(profile, ["data", "constructor", "prototype", "polluted"], 1);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    setAt(profile, ["data", "social", "instagram"], "@fiction");
    assert.equal(getAt(profile, ["data", "social", "instagram"]), "@fiction");
    setAt(profile, ["data", "newList", 0, "label"], "L");
    assert.deepEqual(getAt(profile, ["data", "newList"]), [{ label: "L" }]);
  });
});

describe("studio shell model: screens, devices and the page", () => {
  it("view, device and screen change one thing each", () => {
    let state = initialState(profileOf());
    state = reduce(state, { type: "device", device: "phone" });
    state = reduce(state, { type: "view", view: "visitor" });
    state = reduce(state, { type: "go", screen: "design" });
    assert.deepEqual([state.device, state.view, state.screen], ["phone", "visitor", "design"]);
    assert.equal(reduce(state, { type: "device", device: "phone" }), state);
  });

  it("clicking the page opens the section and asks for the field; hostile names are ignored", () => {
    let state = initialState(profileOf());
    state = reduce(state, { type: "pick", section: "hero", field: "tagline" });
    assert.equal(state.screen, "section:cover");
    assert.deepEqual(state.focus && [state.focus.section, state.focus.field], ["cover", "tagline"]);
    assert.equal(state.sheet, "half");
    state = reduce(state, { type: "pick", section: "stats", field: null });
    assert.equal(state.screen, "section:stats");
    const before = state;
    assert.equal(reduce(state, { type: "pick", section: "../../x", field: "<script>" }), before);
    assert.equal(reduce(state, { type: "pick", section: null, field: null }), before);
    // One good name beside a bad one refuses the whole action (no salvage).
    assert.equal(reduce(state, { type: "pick", section: "stats", field: "constructor" }), before);
    assert.equal(reduce(state, { type: "pick", section: "constructor", field: "tagline" }), before);
    assert.equal(reduce(state, { type: "pick", section: "nav", field: null }), before, "the nav opens nothing");
  });

  it("looks keep the athlete's accent and layouts; palette, fonts and cover reset", () => {
    const profile = profileOf();
    profile.design.accent = "#123456";
    profile.design.layout = { ...(profile.design.layout as object), stats: "ledger", cover: "split" };
    const target = catalog.find((l) => l.id !== profile.design.look)!;
    chooseLook(profile, target);
    assert.equal(profile.design.look, target.id);
    assert.equal(profile.design.palette, target.palettes[0].id);
    assert.equal(profile.design.accent, "#123456");
    assert.deepEqual([(profile.design.layout as Record<string, string>).stats, (profile.design.layout as Record<string, string>).cover], ["ledger", ""]);
  });

  it("sections can be reordered and hidden, and every section stays in the list", () => {
    const profile = profileOf();
    const look = catalog.find((l) => l.id === profile.design.look);
    const before = editorOrder(profile, look?.order ?? []);
    moveSection(profile, look, before[1], -1);
    const after = editorOrder(profile, look?.order ?? []);
    assert.deepEqual([after[0], after[1]], [before[1], before[0]]);
    assert.deepEqual([...after].sort(), [...before].sort());
    moveSection(profile, look, after[0], -1);
    assert.deepEqual(editorOrder(profile, look?.order ?? []), after, "the first cannot move up");
    toggleSection(profile, "stats");
    assert.deepEqual(profile.design.hidden, ["stats"]);
    toggleSection(profile, "stats");
    assert.deepEqual(profile.design.hidden, []);
  });
});

describe("studio shell model: the mock save and unsaved work", () => {
  it("fields a draft cannot hold count as unsaved from the start, and the text never claims more than a mock", () => {
    const report = describeSave(initialState(profileOf()));
    assert.ok(report.cannotSave.length > 0, "the fictional athletes have fields with nowhere to go");
    assert.equal(report.unsavedCount, report.pending.length + report.cannotSave.length);
    assert.match(report.text, /can.t be saved yet/);
    assert.match(report.detail, /Mock only: nothing is stored anywhere\./);
    assert.match(report.detail, /would be lost if you left now/);
    assert.ok(!/\bsaved\b(?! yet)/i.test(report.text.replace("Mock-saved", "").replace("mock-saved", "")), report.text);
  });

  it("an edit is pending until the mock accepts it; then only the unsupported fields remain", () => {
    let state = initialState(profileOf());
    const base = describeSave(state);
    state = edit(state, ["data", "firstName"], "Changed");
    const waiting = describeSave(state);
    assert.deepEqual(waiting.pending.length, 1);
    assert.equal(waiting.state, "saving");
    assert.equal(waiting.unsavedCount, base.unsavedCount + 1);
    state = reduce(state, { type: "mock-save-start" });
    assert.equal(describeSave(state).text.startsWith("Mock-saving"), true);
    state = reduce(reduce(state, { type: "mock-save-start" }), { type: "mock-save-finish", now: 5 });
    const done = describeSave(state);
    assert.deepEqual(done.pending, []);
    assert.equal(done.unsavedCount, base.unsavedCount, "the unsupported fields are still unsaved work");
    assert.equal(done.state, "saved");
    assert.ok(state.savedAt === 5);
  });

  it("editing an unsupported field changes no pending count and never becomes 'saved'", () => {
    let state = initialState(profileOf());
    const before = describeSave(state);
    state = edit(state, ["data", "tagline"], "A new headline");
    state = reduce(reduce(state, { type: "mock-save-start" }), { type: "mock-save-finish", now: 1 });
    const after = describeSave(state);
    assert.deepEqual(after.pending, []);
    assert.ok(after.cannotSave.includes("tagline"));
    assert.equal(after.unsavedCount, before.unsavedCount);
  });

  it("emptying an unsupported field stops counting it", () => {
    let state = initialState(profileOf());
    const count = describeSave(state).cannotSave.length;
    state = edit(state, ["data", "tagline"], "");
    assert.equal(describeSave(state).cannotSave.length, count - 1);
  });

  it("untouched design defaults are not the athlete's work; a changed one is", () => {
    const blank = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab" }, design: {} });
    let state = initialState(blank);
    const report = describeSave(state);
    assert.deepEqual(report.cannotSave, ["level"], "only the athlete level, which is information, not a design default");
    assert.equal(report.state, "saved");
    state = edit(state, ["design", "motion"], "calm");
    state = edit(state, ["design", "layout", "shade"], false);
    assert.deepEqual(describeSave(state).cannotSave, ["level"], "motion and shade are saved with the draft");
    state = edit(state, ["design", "mark"], "x");
    assert.ok(describeSave(state).cannotSave.includes("design.mark"), "a setting the draft does not know is not");
  });

  it("a profile with nothing at all unsupported has nothing to lose", () => {
    const blank = normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab" }, design: {} });
    delete (blank.data as Record<string, unknown>).level;
    const state = initialState(blank);
    const report = describeSave(state);
    assert.equal(report.unsavedCount, 0);
    assert.match(report.text, /nothing changed yet/);
  });

  it("every approved example reports a count and never throws", () => {
    for (const slug of slugs) {
      const report = describeSave(initialState(profileOf(slug)));
      assert.ok(Number.isInteger(report.unsavedCount), slug);
    }
  });

  it("a film link the product would refuse stays as typed and counts as unsaved; empty and valid links do not", () => {
    let state = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [] }, design: {} }));
    const links = (rows: unknown[]) => edit(state, ["data", "highlightLinks"], rows);
    state = links([{ label: "Empty", url: "" }, { label: "Fine", url: "https://example.com/v" }, { label: "Tube", url: "youtu.be/dQw4w9WgXcQ" }]);
    assert.deepEqual(describeSave(state).needsFixing, [], "empty, https and an accepted YouTube form are all fine");
    state = links([{ label: "Empty", url: "" }, { label: "Bad", url: "http://example.com" }, { label: "Worse", url: "ftp://x.test" }]);
    const report = describeSave(state);
    assert.deepEqual(report.needsFixing, ["film link 2", "film link 3"]);
    assert.ok(report.unsavedCount >= 2);
    assert.match(report.text, /2 film links need fixing/);
    assert.match(report.detail, /Kept exactly as typed, and not saved until fixed: film link 2, film link 3\. The rest of the page is not held back\./);
    assert.deepEqual((getAt(state.profile, ["data", "highlightLinks"]) as { url: string }[]).map((r) => r.url), ["", "http://example.com", "ftp://x.test"], "never changed");
    assert.ok(!report.pending.includes("film link 2"), "it is not a pending edit the mock quietly accepts");
  });

  it("the other fields are not held back by a bad link, and an intentionally cleared link is simply empty", () => {
    let state = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "x", url: "https://example.com" }] }, design: {} }));
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "http://bad.example" }]);
    state = edit(state, ["data", "bio"], "A new story");
    state = reduce(reduce(state, { type: "mock-save-start" }), { type: "mock-save-finish", now: 1 });
    const report = describeSave(state);
    assert.deepEqual(report.pending, [], "the story was accepted on its own");
    assert.deepEqual(report.needsFixing, ["film link 1"]);
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "" }]);
    assert.deepEqual(describeSave(state).needsFixing, [], "cleared on purpose: nothing to fix");
  });
  // Matching a refused link to its saved row is by row id only: see film-identity.test.ts.
});

describe("studio shell model: a failed or unknown save, and the phone sheet (design-v1.4)", () => {
  const dirty = (): ShellState => edit(initialState(profileOf()), ["data", "bio"], "A new story");
  const inFlight = (s: ShellState) => reduce(s, { type: "mock-save-start" });

  it("a failure stops sending: nothing starts again until the athlete chooses, and the report says so", () => {
    let s = reduce(inFlight(dirty()), { type: "mock-save-fail" });
    assert.equal(describeSave(s).state, "error");
    assert.match(describeSave(s).text, /Mock save failed: not saved/);
    assert.equal(reduce(s, { type: "mock-save-start" }), s, "no automatic restart");
    s = reduce(s, { type: "mock-save-retry" });
    assert.equal(s.problem, null);
    assert.equal(reduce(s, { type: "mock-save-start" }).saving, true);
  });

  it("an unknown outcome cannot be retried blindly: only a check clears it, and a check that finds nothing asks the athlete", () => {
    const s = reduce(inFlight(dirty()), { type: "mock-save-uncertain" });
    assert.equal(s.problem, "uncertain");
    assert.match(describeSave(s).text, /not sure it went through/);
    assert.equal(reduce(s, { type: "mock-save-retry" }), s, "no blind retry");
    assert.equal(reduce(s, { type: "mock-save-start" }), s);
    assert.equal(reduce(s, { type: "mock-save-finish", now: 1 }), s);
    const notFound = reduce(s, { type: "mock-save-reconcile", found: false, now: 5 });
    assert.equal(notFound.problem, "failed");
    assert.equal(notFound.saved, s.saved, "nothing was stored");
    const found = reduce(s, { type: "mock-save-reconcile", found: true, now: 5 });
    assert.equal(found.problem, null);
    assert.equal(getAt(found.saved, ["data", "bio"]), "A new story", "exactly what was sent is now saved");
    assert.equal(describeSave(found).pending.length, 0);
  });

  it("a check only applies to an uncertain save, and what was sent (not what was typed since) is what it accepts", () => {
    const plain = dirty();
    assert.equal(reduce(plain, { type: "mock-save-reconcile", found: true, now: 1 }), plain);
    let s = reduce(inFlight(dirty()), { type: "mock-save-uncertain" });
    s = edit(s, ["data", "bio"], "Typed after", "later", 90000);
    s = reduce(s, { type: "mock-save-reconcile", found: true, now: 2 });
    assert.equal(getAt(s.saved, ["data", "bio"]), "A new story");
    assert.ok(describeSave(s).pending.length > 0, "the later edit is still waiting");
  });

  it("visitor view sends the tools fully away, and Edit brings them back where they were", () => {
    let s = reduce(initialState(profileOf()), { type: "sheet", sheet: "full" });
    s = reduce(s, { type: "view", view: "visitor" });
    assert.equal(s.sheet, "away");
    assert.equal(reduce(s, { type: "sheet", sheet: "half" }), s, "the handle does nothing while the tools are away");
    s = reduce(s, { type: "view", view: "edit" });
    assert.equal(s.sheet, "full");
    assert.equal(s.sheetBeforeVisit, null);
  });
});


describe("the remembered screen belongs to one identity epoch (review finding 1)", () => {
  const base = () => initialState(normalizeForEditing({ data: { firstName: "A", slug: "a" }, design: {} }));
  const there = (state: ReturnType<typeof base>, epoch: number, screen: "section:story") => {
    const loaded = reduce(state, { type: "load", profile: state.profile, loadId: 1, epoch });
    const onStory = reduce(loaded, { type: "go", screen });
    return reduce(onStory, { type: "load", profile: onStory.profile, loadId: null, keepScreen: true, epoch });
  };

  it("a profile that arrives in the same epoch resumes the screen it was on", () => {
    const wiped = there(base(), 3, "section:story");
    assert.equal(wiped.resumeScreen, "section:story");
    assert.equal(reduce(wiped, { type: "load", profile: wiped.profile, loadId: 2, epoch: 3 }).screen, "section:story");
  });

  it("one that arrives after an identity change starts at home, and nothing is remembered", () => {
    const wiped = there(base(), 3, "section:story");
    const next = reduce(wiped, { type: "load", profile: wiped.profile, loadId: 2, epoch: 4 });
    assert.equal(next.screen, "home");
    assert.equal(next.resumeScreen, null);
    assert.equal(next.resumeEpoch, null);
  });

  it("a wipe without keepScreen forgets, and a missing epoch never matches", () => {
    const wiped = there(base(), 3, "section:story");
    assert.equal(reduce(wiped, { type: "load", profile: wiped.profile, loadId: 2 }).screen, "home");
    const plain = reduce(wiped, { type: "load", profile: wiped.profile, loadId: null });
    assert.equal(plain.screen, "home");
    assert.equal(plain.resumeScreen, null);
  });
});

describe("studio shell model: the link is not an undo step (design-v1.11 section 4)", () => {
  const slugOf = (state: ShellState) => getAt(state.profile, ["data", "slug"]);
  const bioOf = (state: ShellState) => getAt(state.profile, ["data", "bio"]);

  it("Undo and Redo give back every edit around a new link, and never an old link", () => {
    let state = edit(initialState(profileOf()), ["data", "slug"], "first-link");
    state = edit(state, ["data", "bio"], "One.", "a");
    state = edit(state, ["data", "slug"], "live-link", null);
    state = edit(state, ["data", "bio"], "Two.", "b");
    const bios: unknown[] = [];
    while (canUndo(state)) { state = reduce(state, { type: "undo" }); assert.equal(slugOf(state), "live-link"); bios.push(bioOf(state)); }
    assert.ok(bios.includes("One."), "the edits themselves are undone");
    while (canRedo(state)) { state = reduce(state, { type: "redo" }); assert.equal(slugOf(state), "live-link"); }
    assert.equal(bioOf(state), "Two.");
  });

  it("a link set outside the history (as publishing will) survives the Redo of a step made before it", () => {
    let state = edit(edit(initialState(profileOf()), ["data", "slug"], "old-link"), ["data", "bio"], "Two.", "b");
    state = reduce(state, { type: "undo" });
    state = { ...state, profile: { ...state.profile, data: { ...state.profile.data, slug: "live-link" } } };
    state = reduce(state, { type: "redo" });
    assert.deepEqual([slugOf(state), bioOf(state)], ["live-link", "Two."]);
    assert.equal(slugOf(reduce(state, { type: "undo" })), "live-link");
  });

  it("a link the page does not have is not brought back either, and stored steps are not changed in place", () => {
    const opened = edit(initialState(profileOf()), ["data", "slug"], "old-link");
    const cleared = reduce(opened, { type: "commit", change: (p) => { delete p.data.slug; }, key: null, now: 5000 });
    const undone = reduce(cleared, { type: "undo" });
    assert.equal("slug" in undone.profile.data, false);
    assert.equal(slugOf(opened), "old-link");
  });
});
