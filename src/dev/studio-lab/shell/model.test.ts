import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MERGE_MS, canRedo, canUndo, chooseLook, describeSave, getAt, initialState, moveSection, reduce, setAt, toggleSection,
  type ShellState,
} from "@/dev/studio-lab/shell/model";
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
    state = reduce(state, { type: "mock-save-finish", now: 5 });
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
    state = reduce(state, { type: "mock-save-finish", now: 1 });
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
    assert.ok(describeSave(state).cannotSave.includes("design.motion"));
    state = edit(state, ["design", "motion"], "full");
    assert.ok(!describeSave(state).cannotSave.includes("design.motion"), "back to the default: nothing to lose");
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
    state = reduce(state, { type: "mock-save-finish", now: 1 });
    const report = describeSave(state);
    assert.deepEqual(report.pending, [], "the story was accepted on its own");
    assert.deepEqual(report.needsFixing, ["film link 1"]);
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "" }]);
    assert.deepEqual(describeSave(state).needsFixing, [], "cleared on purpose: nothing to fix");
  });

  it("a refused replacement is never recorded as saved: the good saved link stays, and the status is not the green saved one", () => {
    let state = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "x", url: "https://example.com/good" }] }, design: {} }));
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "http://bad.example" }]);
    state = reduce(state, { type: "mock-save-start" });
    state = reduce(state, { type: "mock-save-finish", now: 1 });
    assert.equal((getAt(state.saved, ["data", "highlightLinks"]) as { url: string }[])[0].url, "https://example.com/good", "the saved picture keeps the old good link");
    assert.equal((getAt(state.profile, ["data", "highlightLinks"]) as { url: string }[])[0].url, "http://bad.example", "the screen keeps what was typed");
    const report = describeSave(state);
    assert.equal(report.state, "saving", "not the green saved state while a link needs fixing");
    assert.deepEqual(report.pending, [], "nothing left for the mock to retry, so it cannot loop");
    assert.ok(report.unsavedCount >= 1);
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "https://example.com/better" }]);
    assert.ok(describeSave(state).pending.length > 0, "the fixed link is a normal pending edit");
    state = reduce(state, { type: "mock-save-finish", now: 2 });
    assert.equal(describeSave(state).state, "saved");
    // a brand-new row that is refused has nothing saved behind it: it is saved as empty, never as the bad text
    state = edit(state, ["data", "highlightLinks"], [{ label: "x", url: "https://example.com/better" }, { label: "y", url: "ftp://nope.test" }]);
    state = reduce(state, { type: "mock-save-finish", now: 3 });
    assert.equal((getAt(state.saved, ["data", "highlightLinks"]) as { url: string }[])[1].url, "");
  });

  it("deleting a row never hands its saved link to the row that moves up, and a profile that opens with a refused link has none saved", () => {
    const open = normalizeForEditing({
      data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "A", url: "https://example.com/a" }, { label: "B", url: "https://example.com/b" }] },
      design: {},
    });
    let state = initialState(open);
    state = edit(state, ["data", "highlightLinks"], [{ label: "A", url: "https://example.com/a" }, { label: "B", url: "http://bad.example" }]);
    state = reduce(state, { type: "mock-save-finish", now: 1 });
    state = edit(state, ["data", "highlightLinks"], [{ label: "B", url: "http://bad.example" }]);
    state = reduce(state, { type: "mock-save-finish", now: 2 });
    const saved = getAt(state.saved, ["data", "highlightLinks"]) as { label: string; url: string }[];
    assert.deepEqual(saved, [{ label: "B", url: "https://example.com/b" }], "B keeps its own last good link, never A's");
    const refused = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "X", url: "http://bad.example" }] }, design: {} }));
    assert.equal((getAt(refused.saved, ["data", "highlightLinks"]) as { url: string }[])[0].url, "", "nothing accepted was ever saved");
    assert.equal((getAt(refused.profile, ["data", "highlightLinks"]) as { url: string }[])[0].url, "http://bad.example", "the screen keeps it");
    assert.deepEqual(describeSave(refused).needsFixing, ["film link 1"]);
    // reordering: each saved link follows its own title, a refused row keeps its last good link, valid rows save as typed
    let moved = initialState(normalizeForEditing({
      data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "One", url: "https://example.com/1" }, { label: "Two", url: "https://example.com/2" }, { label: "Three", url: "https://example.com/3" }] },
      design: {},
    }));
    moved = edit(moved, ["data", "highlightLinks"], [{ label: "Three", url: "http://bad.example" }, { label: "One", url: "https://example.com/1b" }, { label: "Two", url: "https://example.com/2" }]);
    moved = reduce(moved, { type: "mock-save-finish", now: 1 });
    assert.deepEqual(getAt(moved.saved, ["data", "highlightLinks"]), [
      { label: "Three", url: "https://example.com/3" },
      { label: "One", url: "https://example.com/1b" },
      { label: "Two", url: "https://example.com/2" },
    ]);
    assert.deepEqual(describeSave(moved).needsFixing, ["film link 1"]);
    assert.deepEqual(describeSave(moved).pending, [], "nothing left to retry");
    // imported data that is not text at all is never taken
    let odd = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "N", url: 42 }] }, design: {} }));
    odd = reduce(odd, { type: "mock-save-finish", now: 1 });
    assert.equal((getAt(odd.saved, ["data", "highlightLinks"]) as { url: unknown }[])[0].url, "");
    // a non-text replacement keeps the matching row's last good link, and is reported as needing a fix
    let odd2 = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "N", url: "https://example.com/n" }] }, design: {} }));
    odd2 = edit(odd2, ["data", "highlightLinks"], [{ label: "N", url: 42 }]);
    odd2 = reduce(odd2, { type: "mock-save-finish", now: 1 });
    assert.equal((getAt(odd2.saved, ["data", "highlightLinks"]) as { url: unknown }[])[0].url, "https://example.com/n");
    assert.deepEqual(describeSave(odd2).needsFixing, ["film link 1"]);
    odd2 = edit(odd2, ["data", "highlightLinks"], [{ label: "N", url: null }]);
    odd2 = reduce(odd2, { type: "mock-save-finish", now: 2 });
    assert.equal((getAt(odd2.saved, ["data", "highlightLinks"]) as { url: unknown }[])[0].url, "https://example.com/n", "null is refused, not an empty row");
    assert.deepEqual(describeSave(odd2).needsFixing, ["film link 1"]);
    // one untitled row still keeps its own last good link
    let solo = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "", url: "https://example.com/solo" }] }, design: {} }));
    solo = edit(solo, ["data", "highlightLinks"], [{ label: "", url: "http://bad.example" }]);
    solo = reduce(solo, { type: "mock-save-finish", now: 1 });
    assert.equal((getAt(solo.saved, ["data", "highlightLinks"]) as { url: string }[])[0].url, "https://example.com/solo");
    // blank or shared titles are ambiguous: no saved link is ever handed across
    let blank = initialState(normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: [{ label: "", url: "https://example.com/a" }, { label: "", url: "https://example.com/b" }] }, design: {} }));
    blank = edit(blank, ["data", "highlightLinks"], [{ label: "", url: "https://example.com/a" }, { label: "", url: "http://bad.example" }]);
    blank = edit(blank, ["data", "highlightLinks"], [{ label: "", url: "http://bad.example" }]);
    blank = reduce(blank, { type: "mock-save-finish", now: 1 });
    assert.equal((getAt(blank.saved, ["data", "highlightLinks"]) as { url: string }[])[0].url, "", "never the deleted row's link");
  });
});
