/**
 * Willy's Studio profile <-> our private draft fields.
 *
 * Pure functions; nothing here reaches a database, a browser or storage.
 *
 * The Studio edits one object, `{ data, design }`. A draft stores 31 named fields
 * (draft-fields.ts). This file is the whole mapping between them, in one table, so nothing
 * crosses by accident.
 *
 * Three rules:
 *   1. Values cross AS TYPED. Nothing is clamped or repaired here: a value the draft refuses
 *      must reach the session as typed, so the session can hold it and say so. Three exceptions,
 *      each explained where it happens: half an emoji and the zero character are left out; film links are sent as `{label, url}` only (the draft
 *      accepts nothing else) with spaces trimmed, and a recruiting status the draft cannot hold
 *      is not sent at all, and is reported.
 *   2. Whatever has nowhere to go is REPORTED, never dropped. `unsupported` lists every Studio
 *      field that has a value but no draft field (jersey number, stats, photos...), and every
 *      design key the contract does not know. The editor keeps them in the Studio's own memory
 *      and must say they are not stored.
 *   3. Going back (`draftToStudio`) lays draft fields over the Studio profile it started from, so
 *      the Studio-only fields survive a reload of the draft.
 */

import { parseDesignSettings } from "@/lib/design-settings";
import type { DraftFields } from "@/lib/draft-fields";
import { trimLink } from "@/lib/studio-link-check";
import { isFilmId } from "@/lib/studio-film-id";

export type StudioProfile = { data: Record<string, unknown>; design: Record<string, unknown> };

/** Studio data key -> draft field, for the values that cross as they are. */
export const DATA_FIELD_MAP = [
  ["slug", "slug"],
  ["firstName", "first_name"],
  ["lastName", "last_name"],
  ["sport", "sport"],
  ["position", "position"],
  ["classYear", "class_year"],
  ["schoolOrTeam", "school_or_team"],
  ["city", "city"],
  ["state", "state"],
  ["heightIn", "height_in"],
  ["weightLb", "weight_lb"],
  ["bio", "bio"],
  // The draft keeps the path of the athlete's own private photo (an object in their draft folder), and nothing else of it.
  ["heroPhotoPath", "hero_photo_path"],
  ["heroPhotoPositionX", "hero_photo_position_x"],
  ["heroPhotoPositionY", "hero_photo_position_y"],
  ["heroPhotoZoom", "hero_photo_zoom"],
  ["highlightLinks", "highlight_links"],
  ["recruitingStatus", "recruiting_status"],
  ["recruitingContact", "recruiting_contact"],
  ["recruitingNotes", "recruiting_notes"],
  ["nilOpen", "nil_open"],
  ["nilContact", "nil_contact"],
  ["nilInterests", "nil_interests"],
] as const satisfies readonly (readonly [string, keyof DraftFields])[];

/** Studio `data.social.<key>` -> draft field. */
export const SOCIAL_FIELD_MAP = [
  ["instagram", "social_instagram"],
  ["twitter", "social_twitter"],
  ["tiktok", "social_tiktok"],
  ["hudl", "social_hudl"],
  ["youtube", "social_youtube"],
  ["website", "social_website"],
] as const satisfies readonly (readonly [string, keyof DraftFields])[];

/**
 * Studio keys that are only for looking at, never information the athlete could lose. `heroPhotoUrl` is a small preview copy
 * of the draft photo, held in memory by the Studio lab and never stored (the draft stores the photo's path instead).
 */
const DISPLAY_ONLY_DATA_KEYS: ReadonlySet<string> = new Set(["heroPhotoUrl"]);

const MAPPED_DATA_KEYS: ReadonlySet<string> = new Set([...DATA_FIELD_MAP.map(([key]) => key), ...DISPLAY_ONLY_DATA_KEYS, "social"]);

/** The draft fields a Studio edit can change. The hero photo path is one; the profile photo path is not (no editor for it yet). */
export const EDITABLE_DRAFT_FIELDS: readonly (keyof DraftFields)[] = [
  ...DATA_FIELD_MAP.map(([, field]) => field),
  ...SOCIAL_FIELD_MAP.map(([, field]) => field),
  "design_settings",
];

/** What the Studio holds that a draft cannot keep. */
export type Unsupported = {
  /** Studio data keys with a value and no draft field, e.g. `jerseyNumber`, `stats`. */
  data: string[];
  /** Design keys our contract does not know, as paths. None today: every setting the Studio has is stored. */
  design: string[];
  /** Social links beyond the six we store. */
  social: string[];
};

export type MappedStudio = {
  /** What a draft would hold for this profile. Design keys the contract refuses are left out. */
  fields: Partial<DraftFields>;
  unsupported: Unsupported;
};

/**
 * Half of an emoji (a box that is full can cut one in two) and the invisible zero character: no database can store them, and one
 * used to hold back the whole field. The page leaves them out too (design-v1.13 `profile.js`). The Studio's box keeps what was typed.
 */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|\u0000/g;
const storable = (value: unknown): unknown => (typeof value === "string" ? value.replace(LONE, "") : value);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a Studio value says anything: empty text, zero, false, no items and null say nothing. */
export function hasValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return false;
  if (Array.isArray(value)) return value.some(hasValue);
  if (isObject(value)) return Object.values(value).some(hasValue);
  return true;
}

/** Deep equality for JSON-like values, independent of key order. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameValue(a[key], b[key]));
  }
  return false;
}

/** Design keys the contract refuses as unknown, as paths. Probed against the real contract. */
export function unknownDesignKeys(design: unknown): string[] {
  const result = parseDesignSettings(design);
  return result.ok ? [] : result.violations.filter((v) => v.code === "unknown-key").map((v) => v.path);
}

/** A copy of the design without the given key paths (`mark`, `layout.tilt`). */
function withoutPaths(design: Record<string, unknown>, paths: readonly string[]): Record<string, unknown> {
  const copy = structuredClone(design);
  for (const path of paths) {
    const [head, ...rest] = path.split(".");
    if (rest.length === 0) delete copy[head];
    else if (isObject(copy[head])) delete (copy[head] as Record<string, unknown>)[rest.join(".")];
  }
  return copy;
}

/** A recruiting status the Studio offers and a draft cannot hold yet (founders: approved, not built). */
export const UNSTORABLE_RECRUITING_STATUS = "committed";

/** The film link keys a draft stores. Anything else on a link is presentation only. */
const LINK_KEYS = ["label", "url"];
/** The Studio's stable row id. Not stored by a draft (yet), so it is never sent; it stays on the Studio's row. */
const ROW_ID_KEY = "id";

/**
 * A film link as a draft takes it: `label` and `url` only, with spaces around the address trimmed.
 * Whatever else the Studio keeps on a link (a poster, a focus point) stays in the Studio. Anything
 * that is not a link is passed through untouched, so the draft refuses it and the athlete is told.
 */
function filmLinksForDraft(links: unknown): unknown {
  if (!Array.isArray(links)) return links;
  return links.map((link) => {
    if (!isObject(link)) return link;
    return { label: storable(link.label ?? ""), url: trimLink(storable(link.url ?? "")) };
  });
}

/** Names of presentation-only link keys that hold something, e.g. `highlightLinks.poster`. */
function linkMetadata(links: unknown): string[] {
  if (!Array.isArray(links)) return [];
  const found = new Set<string>();
  for (const link of links) {
    if (!isObject(link)) continue;
    for (const [key, value] of Object.entries(link)) {
      // A row id is the Studio's own bookkeeping, kept on the row and never sent: it is not "unsaved information".
      if (LINK_KEYS.includes(key) || key === ROW_ID_KEY) continue;
      if (value !== undefined && value !== null && value !== "") found.add(`highlightLinks.${key}`);
    }
  }
  return [...found].sort();
}

/** Decides which design keys the contract does not know. Injectable so both answers can be tested. */
export type DesignProbe = (design: unknown) => string[];

export function studioToDraft(profile: StudioProfile, probe: DesignProbe = unknownDesignKeys): MappedStudio {
  const data = isObject(profile.data) ? profile.data : {};
  const fields: Record<string, unknown> = {};

  const held: string[] = [];
  for (const [studioKey, field] of DATA_FIELD_MAP) {
    if (!(studioKey in data)) continue;
    const value = data[studioKey];
    if (studioKey === "highlightLinks") fields[field] = filmLinksForDraft(value);
    else if (studioKey === "recruitingStatus" && value === UNSTORABLE_RECRUITING_STATUS) {
      // Not sent: the draft would refuse it, and refusing is not the same as keeping the old value.
      held.push(`recruitingStatus (${UNSTORABLE_RECRUITING_STATUS})`);
    } else fields[field] = storable(value);
  }
  const social = isObject(data.social) ? data.social : {};
  for (const [studioKey, field] of SOCIAL_FIELD_MAP) {
    if (studioKey in social) fields[field] = storable(social[studioKey]);
  }

  const design = isObject(profile.design) ? profile.design : {};
  const designUnknown = probe(design);
  fields.design_settings = withoutPaths(design, designUnknown);

  const knownSocial = new Set<string>(SOCIAL_FIELD_MAP.map(([key]) => key));
  return {
    fields: fields as Partial<DraftFields>,
    unsupported: {
      data: [
        ...Object.keys(data).filter((key) => !MAPPED_DATA_KEYS.has(key) && hasValue(data[key])),
        ...linkMetadata(data.highlightLinks),
        ...held,
      ].sort(),
      design: designUnknown,
      social: Object.keys(social).filter((key) => !knownSocial.has(key) && hasValue(social[key])).sort(),
    },
  };
}

/** Every unsupported item as one readable list. */
export function unsupportedList(unsupported: Unsupported): string[] {
  return [
    ...unsupported.data,
    ...unsupported.social.map((key) => `social.${key}`),
    ...unsupported.design.map((path) => `design.${path}`),
  ];
}

/** The draft fields that differ between two mapped profiles. These are the edits to send. */
export function diffFields(before: Partial<DraftFields>, after: Partial<DraftFields>): Partial<DraftFields> {
  const changes: Record<string, unknown> = {};
  for (const field of EDITABLE_DRAFT_FIELDS) {
    if (!(field in after)) continue;
    if (!sameValue(before[field], after[field])) changes[field] = after[field];
  }
  return changes as Partial<DraftFields>;
}

/**
 * Lays draft fields over a Studio profile. Anything the draft cannot hold stays as it was in
 * `base`, so Studio-only values survive. Design is merged key by key for the same reason.
 */
export function draftToStudio(fields: Partial<DraftFields>, base: StudioProfile): StudioProfile {
  const data: Record<string, unknown> = { ...base.data };
  for (const [studioKey, field] of DATA_FIELD_MAP) {
    if (!(field in fields)) continue;
    // A status the draft cannot hold stays as the Studio has it: the draft's value is only stale.
    if (studioKey === "recruitingStatus" && base.data.recruitingStatus === UNSTORABLE_RECRUITING_STATUS) continue;
    data[studioKey] = studioKey === "highlightLinks" ? linksWithMetadata(fields[field], base.data.highlightLinks) : structuredClone(fields[field]);
  }
  const social: Record<string, unknown> = isObject(base.data.social) ? { ...base.data.social } : {};
  for (const [studioKey, field] of SOCIAL_FIELD_MAP) {
    if (field in fields) social[studioKey] = fields[field];
  }
  data.social = social;

  const design: Record<string, unknown> = { ...base.design };
  const stored = fields.design_settings;
  if (isObject(stored)) {
    for (const [key, value] of Object.entries(stored)) {
      design[key] = key === "layout" && isObject(value) ? { ...(isObject(design.layout) ? design.layout : {}), ...value } : structuredClone(value);
    }
  }
  return { data, design };
}

/**
 * Film links from the draft, with the presentation-only keys (poster, focus) put back from the
 * Studio's own links. A link gets them back only if the Studio has the very same label and
 * address, so a different video never inherits another one's poster.
 */
function linksWithMetadata(stored: unknown, current: unknown): unknown {
  if (!Array.isArray(stored)) return structuredClone(stored);
  const mine = Array.isArray(current) ? current.filter(isObject) : [];
  return stored.map((link, position) => {
    const copy = structuredClone(link);
    if (!isObject(copy)) return copy;
    // The same row is found by its id when the stored link carries one; one without an id (a draft does not keep ids
    // yet) by what it says (title and address). Rows that look alike are paired in order, but ONLY when the two
    // sides have the same number of them: if they differ (a row went missing somewhere) which one is which cannot be
    // known, so nothing is attached. Losing a poster is better than moving one to another video.
    const byId = isFilmId(copy.id);
    const same = (a: Record<string, unknown>) => (byId ? a.id === copy.id : a.label === copy.label && trimLink(a.url) === trimLink(copy.url));
    const mine_ = mine.flatMap((own, index) => (same(own) ? [index] : []));
    const theirs = stored.flatMap((other, index) => (isObject(other) && same(other) ? [index] : []));
    const ordinal = theirs.indexOf(position);
    const at = mine_.length === theirs.length && ordinal >= 0 ? mine_[ordinal] : -1;
    if (at < 0) return copy;
    const extras = Object.fromEntries(Object.entries(mine[at]).filter(([name]) => !LINK_KEYS.includes(name)));
    return { ...copy, ...structuredClone(extras) };
  });
}

/** The Studio's own name for a draft field, for messages an athlete reads. */
export function studioNameOf(field: string): string {
  const [head, ...rest] = field.split(".");
  const social = SOCIAL_FIELD_MAP.find(([, name]) => name === head);
  if (social) return `social.${social[0]}`;
  const data = DATA_FIELD_MAP.find(([, name]) => name === head);
  const name = data ? data[0] : head === "design_settings" ? "design" : head;
  return [name, ...rest].join(".");
}
