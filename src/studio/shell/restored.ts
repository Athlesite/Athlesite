/**
 * What Undo or Redo brought back: where it is on the page, and its name.
 * design-v1.11 (`studio-v1/src/studio/app.js`, `whatChanged`). No DOM, and no athlete's words: a name is a section or a setting.
 */

import { SECTION_LABELS, editorOrder, hiddenOf, type Profile } from "@/lib/studio-render/sections";

/** A place on the page: its section, and if known the field and the list row (`stats:2`) inside it. */
export type Place = { section: string; field: string; item: string };
export type Restored = { name: string; place: Place | null };

/** The section a move on the list was for, noted against the page it produced: two neighbors swapped look alike. */
const moves = new WeakMap<Profile, string>();
export const noteMove = (after: Profile, section: string) => void moves.set(after, section);
export const movedIn = (after: Profile) => moves.get(after);

const at = (section: string, field = "", item = ""): Place => ({ section, field, item });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const FIELD_PLACE: Record<string, [string, string, string]> = {
  bio: ["story", "bio", "Bio"], tagline: ["cover", "tagline", "Tagline"], firstName: ["cover", "name", "Name"], lastName: ["cover", "name", "Name"],
  highlightLinks: ["film", "", "Film"], stats: ["stats", "", "Stats"], results: ["results", "", "Results"], resultsTitle: ["results", "", "Results"], resultColumns: ["results", "", "Results"],
  milestones: ["milestones", "", "Milestones"], gallery: ["gallery", "", "Gallery"], custom: ["custom", "", "Your section"], gpa: ["details", "", "Details"], intendedMajor: ["details", "", "Details"],
  sportDetails: ["details", "", "Details"], heightIn: ["details", "", "Height"], weightLb: ["details", "", "Weight"], social: ["footer", "", "Social links"], profileLinks: ["details", "", "Recruiting profiles"],
  recruitingContact: ["details", "", "Contact"], recruitingNotes: ["details", "", "Recruiting"], recruitingStatus: ["details", "", "Recruiting"],
};
const ITEM_SECTION: ReadonlySet<string> = new Set(["stats", "highlightLinks", "results", "milestones", "gallery"]);
const DESIGN_NAMES: Record<string, string> = { look: "Look", palette: "Colors", accent: "Colors", type: "Fonts", photo: "Photo style", intro: "Opening", motion: "Motion" };
const LAYOUT_NAMES: Record<string, string> = { stats: "Stats", gallery: "Gallery", film: "Film" };

/** The first thing that differs between the page as it was (`a`) and as it is now (`b`). Null: nothing does. */
export function whatChanged(a: Profile, b: Profile, lookOrder: (profile: Profile) => readonly string[], moved?: string): Restored | null {
  const was = a.data as Record<string, unknown>, now = b.data as Record<string, unknown>;
  // The link is the page's, never an undo step.
  const keys = [...new Set([...Object.keys(now), ...Object.keys(was)])].filter((k) => k !== "slug" && !same(was[k], now[k]));
  if (keys.length > 6) return { name: "Your whole page", place: null };
  const key = keys[0];
  if (key) {
    if (/^heroPhoto/.test(key)) return { name: "Cover photo", place: at("cover", "heroPhoto") };
    if (/^nil/.test(key)) return { name: "NIL", place: at("nil") };
    const [section, field, name] = FIELD_PLACE[key] ?? ["cover", "", "Your details"];
    let item = "";
    const list = now[key], before = was[key];
    if (ITEM_SECTION.has(key) && Array.isArray(list) && Array.isArray(before) && list.length >= before.length) {
      const i = list.findIndex((x, n) => !same(x, before[n]));
      if (i >= 0) item = `${key}:${i}`;
    }
    return { name, place: at(section, field, item) };
  }
  const da = a.design as Record<string, unknown>, db = b.design as Record<string, unknown>;
  const g = [...new Set([...Object.keys(db), ...Object.keys(da)])].find((k) => !same(da[k], db[k]));
  if (!g) return null;
  if (g === "hidden") {
    const h = hiddenOf(b), was2 = hiddenOf(a);
    const k = [...h, ...was2].find((x) => was2.includes(x) !== h.includes(x)) ?? "";
    return { name: `${SECTION_LABELS[k] ?? "Section"} ${h.includes(k) ? "hidden" : "showing"}`, place: k ? at(k) : null };
  }
  if (g === "order") {
    const x = editorOrder(a, lookOrder(a)), y = editorOrder(b, lookOrder(b));
    const k = moved ?? y.find((s) => same(x.filter((v) => v !== s), y.filter((v) => v !== s))) ?? "";
    return { name: `${SECTION_LABELS[k] ?? "Section"} order`, place: k ? at(k) : null };
  }
  if (g === "layout") {
    const la = (da.layout ?? {}) as Record<string, unknown>, lb = (db.layout ?? {}) as Record<string, unknown>;
    const k = [...new Set([...Object.keys(lb), ...Object.keys(la)])].find((v) => !same(la[v], lb[v])) ?? "cover";
    return { name: `${LAYOUT_NAMES[k] ?? "Cover"} layout`, place: at(LAYOUT_NAMES[k] ? k : "cover") };
  }
  // Look, colors, fonts: the whole page changed, so it is all on screen already.
  return { name: DESIGN_NAMES[g] ?? "Design", place: null };
}

/** "Undone: stats". NIL keeps its capitals. */
export function restoredNote(direction: "undo" | "redo", restored: Restored | null): string {
  const name = restored ? (restored.name.startsWith("NIL") ? restored.name : restored.name.charAt(0).toLowerCase() + restored.name.slice(1)) : "your last change";
  return `${direction === "undo" ? "Undone" : "Redone"}: ${name}`;
}
