/**
 * Presentation-layer constraint for the Studio preview. LOCAL DEVELOPMENT ONLY, NOT SECURITY-APPROVED.
 *
 * Whatever is about to be rendered is cleaned first, so the approved renderer never sees hidden
 * direction-changing characters, oversized lists, odd value types, links a draft would refuse, or
 * image references that point anywhere but the page's own photo folder. The renderer is not
 * changed; this runs in front of it. The iframe sandbox and the page's own policy
 * (`preview-document.ts`) are the real containment; this keeps the page honest and the output
 * small and predictable.
 *
 * It is NOT the draft validator and does not change it. Whether the invisible-character rule
 * should be shared is the open review item in docs/proposals/url-rule-invisible-characters.md.
 * The character list below is written as numbers so no invisible character lives in this file.
 */

import { isAcceptableHighlightUrl } from "@/lib/highlight-url";

export type ConstrainChange = { path: string; reason: string };
/** `rejected` means the input was too large to check, so nothing of it is used. */
export type ConstrainResult<T> = { value: T; changes: ConstrainChange[]; rejected: boolean };

export const LIMITS = {
  depth: 6,
  link: 2048,
  nodes: 20000,
  keysPerObject: 80,
  defaultArray: 60,
  string: 6000,
  arrays: {
    gallery: 24,
    highlightLinks: 8,
    filmLinks: 8,
    profileLinks: 10,
    stats: 16,
    milestones: 12,
    results: 60,
    nilOffers: 12,
    nilAudience: 8,
    nilPartners: 12,
  } as Record<string, number>,
};

/** Code point ranges removed from every string. Not kept: they hide, reorder or smuggle text. */
const REMOVED: Array<[number, number]> = [
  [0x00, 0x08], [0x0b, 0x0c], [0x0e, 0x1f], [0x7f, 0x9f], // controls, except tab, newline, return
  [0xad, 0xad], // soft hyphen
  [0x34f, 0x34f], // combining grapheme joiner
  [0x61c, 0x61c], // arabic letter mark
  [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f], // fillers and mongolian selectors
  [0x200b, 0x200b], // zero width space (ZWJ, ZWNJ, LRM and RLM are kept: real scripts need them)
  [0x2028, 0x202e], // line and paragraph separators, bidi embeddings and overrides
  [0x2060, 0x206f], // word joiner, invisible operators, deprecated format controls, bidi isolates
  [0x3164, 0x3164], [0xfe00, 0xfe0f], // hangul filler, variation selectors
  [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff9, 0xfffb], // byte order mark, halfwidth filler, annotation marks
  [0xe0000, 0xe0fff], // tag characters and variation selector supplement
];

function rangeSource(): string {
  const hex = (n: number) => (n > 0xffff ? "\\u{" + n.toString(16) + "}" : "\\u" + n.toString(16).padStart(4, "0"));
  return REMOVED.map(([a, b]) => (a === b ? hex(a) : hex(a) + "-" + hex(b))).join("");
}
const REMOVED_RE = new RegExp("[" + rangeSource() + "]", "gu");
/** Design choices the renderer looks up by name. They are plain values, never objects or lists. */
const DESIGN_CHOICES = new Set(["look", "palette", "type", "accent", "intro", "motion", "photo"]);
/** Fields the renderer treats as text (it trims, splits and measures them). A number or flag is written out as text, anything else is emptied. */
const TEXT_KEYS = new Set(["label", "title", "detail", "caption", "alt", "context", "value", "year", "body", "name"]);
/** Numbers the renderer converts with Number(). Anything that is not a number or text of one is removed (the renderer then uses its default). */
const NUMBER_KEYS = /^(heroPhoto(PositionX|PositionY|Zoom)|(position|focus)[XY]?|zoom)$/;
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Images may only be a relative path inside the page's own photo folder. */
export function isAllowedImagePath(value: string): boolean {
  if (!/^assets\/img\/[A-Za-z0-9._\-/]+$/.test(value)) return false;
  if (value.split("/").some((part) => part === ".." || part === "." || part === "")) return false;
  return /\.(jpe?g|png|webp|avif|gif)$/i.test(value);
}

const IMAGE_KEY = /(^src$|^poster$|.Url$|.Src$)/;
const LINK_KEY = /^(url|href|link)$/i;

export function cleanText(value: string): string {
  // Cut first so work stays bounded, make the text well-formed (a lone surrogate would make the
  // renderer's address encoding throw), then remove the hidden characters.
  const bounded = value.length > LIMITS.string * 2 ? value.slice(0, LIMITS.string * 2) : value;
  return bounded.toWellFormed().normalize("NFC").replace(REMOVED_RE, "");
}

export function constrainProfile<T>(input: T): ConstrainResult<T> {
  const changes: ConstrainChange[] = [];
  const note = (path: string, reason: string) => {
    if (changes.length < 200) changes.push({ path, reason });
  };

  let budget = LIMITS.nodes;
  // `design` is the top-level key of the profile. Tracked by position, never by matching the path text.
  function walk(value: unknown, path: string, key: string, depth: number, inDesign: boolean): unknown {
    if (--budget < 0) {
      if (budget === -1) changes.push({ path, reason: "input was too large; the rest was removed" }); // never dropped by the report cap
      return undefined;
    }
    // Links and images are plain text. Anything else in their place is refused before it reaches the renderer.
    if ((LINK_KEY.test(key) || IMAGE_KEY.test(key)) && value !== null && value !== undefined && typeof value !== "string") {
      note(path, "a link or image must be text; removed");
      return "";
    }
    if (NUMBER_KEYS.test(key) && value !== null && value !== undefined && typeof value !== "number" && typeof value !== "string") {
      note(path, "a number was expected; removed");
      return undefined;
    }
    if (TEXT_KEYS.has(key) && value !== null && value !== undefined && typeof value !== "string") {
      if (typeof value === "number" || typeof value === "boolean") return walk(String(value), path, key, depth, inDesign);
      note(path, "text was expected; removed");
      return "";
    }
    if (value === null || value === undefined) return value === undefined ? undefined : null;
    if (typeof value === "boolean") return value;
    if (typeof value === "number") {
      if (Number.isFinite(value)) return value;
      note(path, "number was not finite");
      return null;
    }
    if (typeof value === "string") {
      let out = cleanText(value);
      if (LINK_KEY.test(key) && value.length > LIMITS.link) {
        note(path, "link is too long; removed");
        return "";
      }
      if (LINK_KEY.test(key) && out !== value.trim() && out !== value) {
        // A link with hidden characters inside is refused whole, never silently repaired: the
        // repaired address could be a different place than the one the athlete pasted.
        note(path, "link had hidden characters inside it; removed");
        return "";
      }
      if (out !== value) note(path, "removed hidden or direction-changing characters");
      if (out.length > LIMITS.string) {
        out = out.slice(0, LIMITS.string).toWellFormed(); // the cut may split a surrogate pair
        note(path, "text was too long and was cut");
      }
      if (out !== "" && LINK_KEY.test(key) && !isAcceptableHighlightUrl(out)) {
        note(path, "link is not one a draft would accept; removed");
        return "";
      }
      // A design choice is a name from a fixed list, never an inherited object property.
      if (inDesign && out in Object.prototype) {
        note(path, "not a valid design choice; removed");
        return "";
      }
      if (out !== "" && IMAGE_KEY.test(key) && !isAllowedImagePath(out)) {
        note(path, "image is not inside the page's own photo folder; removed");
        return "";
      }
      return out;
    }
    if (inDesign && depth === 2 && DESIGN_CHOICES.has(key) && typeof value === "object") {
      note(path, "a design choice must be a plain value; removed");
      return undefined;
    }
    if (depth >= LIMITS.depth) {
      note(path, "nested too deeply; removed");
      return undefined;
    }
    if (Array.isArray(value)) {
      const max = LIMITS.arrays[key] ?? LIMITS.defaultArray;
      if (value.length > max) note(path, "list was too long and was cut to " + max);
      const out: unknown[] = [];
      // Lists of names in the design are looked up as property names, so they hold text only.
      const names = inDesign && (key === "hidden" || key === "order");
      for (const [i, item] of value.slice(0, max).entries()) {
        if (names && typeof item !== "string") {
          note(path + "[" + i + "]", "a name must be text; removed");
          continue;
        }
        const cleaned = walk(item, path + "[" + i + "]", key, depth + 1, inDesign);
        out.push(cleaned === undefined ? null : cleaned);
      }
      return out;
    }
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const k of Object.keys(value as object)) {
        if (budget < 0) break;
        if (BLOCKED_KEYS.has(k)) {
          note(path + "." + k, "key not allowed; removed");
          continue;
        }
        if (++count > LIMITS.keysPerObject) {
          // Cutting by key order could drop a recognised field (such as the hidden sections) in
          // favour of unknown ones, so an object this wide makes the whole profile refused.
          changes.push({ path, reason: "input was too large; object had too many keys" });
          budget = -1;
          break;
        }
        const cleanedKey = cleanText(k);
        if (cleanedKey !== k) note(path + "." + k, "hidden characters in a key; removed from the name");
        if (cleanedKey === "" || BLOCKED_KEYS.has(cleanedKey)) continue;
        const v = walk((value as Record<string, unknown>)[k], path + "." + cleanedKey, cleanedKey, depth + 1, inDesign || (depth === 0 && cleanedKey === "design"));
        if (v !== undefined) out[cleanedKey] = v;
      }
      return out;
    }
    note(path, "value type not allowed (" + typeof value + "); removed");
    return undefined;
  }

  const walked = walk(input, "$", "", 0, false) as T;
  // A partly-read profile would be filled in with defaults (hidden sections could appear), so a
  // profile that spent the whole budget is refused outright.
  if (budget < 0) return { value: { data: {}, design: {} } as T, changes, rejected: true };
  return { value: walked, changes, rejected: false };
}
