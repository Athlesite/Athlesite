/**
 * The Studio shell's state: one profile, its undo history, what is on screen, and a MOCK save.
 * Pure: no browser, no network, no storage.
 *
 * Willy's Studio (design-v1.2 `store.js`) keeps one profile `{ data, design }` as the whole truth;
 * every change goes through `commit`, a burst of changes to one thing is one undo step, and the
 * panel and the preview only read it. This is the same model, as a reducer.
 *
 * Saving is a stand-in. Nothing is written anywhere: not to storage, not to a server. "Saved"
 * therefore only ever means "the mock accepted it", and the status says so. Anything the draft
 * cannot keep (`studioToDraft(...).unsupported`) counts as unsaved work for as long as it has a
 * value, so a navigation warning protects it too. See docs/proposals/studio-u2-shell.md.
 */

import { noteMove } from "@/studio/shell/restored";
import { studioNameOf, studioToDraft, diffFields, type StudioProfile } from "@/lib/studio-draft-mapping";
import { editorOrder, hiddenOf, normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { isFilmId, legacyIdGenerator, randomFilmId, withFilmIds, type IdGenerator } from "@/lib/studio-film-id";
import { projectFilm } from "@/lib/studio-film-rows";
import { PICK_FIELDS, PICK_SECTIONS, hasField } from "@/studio/shell/pick";
import type { LookCatalogEntry } from "@/lib/studio-render/index";

export type Screen = "home" | "design" | `section:${string}`;
export type View = "edit" | "visitor";
export type Device = "desktop" | "phone";
/** "away": on a phone, the tools slide fully off the page in visitor view (design-v1.4 B06). */
export type Sheet = "peek" | "half" | "full" | "away";

export const HISTORY_LIMIT = 100;
/** Changes to the same thing within this window share one undo step (Willy: 900 ms). */
export const MERGE_MS = 900;

export type ShellState = {
  profile: Profile;
  past: Profile[];
  future: Profile[];
  lastKey: string | null;
  lastAt: number;
  /** What the mock last accepted. Never anything real. */
  saved: Profile;
  savedAt: number | null;
  /** A mock save is "in flight" until it finishes or fails. */
  saving: boolean;
  /** Every film row id this session has ever had, even for a row since removed and its history cleared by a later edit. */
  seen: ReadonlySet<string>;
  /**
   * Why sending is stopped. "failed": the mock save did not go through. "uncertain": it is not known whether it did.
   * Either way NOTHING is sent again by itself; the athlete chooses (design-v1.4 T04 retries every 5 seconds, which is
   * prototype-only: an unknown outcome must be checked first, never resent blindly).
   */
  problem: "failed" | "uncertain" | null;
  /** What the save in the air was sending, so a check that finds it can accept exactly that. */
  inFlight: Profile | null;
  /** Which save attempt is current. A completion that names another attempt (a late one) is ignored. */
  attempt: number;
  view: View;
  device: Device;
  screen: Screen;
  sheet: Sheet;
  /** Where the sheet was before the tools went away, so Edit brings them back there. */
  sheetBeforeVisit: Exclude<Sheet, "away"> | null;
  /** Counts "Play opening" presses; the preview plays the opening once per change. */
  opening: number;
  /** A field to bring into view and focus, set by clicking the page. */
  focus: { section: string | null; field: string | null; nonce: number } | null;
  /** Whose draft this is (the mock has no accounts: the test athlete). An action for another owner is ignored. */
  owner: string | null;
  /** Makes the id of a new film row. Injected, so tests can be exact. */
  newId: IdGenerator;
  /**
   * Connected to a draft adapter only: the adapter's `loadId` this profile was loaded from, or null when it holds
   * the neutral base (opening, hidden, no draft). Edits are sent only while this is the adapter's current load.
   */
  loadedFrom: number | null;
  /** Where to go back to when the next profile arrives: set only when the profile was dropped to be replaced in place. */
  resumeScreen: Screen | null;
  /** The adapter's identity epoch when `resumeScreen` was set: it is used only by a profile that arrives in the same one. */
  resumeEpoch: number | null;
};

const clone = <T,>(value: T): T => structuredClone(value);

export function initialState(profile: Profile, options: { owner?: string | null; newId?: IdGenerator } = {}): ShellState {
  const newId = options.newId ?? randomFilmId;
  // Older mock drafts have no row ids: they are given in row order, in the profile and so in the saved picture too.
  // With no generator injected they come from the list itself, so the same draft opens with the same ids every time.
  const start = clone(profile);
  ensureFilmIds(start, options.newId ?? legacyIdGenerator(options.owner ?? null, getAt(start, ["data", "highlightLinks"])));
  return {
    profile: start,
    past: [],
    future: [],
    lastKey: null,
    lastAt: 0,
    // A profile that opens with a refused film link has no accepted copy of it.
    saved: withAcceptedLinks(start, { data: {} } as Profile),
    savedAt: null,
    saving: false,
    attempt: 0,
    problem: null,
    inFlight: null,
    seen: new Set(),
    view: "edit",
    device: "desktop",
    screen: "home",
    sheet: "peek",
    sheetBeforeVisit: null,
    opening: 0,
    focus: null,
    owner: options.owner ?? null,
    newId,
    loadedFrom: null,
    resumeScreen: null,
    resumeEpoch: null,
  };
}

export type Action =
  | { type: "commit"; change: (draft: Profile) => void; key?: string | null; now: number; owner?: string }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "view"; view: View }
  | { type: "device"; device: Device }
  | { type: "go"; screen: Screen }
  | { type: "sheet"; sheet: Sheet }
  | { type: "play" }
  | { type: "pick"; section: string | null; field: string | null }
  /**
   * A draft adapter handed the Studio a profile to show (a draft opened, a conflict resolved), or the neutral base
   * again (`loadId` null) because nothing may be shown. History, the saved picture and any waiting problem are
   * replaced: they belonged to the profile before. The view, device and screen the athlete is on stay.
   */
  | { type: "load"; profile: Profile; loadId: number | null; keepScreen?: boolean; epoch?: number }
  | { type: "mock-save-start"; owner?: string }
  | { type: "mock-save-finish"; now: number; owner?: string; attempt?: number }
  /** The mock save did not go through: nothing is accepted, nothing is lost, and every row keeps its id. */
  | { type: "mock-save-fail"; owner?: string; attempt?: number }
  /** The mock cannot tell whether the save went through. Sending stops until it is checked. */
  | { type: "mock-save-uncertain"; owner?: string; attempt?: number }
  /** The athlete asks to save again after a failure. */
  | { type: "mock-save-retry"; owner?: string }
  /** The athlete asks to check an uncertain save: `found` says whether what was sent is what is stored. */
  | { type: "mock-save-reconcile"; owner?: string; found: boolean; now: number };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A step of the history with the link name (`data.slug`) the page has NOW. The link belongs to the page, not to an edit
 * (design-v1.11 section 4): an Undo that brought an old one back would save it to the draft while the live page stays at
 * the new one. No step of this history can change it, in either direction.
 */
function withLinkOf(step: Profile, now: Profile): Profile {
  if (same(step.data.slug, now.data.slug)) return step;
  const data = { ...step.data };
  if ("slug" in now.data) data.slug = now.data.slug;
  else delete data.slug;
  return { ...step, data };
}

export function reduce(state: ShellState, action: Action): ShellState {
  // An action meant for another owner (the account changed under it) never touches this draft.
  if ("owner" in action && action.owner !== undefined && action.owner !== state.owner) return state;
  switch (action.type) {
    case "commit": {
      const draft = clone(state.profile);
      action.change(draft);
      ensureFilmIds(draft, state.newId, knownFilmIds(state));
      if (same(draft, state.profile)) return state;
      const key = action.key ?? null;
      const merge = key !== null && key === state.lastKey && action.now - state.lastAt < MERGE_MS;
      const past = merge ? state.past : [...state.past, state.profile].slice(-HISTORY_LIMIT);
      return { ...state, profile: draft, past, future: [], lastKey: key, lastAt: action.now, seen: new Set([...state.seen, ...knownFilmIds({ profile: state.profile, saved: state.saved, past: [], future: [] }), ...knownFilmIds({ profile: draft, saved: state.saved, past: [], future: [] })]) };
    }
    case "undo": {
      if (state.past.length === 0) return state;
      const profile = withLinkOf(state.past[state.past.length - 1], state.profile);
      return { ...state, profile, past: state.past.slice(0, -1), future: [...state.future, state.profile], lastKey: null };
    }
    case "redo": {
      if (state.future.length === 0) return state;
      const profile = withLinkOf(state.future[state.future.length - 1], state.profile);
      return { ...state, profile, future: state.future.slice(0, -1), past: [...state.past, state.profile], lastKey: null };
    }
    case "view":
      if (state.view === action.view) return state;
      // Phones: a visitor sees the page, not the tools. The sheet slides fully away and Edit brings it back to where it
      // was (the sheet only exists on narrow screens; on wide ones the value is unused).
      if (action.view === "visitor") return { ...state, view: "visitor", sheetBeforeVisit: state.sheet === "away" ? state.sheetBeforeVisit : state.sheet, sheet: "away" };
      return { ...state, view: action.view, sheet: state.sheetBeforeVisit ?? (state.sheet === "away" ? "peek" : state.sheet), sheetBeforeVisit: null };
    case "device":
      return state.device === action.device ? state : { ...state, device: action.device };
    case "go":
      return state.screen === action.screen ? state : { ...state, screen: action.screen };
    case "sheet":
      return state.sheet === "away" ? state : { ...state, sheet: action.sheet };
    case "play":
      return { ...state, opening: state.opening + 1 };
    case "pick": {
      // Only names the renderer really emits (pick.ts). Anything else changes nothing.
      if (action.section !== null && !PICK_SECTIONS.has(action.section)) return state;
      if (action.field !== null && !hasField(action.field)) return state;
      const { section, field } = action;
      if (section === null && field === null) return state;
      if (field === null && (section === "nav" || section === "footer")) return state;
      const target = field !== null ? PICK_FIELDS[field].section : section === "hero" ? "cover" : section;
      return {
        ...state,
        screen: `section:${target}` as Screen,
        sheet: state.sheet === "peek" ? "half" : state.sheet,
        focus: { section: target, field, nonce: (state.focus?.nonce ?? 0) + 1 },
      };
    }
    case "load": {
      const fresh = initialState(action.profile, { owner: state.owner });
      return {
        ...fresh,
        newId: state.newId,
        loadedFrom: action.loadId,
        view: state.view,
        device: state.device,
        // A profile that arrives after nothing was shown (a first open, a return from signed out, another account) starts
        // at the home screen: where the last one was working is nobody else's business. Only a profile dropped to be
        // replaced in place (a conflict choice, `keepScreen`) comes back to the screen the athlete was on.
        screen:
          action.loadId === null
            ? action.keepScreen ? state.screen : "home"
            : state.loadedFrom === null && state.resumeScreen !== null && state.resumeEpoch === (action.epoch ?? null)
              ? state.resumeScreen
              : state.loadedFrom === null ? "home" : state.screen,
        resumeScreen: action.loadId === null && action.keepScreen ? state.screen : null,
        resumeEpoch: action.loadId === null && action.keepScreen ? (action.epoch ?? null) : null,
        sheet: state.sheet,
        sheetBeforeVisit: state.sheetBeforeVisit,
        opening: state.opening,
      };
    }
    case "mock-save-start":
      // Nothing starts while a failure or an unknown outcome waits for the athlete.
      return state.saving || state.problem ? state : { ...state, saving: true, attempt: state.attempt + 1, inFlight: clone(state.profile) };
    case "mock-save-fail":
      // Only the save that is in the air can fail; a late message about an earlier one changes nothing.
      return state.saving && (action.attempt === undefined || action.attempt === state.attempt) ? { ...state, saving: false, problem: "failed" } : state;
    case "mock-save-uncertain":
      return state.saving && (action.attempt === undefined || action.attempt === state.attempt) ? { ...state, saving: false, problem: "uncertain" } : state;
    case "mock-save-retry":
      // Only a plain failure may be sent again on request. An unknown outcome has to be checked first.
      return state.problem === "failed" ? { ...state, problem: null, inFlight: null } : state;
    case "mock-save-reconcile": {
      if (state.problem !== "uncertain") return state;
      // Found: what was sent is what is stored (the edits made since stay pending). Not found: nothing was stored, and
      // the athlete is asked: it becomes a plain failure, so sending again is their choice, never automatic.
      if (!action.found || !state.inFlight) return { ...state, problem: "failed", inFlight: null };
      return { ...state, problem: null, inFlight: null, saved: withAcceptedLinks(state.inFlight, state.saved), savedAt: action.now };
    }
    case "mock-save-finish":
      // A finish with no save in the air, or for another attempt, is a late message: it confirms nothing.
      if (!state.saving || (action.attempt !== undefined && action.attempt !== state.attempt)) return state;
      // A save confirms exactly what IT sent (the profile as the attempt started). An edit made while it was in the air
      // stays pending and goes with the next attempt: it must never be marked saved by a save that did not carry it.
      return { ...state, saving: false, inFlight: null, saved: withAcceptedLinks(state.inFlight ?? state.profile, state.saved), savedAt: action.now };
  }
}

export const canUndo = (state: ShellState) => state.past.length > 0;
export const canRedo = (state: ShellState) => state.future.length > 0;

// ——— The mock save and the unsaved-work count ———

export type SaveReport = {
  /** For the status line's colour: "saving" while the mock works or edits wait, else "saved". */
  state: "saving" | "saved" | "error";
  /** Sending is stopped: see `ShellState.problem`. */
  problem: "failed" | "uncertain" | null;
  /** Studio names of edits the mock has not accepted yet. */
  pending: string[];
  /** Studio names of fields with a value that a draft has no place for. They count as unsaved. */
  cannotSave: string[];
  /**
   * Film links the product's rule would refuse, as "film link 2". They stay on screen exactly as typed and are
   * UNSAVED until fixed; nothing else is held back for them (design-v1.3 section 10, and the saving policy in
   * docs/proposals/studio-design-v1.3-integration.md).
   */
  needsFixing: string[];
  /** Pending, cannot-save and needs-fixing: what leaving the page would lose. */
  unsavedCount: number;
  text: string;
  detail: string;
};

/**
 * What the mock save is willing to take of the profile as it is now. A film link the product's rule refuses is not
 * taken: that row keeps the link last CONFIRMED for the same row id (or none, for a row the saved picture has never
 * held), so a refused replacement never overwrites a good saved link and never counts as saved. A link cleared on
 * purpose is taken as empty. Everything else is taken as typed. Rows are matched by id only, never by title or
 * position (src/lib/studio-film-rows.ts). The profile itself is never changed.
 */
function withAcceptedLinks(profile: Profile, saved: Profile): Profile {
  const out = clone(profile);
  const rows = getAt(out, ["data", "highlightLinks"]);
  if (!Array.isArray(rows)) return out;
  const stored = getAt(saved, ["data", "highlightLinks"]);
  (out.data as Record<string, unknown>).highlightLinks = projectFilm(rows, stored).rows;
  return out;
}

/**
 * Every film row id this session has seen: on screen, in the undo and redo history, and in the saved picture. None of
 * them is handed out again, so a deleted row (which undo can bring back) never shares its id with a new one.
 */
export function knownFilmIds(state: Pick<ShellState, "profile" | "past" | "future" | "saved"> & { seen?: ReadonlySet<string> }): Set<string> {
  const found = new Set<string>(state.seen ?? []);
  for (const profile of [state.profile, state.saved, ...state.past, ...state.future]) {
    const rows = getAt(profile, ["data", "highlightLinks"]);
    if (Array.isArray(rows)) for (const row of rows) if (row !== null && typeof row === "object" && isFilmId((row as { id?: unknown }).id)) found.add((row as { id: string }).id);
  }
  return found;
}

/** Gives any film row without a usable id one (older drafts, a list built some other way). Changes `profile`. */
function ensureFilmIds(profile: Profile, newId: IdGenerator, reserved?: ReadonlySet<string>): void {
  const rows = getAt(profile, ["data", "highlightLinks"]);
  if (!Array.isArray(rows)) return;
  const next = withFilmIds(rows, newId, reserved);
  if (next.changed) (profile.data as Record<string, unknown>).highlightLinks = next.rows;
}

/** Names for design pieces in plain words. */
const DESIGN_WORDS: Record<string, string> = { design_settings: "page design" };

/** Design settings the athlete has not touched are the look's own defaults: nothing of theirs to lose. */
function untouchedDesign(profile: Profile, path: string): boolean {
  const defaults = normalizeForEditing({});
  const at = path.split(".");
  return JSON.stringify(getAt(profile, ["design", ...at])) === JSON.stringify(getAt(defaults, ["design", ...at]));
}

export function describeSave(state: ShellState): SaveReport {
  const accepted = withAcceptedLinks(state.profile, state.saved);
  const now = studioToDraft(accepted as StudioProfile);
  const cannotSave = [
    ...now.unsupported.data.map((key) => key),
    ...now.unsupported.social.map((key) => `social.${key}`),
    ...now.unsupported.design.filter((path) => !untouchedDesign(state.profile, path)).map((path) => `design.${path}`),
  ].sort();
  const blocked = new Set(cannotSave);
  const before = studioToDraft(state.saved as StudioProfile);
  const changed = Object.keys(diffFields(before.fields, now.fields));
  // A draft holds no row ids, so a change that only gives a row a new identity looks like nothing to it. The saved
  // picture must still learn it, or that row has no confirmed link to fall back on.
  if (!changed.includes("highlight_links") && !same(getAt(accepted, ["data", "highlightLinks"]), getAt(state.saved, ["data", "highlightLinks"]))) changed.push("highlight_links");
  const pending = changed.map((field) => DESIGN_WORDS[field] ?? studioNameOf(field)).filter((name) => !blocked.has(name));
  const links = getAt(state.profile, ["data", "highlightLinks"]);
  const needsFixing = projectFilm(links, getAt(state.saved, ["data", "highlightLinks"])).refused.map((i) => `film link ${i + 1}`);
  const unsavedCount = pending.length + cannotSave.length + needsFixing.length;

  const waiting = state.saving || pending.length > 0 || needsFixing.length > 0;
  const problem = state.problem;
  const mock = "Mock only: nothing is stored anywhere.";
  let text: string;
  if (problem === "failed") text = "Mock save failed: not saved";
  else if (problem === "uncertain") text = "Mock save: not sure it went through";
  else if (state.saving) text = "Mock-saving…";
  else if (pending.length > 0) text = pending.length === 1 ? "1 edit not mock-saved yet" : `${pending.length} edits not mock-saved yet`;
  else if (state.savedAt === null && cannotSave.length === 0) text = "Mock save: nothing changed yet";
  else text = "Mock-saved, nothing stored";
  if (cannotSave.length > 0) text += ` · ${cannotSave.length} ${cannotSave.length === 1 ? "field" : "fields"} can’t be saved yet`;
  if (needsFixing.length > 0) text += ` · ${needsFixing.length} film ${needsFixing.length === 1 ? "link needs" : "links need"} fixing`;

  const lines = [mock];
  if (problem === "failed") lines.push("The mock save did not go through, so your latest changes are not saved. Nothing is sent again by itself: choose “Save again” when you’re ready.");
  if (problem === "uncertain") lines.push("We can’t tell whether the last mock save went through. Nothing is sent again until it is checked: choose “Check what was saved”.");
  if (pending.length > 0) lines.push(`Waiting for the mock save: ${pending.join(", ")}.`);
  if (cannotSave.length > 0) {
    lines.push(
      `${cannotSave.length} ${cannotSave.length === 1 ? "field has" : "fields have"} nowhere to be saved yet and would be lost if you left now: ${cannotSave.join(", ")}.`
    );
  }
  if (needsFixing.length > 0) {
    lines.push(`Kept exactly as typed, and not saved until fixed: ${needsFixing.join(", ")}. The rest of the page is not held back.`);
  }
  return { state: problem ? "error" : waiting ? "saving" : "saved", problem, pending, cannotSave, needsFixing, unsavedCount, text, detail: lines.join(" ") };
}

// ——— Edits ———

/** Sets a value at a path inside the profile, creating objects on the way. Never touches other keys. */
export function setAt(profile: Profile, path: readonly (string | number)[], value: unknown): void {
  let at = profile as unknown as Record<string | number, unknown>;
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i];
    if (key === "__proto__" || key === "constructor" || key === "prototype") return;
    const next = at[key];
    if (typeof next !== "object" || next === null) at[key] = typeof path[i + 1] === "number" ? [] : {};
    at = at[key] as Record<string | number, unknown>;
  }
  const last = path[path.length - 1];
  if (last === "__proto__" || last === "constructor" || last === "prototype") return;
  at[last] = value;
}

export function getAt(profile: Profile, path: readonly (string | number)[]): unknown {
  let at: unknown = profile;
  for (const key of path) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
}

export function moveSection(profile: Profile, look: LookCatalogEntry | undefined, key: string, by: -1 | 1): void {
  const order = editorOrder(profile, look?.order ?? []);
  const from = order.indexOf(key);
  const to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return;
  order.splice(to, 0, order.splice(from, 1)[0]);
  profile.design.order = order;
  noteMove(profile, key); // so Undo and Redo name the section that was moved, not its neighbor
}

export function toggleSection(profile: Profile, key: string): void {
  const hidden = hiddenOf(profile);
  profile.design.hidden = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key];
}

/** A look keeps the athlete's own accent, layouts and photo choice; palette, fonts and cover belong to the look. */
export function chooseLook(profile: Profile, look: LookCatalogEntry): void {
  if (profile.design.look === look.id) return;
  const layout = (profile.design.layout ?? {}) as Record<string, unknown>;
  profile.design.look = look.id;
  profile.design.palette = look.palettes[0]?.id ?? "";
  profile.design.type = "";
  profile.design.layout = { ...layout, cover: "" };
}
