/**
 * What each section's editing screen contains. Plain data, so a test can
 * check it against the profile the page really uses.
 *
 * Willy's Studio has an editor per section (`src/studio/editors.js`, 43 KB, with photo upload,
 * sport suggestions, a results table and more). The shell edits the fields below. A section or a
 * field it does not edit is NOT dropped: nothing here ever writes a key it does not list, and the
 * whole profile stays in state and is rendered, so those values are kept as they are (and a
 * profile with values a draft cannot hold shows them as unsaved work, see model.ts).
 * `NOT_IN_SHELL` lists what is left for U3.
 */

import { getAt } from "@/studio/shell/model";
import { highlightUrlProblem, positionsFor, sportChoices, sportUsesNumber, type Profile } from "@/lib/studio-render/sections";
import { DATA_FIELD_MAP, SOCIAL_FIELD_MAP } from "@/lib/studio-draft-mapping";
import type { StudioPlace } from "@/studio/shell/place";

export type FieldKind = "text" | "textarea" | "number" | "select" | "switch";

export type Field = {
  kind: FieldKind;
  /** Where the value lives, from the profile root: ["data", "firstName"]. */
  path: readonly string[];
  label: string;
  hint?: string;
  short?: boolean;
  maxLength?: number;
  options?: { value: string; label: string }[];
  /** Suggestions offered while typing, never forced. */
  suggestions?: string[];
  /** The value that means "off" for a switch, and the one that means "on". */
  placeholder?: string;
  /** A select that shows one part of a stored value (height: feet and inches share one number). */
  read?: (profile: Profile) => string;
  /** The value to store when this select is changed. Never guesses what the athlete did not choose. */
  write?: (profile: Profile, value: string) => unknown;
  disabled?: (profile: Profile) => boolean;
  /** A name: phones start each word with a capital (design-v1.13). */
  caps?: "words";
  /** A quiet note about the value as typed, or "" (design-v1.13). It never stops saving. */
  note?: (value: string) => string;
};

/** Height is stored as inches. Feet come first; inches wait for feet, and clearing feet clears the height (design-v1.4 B07). */
const heightFeet = (p: Profile): string => { const n = Number(getAt(p, ["data", "heightIn"])); return Number.isFinite(n) && n > 0 ? String(Math.floor(n / 12)) : ""; };
const heightInches = (p: Profile): string => { const n = Number(getAt(p, ["data", "heightIn"])); return Number.isFinite(n) && n > 0 ? String(n % 12) : ""; };
export const writeHeightFeet = (p: Profile, value: string): number | null => { const f = parseInt(value, 10); return Number.isFinite(f) ? f * 12 + (parseInt(heightInches(p), 10) || 0) : null; };
export const writeHeightInches = (p: Profile, value: string): number | null => { const f = parseInt(heightFeet(p), 10); return Number.isFinite(f) ? f * 12 + (parseInt(value, 10) || 0) : (getAt(p, ["data", "heightIn"]) as number | null); };
const FEET: [string, string][] = [["", "–"], ...[4, 5, 6, 7].map((f): [string, string] => [String(f), `${f} ft`])];
const INCHES: [string, string][] = [["", "–"], ...Array.from({ length: 12 }, (_, i): [string, string] => [String(i), `${i} in`])];

export type ListField = {
  key: string;
  label: string;
  kind: "text" | "textarea";
  short?: boolean;
  /** Takes the whole row (Willy: the film Link box). */
  wide?: boolean;
  placeholder?: string;
  maxLength?: number;
  /**
   * What is wrong with this value ('' when nothing is): a link that will not save. Shown under the box once the
   * athlete has left it (not while they are still typing), cleared the moment it is fixed. The text is never changed.
   */
  problem?: (value: string) => string;
  /** A link box takes just the link out of a pasted message (design-v1.13). */
  link?: boolean;
};

export type ListSpec = {
  kind: "list";
  path: readonly string[];
  itemName: string;
  addLabel: string;
  empty: string;
  max: number;
  blank: () => Record<string, unknown>;
  fields: ListField[];
  /** Each row carries a stable `id` (a lowercase UUID v4) made when the row is added. Film rows do. */
  identity?: boolean;
  /** Photos are not added or removed in the shell (no uploads yet); their text is edited. */
  fixedItems?: boolean;
};

export type EditorSpec = {
  title: string;
  kicker?: string;
  note?: string;
  items: (Field | ListSpec)[];
};

const text = (path: string[], label: string, extra: Partial<Field> = {}): Field => ({ kind: "text", path: ["data", ...path], label, ...extra });
const choose = (path: string[], label: string, options: [string, string][], extra: Partial<Field> = {}): Field => ({
  kind: "select", path: ["data", ...path], label, options: options.map(([value, name]) => ({ value, label: name })), ...extra,
});

/** Sections with an editor in the shell. */
export const EDITED_SECTIONS = ["cover", "film", "stats", "story", "custom", "milestones", "gallery", "nil", "details"] as const;

/** Honest list of what the shell does not edit yet (shown on its screens, and in the U2 note). */
export const NOT_IN_SHELL = [
  "photo upload, focus point and zoom",
  "video posters",
  "the results table",
  "sport-specific details and stat ideas",
  "NIL offers, audience and partners",
  "profile links and the other social links",
  "first run, file save and open, publishing, Remix",
] as const;

/** A page can link to an email address or a site; a phone number is refused by the renderer (design-v1.13 `editors.js`). */
const phoneNote = (value: string): string => (/^[+(]?\d[\d\s().+-]{6,}$/.test(value.trim()) ? "A phone number won’t show on your page. Use an email address or a link." : "");

const STORED: ReadonlySet<string> = new Set([...DATA_FIELD_MAP.map(([key]) => `data.${key}`), ...SOCIAL_FIELD_MAP.map(([key]) => `data.social.${key}`)]);
/** What the app says where the lab's words would be untrue or about the lab. */
const APP_NOTES: Record<string, string> = {
  film: "Put the video you want watched first at the top.",
  nil: "Offers, audience and partners aren’t part of the pilot yet.",
};
const APP_HINTS: Record<string, string> = { "data.recruitingContact": "Private for now: published pages don’t show it yet." };

/**
 * The section's screen for where the Studio runs. In the app a box appears only if a draft can keep what is typed in it: text that
 * would be gone after a reload is not asked for. Null when nothing is left; the screen then says so.
 */
export function editorIn(place: StudioPlace, section: string, profileSport: unknown): EditorSpec | null {
  const spec = editorFor(section, profileSport);
  if (place === "lab" || spec === null) return spec;
  const items = spec.items.filter((item) => STORED.has(item.path.join(".")))
    .map((item) => ("fields" in item || !APP_HINTS[item.path.join(".")] ? item : { ...item, hint: APP_HINTS[item.path.join(".")] }));
  return items.length > 0 ? { ...spec, note: APP_NOTES[section], items } : null;
}

export function editorFor(section: string, profileSport: unknown): EditorSpec | null {
  switch (section) {
    case "cover":
      return {
        title: "Cover",
        kicker: "Section",
        items: [
          text(["firstName"], "First name", { short: true, maxLength: 40, caps: "words" }),
          text(["lastName"], "Last name", { short: true, maxLength: 40, caps: "words" }),
          { kind: "select", path: ["data", "sport"], label: "Sport", options: [{ value: "", label: "Choose…" }, ...sportChoices().map((s) => ({ value: s.id, label: s.label }))] },
          text(["position"], "Where you play", { maxLength: 50, suggestions: positionsFor(profileSport) }),
          ...(sportUsesNumber(profileSport) ? [text(["jerseyNumber"], "Number", { short: true, maxLength: 3 })] : []),
          choose(["level"], "Level", [["hs", "High school"], ["college", "College"], ["pro", "Pro"], ["amateur", "Amateur"]], { short: true }),
          text(["schoolOrTeam"], "School or team", { maxLength: 80 }),
          text(["tagline"], "Headline", { maxLength: 90, hint: "One line under your name." }),
        ],
      };
    case "film":
      return {
        title: "Film",
        kicker: "Section",
        note: "Put the video you want watched first at the top. The Reel layout stays in Studio.",
        items: [{
          kind: "list", path: ["data", "highlightLinks"], itemName: "Video", addLabel: "Add a video", empty: "No videos yet. Paste a Hudl, YouTube or Vimeo link to add one.", max: 8, identity: true,
          blank: () => ({ label: "", url: "" }),
          fields: [
            { key: "label", label: "Title", kind: "text", maxLength: 80 },
            { key: "url", label: "Link", kind: "text", wide: true, placeholder: "https://www.hudl.com/…", maxLength: 300, problem: highlightUrlProblem, link: true },
          ],
        }],
      };
    case "stats":
      return {
        title: "Stats",
        kicker: "Section",
        items: [{
          kind: "list", path: ["data", "stats"], itemName: "Number", addLabel: "Add a number", empty: "No numbers yet. Empty rows stay off your page.", max: 16,
          blank: () => ({ label: "", value: "", context: "" }),
          fields: [
            { key: "label", label: "What", kind: "text", maxLength: 60 },
            { key: "value", label: "Number", kind: "text", short: true, maxLength: 20 },
            { key: "context", label: "When or where", kind: "text", short: true, maxLength: 60 },
          ],
        }],
      };
    case "story":
      return {
        title: "Story",
        kicker: "Section",
        items: [{ kind: "textarea", path: ["data", "bio"], label: "About you", maxLength: 2000, hint: "Your own words, in your own voice." }],
      };
    case "custom":
      return {
        title: "Your section",
        kicker: "Section",
        note: "Your own title and words. It shows once it has both.",
        items: [
          text(["custom", "title"], "Title", { maxLength: 60 }),
          { kind: "textarea", path: ["data", "custom", "body"], label: "Words", maxLength: 1500 },
        ],
      };
    case "milestones":
      return {
        title: "Milestones",
        kicker: "Section",
        items: [{
          kind: "list", path: ["data", "milestones"], itemName: "Milestone", addLabel: "Add a milestone", empty: "No milestones yet.", max: 12,
          blank: () => ({ year: "", title: "", detail: "" }),
          fields: [
            { key: "year", label: "Year", kind: "text", short: true, maxLength: 12 },
            { key: "title", label: "What happened", kind: "text", maxLength: 80 },
            { key: "detail", label: "A line more", kind: "text", maxLength: 160 },
          ],
        }],
      };
    case "gallery":
      return {
        title: "Gallery",
        kicker: "Section",
        note: "Photo upload is not in the shell yet: describe, caption and reorder the photos already here.",
        items: [{
          kind: "list", path: ["data", "gallery"], itemName: "Photo", addLabel: "Add a photo", empty: "No photos.", max: 24, fixedItems: true,
          blank: () => ({ src: "", alt: "", caption: "" }),
          fields: [
            { key: "alt", label: "Describe it (for screen readers)", kind: "text", maxLength: 200 },
            { key: "caption", label: "Caption", kind: "text", maxLength: 120 },
          ],
        }],
      };
    case "nil":
      return {
        title: "NIL",
        kicker: "Section",
        note: "Offers, audience and partners are not editable here yet; what is there is kept.",
        items: [
          { kind: "switch", path: ["data", "nilOpen"], label: "I’m open to NIL" },
          { kind: "textarea", path: ["data", "nilInterests"], label: "What you’re looking for", maxLength: 400 },
          text(["nilContact"], "Where NIL inquiries go", { maxLength: 120, note: phoneNote }),
        ],
      };
    case "details":
      return {
        title: "Details & contact",
        kicker: "Section",
        items: [
          text(["city"], "Hometown", { short: true, maxLength: 60 }),
          text(["state"], "State", { short: true, maxLength: 20 }),
          choose(["heightIn"], "Height: feet", FEET, { short: true, read: heightFeet, write: writeHeightFeet }),
          choose(["heightIn"], "Inches", INCHES, { short: true, read: heightInches, write: writeHeightInches, disabled: (p) => heightFeet(p) === "" }),
          choose(["recruitingStatus"], "Recruiting", [["undecided", "Not said"], ["open", "Open to offers"], ["not_open", "Not open"]]),
          text(["recruitingContact"], "Contact", { maxLength: 120, hint: "Becomes the Contact button on your page.", note: phoneNote }),
          text(["social", "instagram"], "Instagram", { short: true, maxLength: 60 }),
          text(["social", "youtube"], "YouTube", { short: true, maxLength: 120 }),
        ],
      };
    default:
      return null;
  }
}
