import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { describeSave, getAt, initialState, knownFilmIds, reduce, setAt, type ShellState } from "@/studio/shell/model";
import { FILM_ID_PATTERN, freshFilmId, idFromText, isFilmId, newFilmRow, randomFilmId, withFilmIds, type IdGenerator } from "@/lib/studio-film-id";
import { classifyLink, projectFilm } from "@/lib/studio-film-rows";
import { normalizeForEditing, type Profile } from "@/lib/studio-render/sections";

/** Exact, lowercase version 4 ids: 00000000-0000-4000-8000-00000000000n. */
const idOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const counter = (from = 1): IdGenerator => { let n = from; return () => idOf(n++); };

const GOOD = (n: number) => `https://www.hudl.com/video/${n}`;
const BAD = "http://example.com/not-secure";

type Row = { id?: unknown; label?: string; url?: unknown; [key: string]: unknown };
const profileWith = (rows: Row[]): Profile => normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", highlightLinks: rows }, design: {} });
const start = (rows: Row[], gen: IdGenerator = counter(100), owner = "a"): ShellState => initialState(profileWith(rows), { owner, newId: gen });

const rowsOf = (s: ShellState): Row[] => getAt(s.profile, ["data", "highlightLinks"]) as Row[];
const savedOf = (s: ShellState): Row[] => getAt(s.saved, ["data", "highlightLinks"]) as Row[];
const urls = (rows: Row[]) => rows.map((r) => r.url);
let clock = 1000;
const setRows = (s: ShellState, rows: Row[]): ShellState => reduce(s, { type: "commit", change: (p) => setAt(p, ["data", "highlightLinks"], rows), key: null, now: (clock += 5000) });
/** Changes one row's fields by id, the way the editor does (the rest of the row, id included, is kept). */
const patch = (s: ShellState, id: string, changes: Partial<Row>): ShellState => setRows(s, rowsOf(s).map((r) => (r.id === id ? { ...r, ...changes } : r)));
const finish = (s: ShellState): ShellState => reduce(reduce(s, { type: "mock-save-start" }), { type: "mock-save-finish", now: 1 });
const savedUrl = (s: ShellState, id: string) => savedOf(s).find((r) => r.id === id)?.url;

describe("film row ids: making and keeping them", () => {
  it("the real generator makes lowercase version 4 UUIDs, all different", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      const id = randomFilmId();
      assert.match(id, FILM_ID_PATTERN);
      assert.equal(id, id.toLowerCase());
      seen.add(id);
    }
    assert.equal(seen.size, 2000);
  });

  it("the pattern refuses other versions, uppercase, and anything that is not a UUID", () => {
    for (const bad of ["", "abc", idOf(10).toUpperCase(), "00000000-0000-1000-8000-000000000001", "00000000-0000-4000-c000-000000000001", idOf(1) + " ", 7, null, undefined, {}]) {
      assert.equal(isFilmId(bad), false, String(bad));
    }
    assert.equal(isFilmId(idOf(1)), true);
  });

  it("a generator that returns nonsense, or only ids already used, is an error, not a loop", () => {
    assert.throws(() => freshFilmId(new Set(), () => "not-a-uuid"), /not a lowercase version 4 UUID/);
    assert.throws(() => freshFilmId(new Set([idOf(1)]), () => idOf(1)), /already used/);
    assert.equal(freshFilmId(new Set([idOf(1)]), counter(1)), idOf(2), "skips one that is taken");
  });

  it("a new row is empty, has an id nobody else has, and never reuses one", () => {
    const row = newFilmRow([idOf(1), idOf(2), "junk"], counter(1));
    assert.deepEqual(row, { id: idOf(3), label: "", url: "" });
  });

  it("older rows without ids get them in row order, the same way every time, and nothing else changes", () => {
    const old = [{ label: "One", url: GOOD(1) }, { label: "", url: "" }, { label: "One", url: GOOD(1), poster: "assets/img/p.jpg" }];
    const a = withFilmIds(old, counter(1));
    const b = withFilmIds(old, counter(1));
    assert.deepEqual(a.rows, b.rows, "deterministic");
    assert.deepEqual((a.rows as Row[]).map((r) => r.id), [idOf(1), idOf(2), idOf(3)]);
    assert.deepEqual((a.rows as Row[]).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "id"))), old, "no data of theirs is changed");
    assert.equal(withFilmIds(a.rows, counter(50)).changed, false, "already right: untouched, and the same array");
    assert.equal(withFilmIds(a.rows, counter(50)).rows, a.rows);
    assert.deepEqual(old[0], { label: "One", url: GOOD(1) }, "the input is not changed");
  });

  it("a shared or malformed id names nobody: every row that has it gets a new one, and the old one is never reissued", () => {
    const rows = [{ id: idOf(7), label: "a", url: "" }, { id: idOf(7), label: "b", url: "" }, { id: idOf(11).toUpperCase(), label: "c", url: "" }, { id: idOf(9), label: "d", url: "" }];
    const out = withFilmIds(rows, counter(7), new Set([idOf(8)])).rows as Row[];
    assert.equal(out[3].id, idOf(9), "an id used once is kept");
    assert.ok(![idOf(7), idOf(8), idOf(9)].includes(out[0].id as string) && !(out[1].id === idOf(7)), "neither holder of the repeated id keeps it");
    assert.equal(new Set(out.map((r) => r.id)).size, 4);
    assert.ok(out.every((r) => isFilmId(r.id)));
    assert.deepEqual(out.map((r) => r.label), ["a", "b", "c", "d"]);
  });

  it("a new id is never one already in the list, even from a generator that repeats", () => {
    const rows = [{ id: idOf(1), label: "a", url: "" }, { label: "b", url: "" }];
    const out = withFilmIds(rows, counter(1)).rows as Row[];
    assert.deepEqual(out.map((r) => r.id), [idOf(1), idOf(2)]);
  });
});

describe("what a save may take of the film list (projectFilm)", () => {
  const stored = [{ id: idOf(1), label: "A", url: GOOD(1) }, { id: idOf(2), label: "B", url: "" }];

  it("empty saves as empty and replaces a stored link: a link cleared on purpose is a value", () => {
    const out = projectFilm([{ id: idOf(1), label: "A", url: "" }], stored);
    assert.deepEqual(out.rows, [{ id: idOf(1), label: "A", url: "" }]);
    assert.deepEqual(out.refused, []);
  });

  it("spaces only count as empty", () => {
    assert.equal(classifyLink("   "), "empty");
    assert.deepEqual(projectFilm([{ id: idOf(1), label: "A", url: "   " }], stored).refused, []);
  });

  it("a valid link saves as typed", () => {
    const out = projectFilm([{ id: idOf(1), label: "A", url: GOOD(9) }], stored);
    assert.equal((out.rows[0] as Row).url, GOOD(9));
  });

  it("a refused link keeps the link last confirmed for the same id, and is reported", () => {
    const out = projectFilm([{ id: idOf(1), label: "A", url: BAD }], stored);
    assert.equal((out.rows[0] as Row).url, GOOD(1));
    assert.deepEqual(out.refused, [0]);
  });

  it("the other fields of a row with a refused link still save: a new title is taken, only the link is held back", () => {
    const out = projectFilm([{ id: idOf(1), label: "A renamed", url: BAD, poster: "assets/img/x.jpg" }], stored);
    assert.deepEqual(out.rows[0], { id: idOf(1), label: "A renamed", url: GOOD(1), poster: "assets/img/x.jpg" });
  });

  it("a row the store has never held, or one with no usable id, saves with no link rather than the refused one", () => {
    const out = projectFilm([{ id: idOf(5), label: "New", url: BAD }, { label: "No id", url: BAD }, { id: "junk", label: "Junk", url: BAD }], stored);
    assert.deepEqual(out.rows.map((r) => (r as Row).url), ["", "", ""]);
    assert.deepEqual(out.refused, [0, 1, 2]);
  });

  it("anything that is not text is refused like bad text, and never stored", () => {
    for (const value of [null, 42, true, {}, [], ["https://x.test"]]) {
      assert.equal(classifyLink(value), "refused", JSON.stringify(value));
      const out = projectFilm([{ id: idOf(1), label: "A", url: value }], stored);
      assert.equal((out.rows[0] as Row).url, GOOD(1));
      assert.deepEqual(out.refused, [0]);
    }
  });

  it("a repeated id names nobody: neither row takes a stored link", () => {
    const out = projectFilm([{ id: idOf(1), label: "A", url: BAD }, { id: idOf(1), label: "A2", url: BAD }], stored);
    assert.deepEqual(out.rows.map((r) => (r as Row).url), ["", ""]);
    const dupStored = [{ id: idOf(1), label: "A", url: GOOD(1) }, { id: idOf(1), label: "A", url: GOOD(2) }];
    assert.equal((projectFilm([{ id: idOf(1), label: "A", url: BAD }], dupStored).rows[0] as Row).url, "");
  });

  it("a stored link that was itself not acceptable is never handed back", () => {
    const out = projectFilm([{ id: idOf(1), label: "A", url: BAD }], [{ id: idOf(1), label: "A", url: "javascript:alert(1)" }]);
    assert.equal((out.rows[0] as Row).url, "");
  });

  it("nothing is changed in what it is given, and a title or position never matters", () => {
    const rows = [{ id: idOf(2), label: "A", url: BAD }, { id: idOf(1), label: "B", url: BAD }];
    const copy = structuredClone(rows);
    const out = projectFilm(rows, stored);
    assert.deepEqual(rows, copy);
    // Row 0 is titled "A" and sits where "A" was stored, but its id is B's: it gets B's (empty) link, not A's.
    assert.deepEqual(out.rows.map((r) => (r as Row).url), ["", GOOD(1)]);
  });
});

describe("film rows in the mock save: matched by id, never by title or position", () => {
  const two = (): Row[] => [{ id: idOf(1), label: "Game", url: GOOD(1) }, { id: idOf(2), label: "Game", url: GOOD(2) }];

  it("rows with the same title keep their own links", () => {
    let s = start(two());
    s = patch(s, idOf(2), { url: BAD });
    s = finish(s);
    assert.equal(savedUrl(s, idOf(2)), GOOD(2));
    assert.equal(savedUrl(s, idOf(1)), GOOD(1));
    assert.deepEqual(describeSave(s).needsFixing, ["film link 2"]);
  });

  it("blank titles do not mix rows up either, including after the first one is deleted", () => {
    let s = start([{ id: idOf(1), label: "", url: GOOD(1) }, { id: idOf(2), label: "", url: GOOD(2) }]);
    s = patch(s, idOf(2), { url: BAD });
    s = setRows(s, rowsOf(s).filter((r) => r.id !== idOf(1)));
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.url]), [[idOf(2), GOOD(2)]], "its own link, not the deleted row's");
  });

  it("renaming a row, even to a title another row had, changes nothing about whose link is whose", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }]);
    // delete row One, then rename row Two to "One" while its replacement link is refused: the old title-matching trap
    s = setRows(s, rowsOf(s).filter((r) => r.id !== idOf(1)));
    s = patch(s, idOf(2), { label: "One", url: BAD });
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.label, r.url]), [[idOf(2), "One", GOOD(2)]]);
  });

  it("a row renamed to something new keeps its own last good link while its replacement is refused", () => {
    let s = start([{ id: idOf(1), label: "Old title", url: GOOD(1) }]);
    s = patch(s, idOf(1), { label: "Brand new title", url: BAD });
    s = finish(s);
    assert.deepEqual(savedOf(s), [{ id: idOf(1), label: "Brand new title", url: GOOD(1) }], "the title is saved, the link held back");
  });

  it("moving rows does not move their links", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }, { id: idOf(3), label: "Three", url: GOOD(3) }]);
    s = setRows(s, [rowsOf(s)[2], rowsOf(s)[0], rowsOf(s)[1]].map((r, i) => (i === 0 ? { ...r, url: BAD } : r)));
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.url]), [[idOf(3), GOOD(3)], [idOf(1), GOOD(1)], [idOf(2), GOOD(2)]]);
  });

  it("a deleted row's link never goes to a row added later with the same title", () => {
    let s = start([{ id: idOf(1), label: "Highlights", url: GOOD(1) }]);
    s = setRows(s, []);
    s = finish(s);
    assert.deepEqual(savedOf(s), []);
    s = setRows(s, [{ id: idOf(2), label: "Highlights", url: BAD }]);
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => r.url), [""], "a new row has no saved link to keep");
  });

  it("deleting then undoing brings the row back with the same id, and its saved link is still its own", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }]);
    s = setRows(s, rowsOf(s).slice(1));
    s = reduce(s, { type: "undo" });
    assert.deepEqual(rowsOf(s).map((r) => r.id), [idOf(1), idOf(2)]);
    s = patch(s, idOf(1), { url: BAD });
    s = finish(s);
    assert.equal(savedUrl(s, idOf(1)), GOOD(1));
    s = reduce(s, { type: "undo" });
    s = reduce(s, { type: "redo" });
    assert.deepEqual(rowsOf(s).map((r) => r.id), [idOf(1), idOf(2)], "undo and redo never change an id");
  });

  it("a link cleared on purpose saves as empty, and is not 'needs fixing'", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = patch(s, idOf(1), { url: "" });
    assert.deepEqual(describeSave(s).needsFixing, []);
    assert.deepEqual(describeSave(s).pending.length > 0, true, "the clear is a pending edit");
    s = finish(s);
    assert.equal(savedUrl(s, idOf(1)), "");
    assert.equal(describeSave(s).state, "saved");
  });

  it("after a clear, a refused replacement keeps the empty saved link, not the link from before the clear", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = finish(patch(s, idOf(1), { url: "" }));
    s = finish(patch(s, idOf(1), { url: BAD }));
    assert.equal(savedUrl(s, idOf(1)), "");
    assert.deepEqual(describeSave(s).needsFixing, ["film link 1"]);
  });

  it("a refused link stays on screen exactly as typed, is marked not saved, and the rest of the page still saves", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = patch(s, idOf(1), { url: ` ${BAD} ` });
    s = reduce(s, { type: "commit", change: (p) => setAt(p, ["data", "bio"], "A new story"), key: "bio", now: 99000 });
    s = finish(s);
    assert.equal(rowsOf(s)[0].url, ` ${BAD} `);
    assert.equal(getAt(s.saved, ["data", "bio"]), "A new story");
    const report = describeSave(s);
    assert.deepEqual(report.pending, []);
    assert.deepEqual(report.needsFixing, ["film link 1"]);
    assert.equal(report.state, "saving", "never the green saved state while a link needs fixing");
    assert.match(report.detail, /not saved until fixed: film link 1/);
  });

  it("a row with a refused link saves its other rows independently", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }]);
    s = setRows(s, [{ ...rowsOf(s)[0], url: BAD }, { ...rowsOf(s)[1], url: GOOD(22) }, { id: idOf(3), label: "Three", url: GOOD(3) }]);
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => r.url), [GOOD(1), GOOD(22), GOOD(3)]);
  });

  it("older drafts with no ids: the same ids every time, no valid link overwritten, a refused one is not saved", () => {
    const old = [{ label: "One", url: GOOD(1) }, { label: "One", url: BAD }, { label: "Three", url: GOOD(3) }];
    const a = start(old, counter(1));
    const b = start(old, counter(1));
    assert.deepEqual(rowsOf(a).map((r) => r.id), [idOf(1), idOf(2), idOf(3)]);
    assert.deepEqual(rowsOf(a), rowsOf(b), "deterministic for the same generator");
    assert.deepEqual(urls(rowsOf(a)), [GOOD(1), BAD, GOOD(3)], "everything is shown as it was");
    assert.deepEqual(urls(savedOf(a)), [GOOD(1), "", GOOD(3)], "nothing refused is saved, nothing valid is lost");
    assert.deepEqual(savedOf(a).map((r) => r.id), rowsOf(a).map((r) => r.id), "the saved picture uses the same ids");
    assert.deepEqual(describeSave(a).needsFixing, ["film link 2"]);
  });

  it("a new row from the editor path has a fresh id even if the list had none", () => {
    let s = start([{ label: "Legacy", url: GOOD(1) }], counter(1));
    s = setRows(s, [...rowsOf(s), newFilmRow(rowsOf(s).map((r) => r.id), counter(10))]);
    assert.deepEqual(rowsOf(s).map((r) => r.id), [idOf(1), idOf(10)]);
    assert.equal(new Set(rowsOf(s).map((r) => r.id)).size, 2);
  });

  it("an edit that drops or repeats ids is repaired at once, and never takes another row's link", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }], counter(500));
    s = setRows(s, [{ label: "One", url: BAD }, { id: idOf(2), label: "Two", url: GOOD(2) }, { id: idOf(2), label: "Copy", url: BAD }]);
    const ids = rowsOf(s).map((r) => r.id);
    assert.equal(new Set(ids).size, 3);
    assert.ok(ids.every(isFilmId));
    s = finish(s);
    assert.equal(savedOf(s)[0].url, "", "a row that lost its id is a new row: no old link is given to it");
  });

  it("a failed save changes nothing: every row keeps its id and its saved link, and the edits are still waiting", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = patch(s, idOf(1), { url: GOOD(5) });
    const savedBefore = s.saved;
    s = reduce(s, { type: "mock-save-start" });
    s = reduce(s, { type: "mock-save-fail" });
    assert.equal(s.saving, false);
    assert.equal(s.saved, savedBefore);
    assert.deepEqual(rowsOf(s).map((r) => r.id), [idOf(1)]);
    assert.ok(describeSave(s).pending.length > 0);
    s = reduce(s, { type: "mock-save-retry" }); // nothing is sent again until the athlete asks
    s = finish(s);
    assert.equal(savedUrl(s, idOf(1)), GOOD(5));
  });

  it("an edit made while a save is in flight is NOT confirmed by that save: it stays pending for the next one", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = patch(s, idOf(1), { url: GOOD(2) });
    s = reduce(s, { type: "mock-save-start" });
    s = patch(s, idOf(1), { url: GOOD(3) });
    s = reduce(s, { type: "mock-save-finish", now: 1 });
    assert.equal(savedUrl(s, idOf(1)), GOOD(2), "what the attempt carried, and no more");
    assert.ok(describeSave(s).pending.length > 0, "the later edit is still waiting");
    s = finish(s);
    assert.equal(savedUrl(s, idOf(1)), GOOD(3));
    assert.deepEqual(rowsOf(s).map((r) => r.id), [idOf(1)], "ids unchanged throughout");
  });

  it("when the stored copy moved on (another tab, another revision), rows are still matched by id alone", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }, { id: idOf(3), label: "Three", url: GOOD(3) }]);
    s = setRows(s, rowsOf(s).map((r) => ({ ...r, url: BAD })));
    // somewhere else: row 1's link changed, rows 2 and 3 swapped places, row 3 was deleted and a look-alike added
    s = { ...s, saved: profileWith([{ id: idOf(2), label: "Two", url: GOOD(22) }, { id: idOf(1), label: "One", url: GOOD(11) }, { id: idOf(9), label: "Three", url: GOOD(33) }]) };
    const picture = getAt(reduce(s, { type: "mock-save-start" }).saved, ["data", "highlightLinks"]);
    assert.ok(Array.isArray(picture));
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.url]), [[idOf(1), GOOD(11)], [idOf(2), GOOD(22)], [idOf(3), ""]]);
  });
});

describe("film rows and the account", () => {
  it("an action for another owner never touches the draft", () => {
    const s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    const change = (p: Profile) => setAt(p, ["data", "bio"], "x");
    assert.equal(reduce(s, { type: "commit", change, key: null, now: 1, owner: "b" }), s);
    assert.equal(reduce(s, { type: "mock-save-start", owner: "b" }), s);
    assert.equal(reduce(s, { type: "mock-save-finish", now: 1, owner: "b" }), s);
    assert.equal(reduce(s, { type: "mock-save-fail", owner: "b" }), s);
    assert.notEqual(reduce(s, { type: "commit", change, key: null, now: 1, owner: "a" }), s, "its own owner still works");
  });

  it("another account's saved links never become this account's, even when the row ids are the same", () => {
    // Account A has a good saved link on row 1. Account B opens a draft whose row has the SAME id and a refused link.
    const a = start([{ id: idOf(1), label: "Shared", url: GOOD(1) }], counter(100), "a");
    const b = start([{ id: idOf(1), label: "Shared", url: BAD }], counter(100), "b");
    assert.equal(savedUrl(a, idOf(1)), GOOD(1));
    assert.equal(savedUrl(b, idOf(1)), "", "B's baseline is built from B's own profile only");
    assert.equal(b.owner, "b");
    const after = finish(b);
    assert.equal(savedUrl(after, idOf(1)), "");
  });

  it("ids are never carried between accounts by the generator: a second account's new rows are new ids", () => {
    const gen = counter(1);
    const a = start([], gen, "a");
    const b = start([], gen, "b");
    const ra = setRows(a, [newFilmRow([], gen)]);
    const rb = setRows(b, [newFilmRow([], gen)]);
    assert.notEqual(rowsOf(ra)[0].id, rowsOf(rb)[0].id);
  });
});

describe("film rows keep their own poster and focus point", () => {
  const withArt = (): Row[] => [
    { id: idOf(1), label: "Same", url: GOOD(1), poster: "assets/img/one.jpg", x: 0.1, y: 0.2 },
    { id: idOf(2), label: "Same", url: GOOD(1), poster: "assets/img/two.jpg", x: 0.8, y: 0.9 },
  ];

  it("through reordering, a refused link, and a delete, the art stays on its own row", () => {
    let s = start(withArt());
    s = setRows(s, [{ ...rowsOf(s)[1], url: BAD }, rowsOf(s)[0]]);
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.poster, r.url]), [[idOf(2), "assets/img/two.jpg", GOOD(1)], [idOf(1), "assets/img/one.jpg", GOOD(1)]]);
    s = setRows(s, rowsOf(s).filter((r) => r.id !== idOf(2)));
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.poster, r.x, r.y]), [[idOf(1), "assets/img/one.jpg", 0.1, 0.2]]);
  });
});

describe("review findings (film-row identity)", () => {
  it("a row that repeats another row's id, even when put first, takes nobody's saved link", () => {
    let s = start([{ id: idOf(1), label: "Original", url: GOOD(1) }]);
    s = setRows(s, [{ id: idOf(1), label: "Pasted ahead", url: BAD }, { id: idOf(1), label: "Original", url: GOOD(1) }]);
    const ids = rowsOf(s).map((r) => r.id);
    assert.equal(new Set(ids).size, 2, "both repaired");
    assert.ok(!ids.includes(idOf(1)), "the shared id names neither");
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => r.url), ["", GOOD(1)], "the refused copy has nothing; the original's link is its own value, as typed");
  });

  it("every id this session has seen stays reserved, including a deleted row's (undo can bring it back)", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }, { id: idOf(2), label: "Two", url: GOOD(2) }]);
    s = setRows(s, rowsOf(s).slice(0, 1));
    assert.ok(knownFilmIds(s).has(idOf(2)), "from the history");
    assert.ok(knownFilmIds(s).has(idOf(1)));
    // a repeating generator is steered past every known id
    const taken = knownFilmIds(s);
    const repeating: IdGenerator = (() => { const queue = [idOf(2), idOf(1), idOf(2), idOf(3)]; return () => queue.shift()!; })();
    assert.equal(freshFilmId(taken, repeating), idOf(3));
    s = setRows(s, [...rowsOf(s), { ...newFilmRow(taken, counter(2)), url: BAD }]);
    s = finish(s);
    assert.deepEqual(savedOf(s).map((r) => [r.id, r.url]), [[idOf(1), GOOD(1)], [idOf(3), ""]], "the new row did not inherit the deleted row's link");
  });

  it("an id stays reserved after its row is gone AND its history was cleared by a later edit", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = setRows(s, [...rowsOf(s), { id: idOf(2), label: "Two", url: "" }]);
    s = reduce(s, { type: "undo" });
    s = reduce(s, { type: "commit", change: (p) => setAt(p, ["data", "bio"], "Another edit clears redo"), key: null, now: 99999 });
    assert.equal(s.future.length, 0);
    assert.ok(!rowsOf(s).some((r) => r.id === idOf(2)));
    assert.ok(knownFilmIds(s).has(idOf(2)), "still reserved");
  });

  it("a change that only gives a row a new identity is still a pending change, so the saved picture learns it", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = setRows(s, [{ id: idOf(7), label: "One", url: GOOD(1) }]);
    assert.ok(describeSave(s).pending.length > 0, "the draft alone would see no change");
    s = finish(s);
    assert.equal(describeSave(s).pending.length, 0, "and it settles");
    s = finish(patch(s, idOf(7), { url: BAD }));
    assert.equal(savedUrl(s, idOf(7)), GOOD(1), "the new row now has a confirmed link to keep");
  });

  it("a late completion confirms nothing: after a failure, for another attempt, or with no save in the air", () => {
    let s = start([{ id: idOf(1), label: "One", url: GOOD(1) }]);
    s = patch(s, idOf(1), { url: GOOD(2) });
    const before = s.saved;
    assert.equal(reduce(s, { type: "mock-save-finish", now: 1 }), s, "no save in the air");
    s = reduce(s, { type: "mock-save-start" });
    s = reduce(s, { type: "mock-save-fail" });
    assert.equal(reduce(s, { type: "mock-save-finish", now: 1 }).saved, before, "after a failure");
    s = reduce(reduce(s, { type: "mock-save-retry" }), { type: "mock-save-start" });
    assert.equal(s.attempt, 2);
    assert.equal(reduce(s, { type: "mock-save-finish", now: 1, attempt: 1 }), s, "a finish from the first attempt");
    assert.equal(reduce(s, { type: "mock-save-fail", attempt: 1 }), s, "a failure from the first attempt");
    s = reduce(s, { type: "mock-save-finish", now: 1, attempt: 2 });
    assert.equal(savedUrl(s, idOf(1)), GOOD(2));
  });

  it("older rows open with the same ids every time with no generator given, and different lists or owners do not share them", () => {
    const old = [{ label: "One", url: GOOD(1) }, { label: "One", url: GOOD(1) }];
    const ids = (rows: Row[], owner = "a") => rowsOf(initialState(profileWith(rows), { owner })).map((r) => r.id);
    assert.deepEqual(ids(old), ids(old));
    assert.ok(ids(old).every(isFilmId));
    assert.equal(new Set(ids(old)).size, 2, "even identical rows get different ids");
    assert.notDeepEqual(ids(old), ids(old, "b"));
    assert.notDeepEqual(ids(old), ids([{ label: "One", url: GOOD(2) }, ...old.slice(1)]));
    assert.deepEqual(urls(rowsOf(initialState(profileWith(old), { owner: "a" }))), [GOOD(1), GOOD(1)], "no data changed");
    assert.match(idFromText("x"), FILM_ID_PATTERN);
  });
});

describe("film rows: no link can ever move to another row (random operation sequences)", () => {
  const prng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const GOODS = [1, 2, 3, 4, 5, 6].map(GOOD);
  const BADS = [BAD, "ftp://nope.test/x", "javascript:alert(1)", "https://user:pw@host.test/x", "not a link"];

  it("1,500 sequences: a saved link is empty or a link typed into that same row; ids stay unique and stable; nothing refused is ever saved", () => {
    for (let seed = 1; seed <= 1500; seed += 1) {
      const rnd = prng(seed);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
      const gen = counter(1000);
      let token = 0;
      /** Every link ever typed into a row, by its hidden token (a key the editor keeps on the row). */
      const typed = new Map<number, Set<string>>();
      const idByToken = new Map<number, string>();
      const mk = (label: string, url: string): Row => {
        const t = ++token;
        typed.set(t, new Set([url]));
        return { label, url, tok: t };
      };
      let s = start([mk("A", GOOD(1)), mk("A", ""), mk("", GOOD(2))], gen);
      for (const r of rowsOf(s)) idByToken.set(r.tok as number, r.id as string);

      for (let step = 0; step < 40; step += 1) {
        const rows = rowsOf(s);
        const op = Math.floor(rnd() * 11);
        if (op === 0 && rows.length < 8) {
          const row = { ...mk(pick(["A", "B", ""]), pick(["", ...GOODS, ...BADS])), ...newFilmRow(rows.map((r) => r.id), gen) };
          idByToken.set(row.tok as number, row.id as string);
          s = setRows(s, [...rows, row]);
        } else if (op === 1 && rows.length > 0) {
          s = setRows(s, rows.filter((_, i) => i !== Math.floor(rnd() * rows.length)));
        } else if (op === 2 && rows.length > 0) {
          const i = Math.floor(rnd() * rows.length);
          s = setRows(s, rows.map((r, j) => (j === i ? { ...r, label: pick(["A", "B", "", "New"]) } : r)));
        } else if (op >= 3 && op <= 5 && rows.length > 0) {
          const i = Math.floor(rnd() * rows.length);
          const url = pick(["", ...GOODS, ...BADS]);
          typed.get(rows[i].tok as number)!.add(url);
          s = setRows(s, rows.map((r, j) => (j === i ? { ...r, url } : r)));
        } else if (op === 6 && rows.length > 1) {
          const i = Math.floor(rnd() * rows.length);
          const j = Math.floor(rnd() * rows.length);
          const c = rows.slice();
          [c[i], c[j]] = [c[j], c[i]];
          s = setRows(s, c);
        } else if (op === 7) s = reduce(s, { type: "undo" });
        else if (op === 8) s = reduce(s, { type: "redo" });
        else if (op === 9) s = finish(s);
        else if (op === 10) {
          // a reload where the draft persists: what was saved is what comes back
          s = initialState(s.saved, { owner: "a", newId: gen });
          for (const r of rowsOf(s)) idByToken.set(r.tok as number, r.id as string);
        }

        const now = rowsOf(s);
        const nowIds = now.map((r) => r.id);
        assert.ok(nowIds.every(isFilmId), `seed ${seed} step ${step}: well formed ids`);
        assert.equal(new Set(nowIds).size, nowIds.length, `seed ${seed} step ${step}: unique ids`);
        for (const r of now) assert.equal(r.id, idByToken.get(r.tok as number), `seed ${seed} step ${step}: an id never changes`);
        for (const r of savedOf(s)) {
          const was = typed.get(r.tok as number);
          assert.ok(was, `seed ${seed} step ${step}: a saved row is a row that was made`);
          assert.ok(r.url === "" || was!.has(r.url as string), `seed ${seed} step ${step}: saved link ${String(r.url)} was never typed into this row`);
          assert.notEqual(classifyLink(r.url), "refused", `seed ${seed} step ${step}: nothing refused is saved`);
        }
      }
    }
  });
});
