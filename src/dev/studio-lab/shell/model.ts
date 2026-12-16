/**
 * The Studio shell's state: one profile, its undo history, what is on screen, and a MOCK save.
 * LOCAL DEVELOPMENT ONLY. Pure: no browser, no network, no storage.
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

import { studioNameOf, studioToDraft, diffFields, type StudioProfile } from "@/lib/studio-draft-mapping";
import { editorOrder, hiddenOf, highlightUrlProblem, normalizeForEditing, type Profile } from "@/lib/studio-render/sections";
import { PICK_FIELDS, PICK_SECTIONS, hasField } from "@/dev/studio-lab/shell/pick";
import type { LookCatalogEntry } from "@/lib/studio-render/index";

export type Screen = "home" | "design" | `section:${string}`;
export type View = "edit" | "visitor";
export type Device = "desktop" | "phone";
export type Sheet = "peek" | "half" | "full";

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
  /** A mock save is "in flight" until `finishMockSave`. */
  saving: boolean;
  view: View;
  device: Device;
  screen: Screen;
  sheet: Sheet;
  /** Counts "Play opening" presses; the preview plays the opening once per change. */
  opening: number;
  /** A field to bring into view and focus, set by clicking the page. */
  focus: { section: string | null; field: string | null; nonce: number } | null;
};

const clone = <T,>(value: T): T => structuredClone(value);

export function initialState(profile: Profile): ShellState {
  return {
    profile: clone(profile),
    past: [],
    future: [],
    lastKey: null,
    lastAt: 0,
    // A profile that opens with a refused film link has no accepted copy of it.
    saved: withAcceptedLinks(profile, { data: {} } as Profile),
    savedAt: null,
    saving: false,
    view: "edit",
    device: "desktop",
    screen: "home",
    sheet: "peek",
    opening: 0,
    focus: null,
  };
}

export type Action =
  | { type: "commit"; change: (draft: Profile) => void; key?: string | null; now: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "view"; view: View }
  | { type: "device"; device: Device }
  | { type: "go"; screen: Screen }
  | { type: "sheet"; sheet: Sheet }
  | { type: "play" }
  | { type: "pick"; section: string | null; field: string | null }
  | { type: "mock-save-start" }
  | { type: "mock-save-finish"; now: number };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function reduce(state: ShellState, action: Action): ShellState {
  switch (action.type) {
    case "commit": {
      const draft = clone(state.profile);
      action.change(draft);
      if (same(draft, state.profile)) return state;
      const key = action.key ?? null;
      const merge = key !== null && key === state.lastKey && action.now - state.lastAt < MERGE_MS;
      const past = merge ? state.past : [...state.past, state.profile].slice(-HISTORY_LIMIT);
      return { ...state, profile: draft, past, future: [], lastKey: key, lastAt: action.now };
    }
    case "undo": {
      if (state.past.length === 0) return state;
      const profile = state.past[state.past.length - 1];
      return { ...state, profile, past: state.past.slice(0, -1), future: [...state.future, state.profile], lastKey: null };
    }
    case "redo": {
      if (state.future.length === 0) return state;
      const profile = state.future[state.future.length - 1];
      return { ...state, profile, future: state.future.slice(0, -1), past: [...state.past, state.profile], lastKey: null };
    }
    case "view":
      return state.view === action.view ? state : { ...state, view: action.view, sheet: action.view === "visitor" ? "peek" : state.sheet };
    case "device":
      return state.device === action.device ? state : { ...state, device: action.device };
    case "go":
      return state.screen === action.screen ? state : { ...state, screen: action.screen };
    case "sheet":
      return { ...state, sheet: action.sheet };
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
    case "mock-save-start":
      return state.saving ? state : { ...state, saving: true };
    case "mock-save-finish":
      // The mock accepts whatever the profile is NOW, which may be newer than when it started.
      return { ...state, saving: false, saved: withAcceptedLinks(state.profile, state.saved), savedAt: action.now };
  }
}

export const canUndo = (state: ShellState) => state.past.length > 0;
export const canRedo = (state: ShellState) => state.future.length > 0;

// ——— The mock save and the unsaved-work count ———

export type SaveReport = {
  /** For the status line's colour: "saving" while the mock works or edits wait, else "saved". */
  state: "saving" | "saved";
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
 * taken: the row keeps whatever valid link was saved at that position (or none), so a refused replacement never
 * overwrites a good saved link and never counts as saved. Everything else is taken as typed. The profile itself is
 * never changed; this is only the picture of what is saved.
 */
/** A film link value the product would refuse: text it rejects, or a value that is not text at all (imported data). */
function refusedLink(url: unknown): boolean {
  if (url === undefined) return false; // no value yet is an empty row; anything else must be acceptable text
  return typeof url !== "string" || highlightUrlProblem(url) !== "";
}

function withAcceptedLinks(profile: Profile, saved: Profile): Profile {
  const out = clone(profile);
  const rows = getAt(out, ["data", "highlightLinks"]);
  if (!Array.isArray(rows)) return out;
  const before = getAt(saved, ["data", "highlightLinks"]);
  rows.forEach((row) => {
    const r = row as { url?: unknown } | null;
    if (r === null || typeof r !== "object") return;
    if (!refusedLink(r.url)) return;
    // Rows carry no id, so "the same row" is the one with the same title, when exactly one row has it.
    // KNOWN LIMIT (mock only): delete one row and rename another to its title in one pause and the survivor is taken
    // for it. Real saving (U3) must carry a stable id on each row; titles cannot tell rows apart.
    // A row that cannot be matched has nothing saved behind it. It is never given another row's link.
    const label = (x: unknown) => (x as { label?: unknown } | null)?.label;
    const rowsBefore = Array.isArray(before) ? before : [];
    // A title shared by several rows (or blank) is ambiguous: then nothing is reused.
    const mine = label(r);
    const sharing = (list: unknown[]) => list.filter((x) => label(x) === mine).length;
    const same = sharing(rows) === 1 && sharing(rowsBefore) === 1 ? rowsBefore.find((b) => label(b) === mine) : undefined;
    const old = (same as { url?: unknown } | null | undefined)?.url;
    (r as { url: string }).url = typeof old === "string" && highlightUrlProblem(old) === "" ? old : "";
  });
  return out;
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
  const now = studioToDraft(withAcceptedLinks(state.profile, state.saved) as StudioProfile);
  const cannotSave = [
    ...now.unsupported.data.map((key) => key),
    ...now.unsupported.social.map((key) => `social.${key}`),
    ...now.unsupported.design.filter((path) => !untouchedDesign(state.profile, path)).map((path) => `design.${path}`),
  ].sort();
  const blocked = new Set(cannotSave);
  const before = studioToDraft(state.saved as StudioProfile);
  const changed = Object.keys(diffFields(before.fields, now.fields));
  const pending = changed.map((field) => DESIGN_WORDS[field] ?? studioNameOf(field)).filter((name) => !blocked.has(name));
  const links = getAt(state.profile, ["data", "highlightLinks"]);
  const needsFixing = (Array.isArray(links) ? links : []).flatMap((row, i) =>
    row !== null && typeof row === "object" && refusedLink((row as { url?: unknown }).url) ? [`film link ${i + 1}`] : []
  );
  const unsavedCount = pending.length + cannotSave.length + needsFixing.length;

  const waiting = state.saving || pending.length > 0 || needsFixing.length > 0;
  const mock = "Mock only: nothing is stored anywhere.";
  let text: string;
  if (state.saving) text = "Mock-saving…";
  else if (pending.length > 0) text = pending.length === 1 ? "1 edit not mock-saved yet" : `${pending.length} edits not mock-saved yet`;
  else if (state.savedAt === null && cannotSave.length === 0) text = "Mock save: nothing changed yet";
  else text = "Mock-saved, nothing stored";
  if (cannotSave.length > 0) text += ` · ${cannotSave.length} ${cannotSave.length === 1 ? "field" : "fields"} can’t be saved yet`;
  if (needsFixing.length > 0) text += ` · ${needsFixing.length} film ${needsFixing.length === 1 ? "link needs" : "links need"} fixing`;

  const lines = [mock];
  if (pending.length > 0) lines.push(`Waiting for the mock save: ${pending.join(", ")}.`);
  if (cannotSave.length > 0) {
    lines.push(
      `${cannotSave.length} ${cannotSave.length === 1 ? "field has" : "fields have"} nowhere to be saved yet and would be lost if you left now: ${cannotSave.join(", ")}.`
    );
  }
  if (needsFixing.length > 0) {
    lines.push(`Kept exactly as typed, and not saved until fixed: ${needsFixing.join(", ")}. The rest of the page is not held back.`);
  }
  return { state: waiting ? "saving" : "saved", pending, cannotSave, needsFixing, unsavedCount, text, detail: lines.join(" ") };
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
