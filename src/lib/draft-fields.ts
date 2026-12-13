/**
 * What an authenticated athlete may put in a private profile draft, checked in
 * the application.
 *
 * THE BOUNDARY IS JSON TEXT. `validateDraftFields` and `applyDraftPatch` take the
 * athlete's input as a string and parse it here, so everything they inspect is
 * plain data: no getters, proxies, prototypes, symbols or `toJSON` hooks. Anything
 * that is not a string is refused without being looked at. The stored draft and
 * the domain-model helpers at the bottom are the application's own data and take
 * objects.
 *
 * Whoever builds that string must not let a non-finite number through:
 * `JSON.stringify` writes `NaN` and `Infinity` as `null`, which would clear a
 * field. It also omits `undefined`, which here means "not changed".
 *
 * THIS IS NOT ENFORCEMENT. It runs in code the athlete controls, and a direct
 * API call skips it. The database must apply the same allow-list, bounds and
 * path ownership itself before any of this is relied on. It exists to reject bad
 * input early and name the field at fault.
 *
 * NOT WIRED TO ANYTHING. There is no draft table or save function yet. Field
 * names and bounds follow section 6 of the M1 specification proposed in PR #40,
 * which is not approved.
 */

import {
  isReservedSlug,
  isValidSlugFormat,
  MAX_HERO_ZOOM,
  MIN_HERO_ZOOM,
  type AthleteProfileData,
} from "@/lib/athlete-profile";
import {
  toAthleteProfileData,
  toAthleteProfileUpdateRow,
  type AthleteProfileUpdateRow,
} from "@/lib/db-mappers";
import {
  normalizeDesignSettings,
  parseDesignSettings,
  serializeDesignSettings,
  type DesignSettings,
  type DesignViolation,
} from "@/lib/design-settings";
import { applyDesignSettingsPatch } from "@/lib/design-settings-persistence";
import { isMediaPathForOwnerSlot, type MediaSlot } from "@/lib/media-paths";
import { getYouTubeVideoId } from "@/lib/youtube";

export const DRAFT_LIMITS = {
  /** Length of the input string, checked before parsing. Far above any valid draft. */
  inputCharacters: 512 * 1024,
  /** Characters (code points) in `bio`. */
  bio: 5000,
  /** Characters in every other text field, photo paths included. */
  text: 500,
  /** Bytes of `highlight_links` as PostgreSQL prints `jsonb`. */
  highlightLinksBytes: 16 * 1024,
  /** `design_settings`, measured the same way, must be UNDER this. */
  designSettingsBytes: 4096,
} as const;

/**
 * Founder-approved for the pilot. Deliberately wide, to catch typing mistakes
 * and not to judge an athlete's body. Zero is also accepted: the current forms
 * can produce it, and a profile simply does not show it.
 */
export const BODY_LIMITS = {
  heightIn: { min: 12, max: 108 },
  weightLb: { min: 20, max: 800 },
} as const;

/** Enough to show an athlete what is wrong without echoing a hostile payload back. */
const MAX_VIOLATIONS = 20;

export type DraftFields = Omit<
  AthleteProfileUpdateRow,
  "is_published" | "hero_photo_path" | "profile_photo_path"
> & {
  hero_photo_path: string | null;
  profile_photo_path: string | null;
  design_settings: Record<string, unknown>;
};

export type DraftViolation = {
  /** The field, or a path inside it such as `design_settings.layout.cover`. */
  field: string;
  code:
    | DesignViolation["code"]
    | "invalid-json"
    | "unknown-field"
    | "forbidden-field"
    | "missing-field"
    | "wrong-type"
    | "too-long"
    | "too-large"
    | "out-of-range"
    | "invalid-characters"
    | "invalid-value"
    | "invalid-path"
    | "invalid-slug"
    | "reserved-slug"
    | "insecure-url"
    | "depends-on-rejected"
    | "incomplete";
};

export type DraftResult =
  | { ok: true; value: DraftFields }
  | { ok: false; violations: DraftViolation[] };

/** The signed-in athlete. Take it from the session, never from the input. */
export type DraftContext = { ownerUserId: string };

/**
 * Fields the database or the publisher owns. Any unlisted key is refused anyway;
 * naming these only makes the error say why.
 */
const FORBIDDEN_FIELDS = new Set([
  "id",
  "owner_user_id",
  "ownerUserId",
  "draft_id",
  "draftId",
  "revision",
  "is_published",
  "isPublished",
  "design_settings_version",
  "hero_source_path",
  "hero_source_sha256",
  "created_at",
  "updated_at",
]);

/** A rule returns the value to store, or records why it cannot be stored. */
type Fail = (code: DraftViolation["code"], path?: string) => void;
type Rule = (value: unknown, fail: Fail, context: DraftContext) => unknown;

/** The keys of a parsed JSON object. Null for an array or a plain value. */
function objectEntries(value: unknown): Map<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return new Map(Object.entries(value));
}

/** The one way athlete input gets in. */
function parseInput(
  json: unknown
): Map<string, unknown> | "wrong-type" | "too-large" | "invalid-json" {
  if (typeof json !== "string") return "wrong-type";
  if (json.length > DRAFT_LIMITS.inputCharacters) return "too-large";
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return "invalid-json";
  }
  return objectEntries(parsed) ?? "wrong-type";
}

/** PostgreSQL text cannot hold NUL, and `jsonb` refuses unpaired surrogates. */
function storable(text: string): boolean {
  return !text.includes("\u0000") && !/\p{Surrogate}/u.test(text);
}

function text(limit: number): Rule {
  return (value, fail) => {
    if (typeof value !== "string") return fail("wrong-type");
    // The first test keeps a huge string from being split into code points.
    if (value.length > limit * 2 || [...value].length > limit) return fail("too-long");
    if (!storable(value)) return fail("invalid-characters");
    return value;
  };
}

const shortText = text(DRAFT_LIMITS.text);

function bodyMeasure({ min, max }: { min: number; max: number }): Rule {
  return (value, fail) => {
    if (value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value)) return fail("wrong-type");
    if (value !== 0 && (value < min || value > max)) return fail("out-of-range");
    return value;
  };
}

/** The same rules the profile forms apply, from the same functions. */
const slug: Rule = (value, fail, context) => {
  const candidate = shortText(value, fail, context);
  if (typeof candidate !== "string") return;
  if (!isValidSlugFormat(candidate)) return fail("invalid-slug");
  if (isReservedSlug(candidate)) return fail("reserved-slug");
  return candidate;
};

/**
 * A highlight URL may be empty (an unfilled slot), an `https://` address, or any
 * YouTube form the profile page already embeds, including one typed without a
 * scheme or with `http`: those are shown as an HTTPS embed and never used as a
 * link. Anything else would become a link's `href` as written.
 */
function acceptableLink(trimmed: string): boolean {
  if (trimmed === "") return true;

  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1].toLowerCase();
  const webOrBare = scheme === undefined || scheme === "http" || scheme === "https";
  if (webOrBare && getYouTubeVideoId(trimmed) !== null) return true;

  if (!/^https:\/\/[^\s/?#\\][^\s\\]*$/i.test(trimmed)) return false;
  try {
    new URL(trimmed);
    return true;
  } catch {
    return false;
  }
}

function numberBetween(min: number, max: number): Rule {
  return (value, fail) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fail("wrong-type");
    if (value < min || value > max) return fail("out-of-range");
    return value;
  };
}

function photoPath(slot: MediaSlot): Rule {
  return (value, fail, { ownerUserId }) => {
    if (value === null) return null;
    if (typeof value !== "string") return fail("wrong-type");
    if (value.length > DRAFT_LIMITS.text) return fail("too-long");
    const filename = value.split("/")[2] ?? "";
    const valid =
      ownerUserId !== "" &&
      isMediaPathForOwnerSlot(value, ownerUserId, slot) &&
      /^[A-Za-z0-9._-]+$/.test(filename) &&
      filename !== "." &&
      filename !== "..";
    return valid ? value : fail("invalid-path");
  };
}

/** How many spaces `jsonb::text` adds: one after every `:` and every `,`. */
function separators(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  const items = Object.values(value);
  const colons = Array.isArray(value) ? 0 : items.length;
  return items.reduce<number>(
    (total, item) => total + separators(item),
    colons + Math.max(items.length - 1, 0)
  );
}

/**
 * Byte length of parsed data as `jsonb::text` would print it. Infinite when it is
 * nested too deeply to walk.
 */
function jsonbTextBytes(data: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(data)).length + separators(data);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

const highlightLinks: Rule = (value, fail) => {
  if (!Array.isArray(value)) return fail("wrong-type");
  // Even an empty link is longer than one byte, so this many can never fit.
  if (value.length > DRAFT_LIMITS.highlightLinksBytes) return fail("too-large");

  const links: { label: string; url: string }[] = [];
  let characters = 0;
  for (const [index, item] of value.entries()) {
    const entries = objectEntries(item);
    const label = entries?.get("label");
    const raw = entries?.get("url");
    if (entries?.size !== 2 || typeof label !== "string" || typeof raw !== "string") {
      return fail("wrong-type", `[${index}]`);
    }
    characters += label.length + raw.length;
    if (characters > DRAFT_LIMITS.highlightLinksBytes) return fail("too-large");
    // What is checked is what is stored. The profile page uses the stored string
    // as written, so leading space would turn an https address into a relative one.
    const url = raw.trim();
    if (!storable(label) || !storable(url)) return fail("invalid-characters", `[${index}]`);
    if (!acceptableLink(url)) return fail("insecure-url", `[${index}].url`);
    links.push({ label, url });
  }

  return jsonbTextBytes(links) > DRAFT_LIMITS.highlightLinksBytes ? fail("too-large") : links;
};

function designFits(data: unknown): boolean {
  return jsonbTextBytes(data) < DRAFT_LIMITS.designSettingsBytes;
}

type DesignProblem = { path: string; code: DraftViolation["code"] };

/**
 * The supplied values for controls that exist. Unknown keys are reported here,
 * by their exact name, so a literal `"layout.cover"` can never be taken for the
 * nested control of that path.
 */
function knownControls(
  entries: Map<string, unknown>,
  known: object,
  prefix: string,
  problems: DesignProblem[]
): Record<string, unknown> {
  const controls: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (Object.prototype.hasOwnProperty.call(known, key)) controls[key] = value;
    else problems.push({ path: `${prefix}${key.slice(0, 64)}`, code: "unknown-key" });
  }
  return controls;
}

/** The choices that only mean something together with the look they were made for. */
const LOOK_BOUND = ["look", "palette", "type", "layout.cover"];

/**
 * Applies the acceptable parts of a partial design change. A control that is
 * invalid is left as it was and reported, so it does not take the athlete's
 * other design choices down with it. A change of look is the exception: the look,
 * palette, type and cover chosen with it are applied together or not at all, so
 * no default is saved in place of a refused choice. `applied` is null when
 * nothing was usable.
 */
function applyDesignChange(
  current: DesignSettings,
  patch: unknown
): { applied: DesignSettings | null; problems: DesignProblem[] } {
  const entries = objectEntries(patch);
  if (!entries) return { applied: null, problems: [{ path: "", code: "not-an-object" }] };
  if (!designFits(patch)) return { applied: null, problems: [{ path: "", code: "too-large" }] };

  const problems: DesignProblem[] = [];
  const shape = serializeDesignSettings(current);
  const remaining = knownControls(entries, shape, "", problems);

  let layout: Record<string, unknown> | null = null;
  let layoutRefused = false;
  if (Object.prototype.hasOwnProperty.call(remaining, "layout")) {
    const nested = objectEntries(remaining.layout);
    if (nested) {
      layout = knownControls(nested, shape.layout as object, "layout.", problems);
      remaining.layout = layout;
    } else {
      layoutRefused = true;
      delete remaining.layout;
      problems.push({ path: "layout", code: "not-an-object" });
    }
  }

  /** Removes the control at `path` from the change, if it is there. */
  const drop = (path: string): boolean => {
    const nested = path.startsWith("layout.");
    const target = nested ? layout : remaining;
    const key = nested ? path.slice("layout.".length) : path;
    return (
      target !== null && Object.prototype.hasOwnProperty.call(target, key) && delete target[key]
    );
  };
  // Sending the current look again changes nothing, so ties nothing to it.
  const changingLook = () => remaining.look !== undefined && remaining.look !== current.look;
  const dropLookChange = (): boolean => {
    let removed = false;
    for (const path of LOOK_BOUND) {
      if (drop(path)) {
        removed = true;
        problems.push({ path, code: "depends-on-rejected" });
      }
    }
    return removed;
  };

  // A cover may have been inside the layout that could not be read.
  if (layoutRefused && changingLook()) dropLookChange();

  for (;;) {
    if (layout && Object.keys(layout).length === 0) delete remaining.layout;
    if (Object.keys(remaining).length === 0) return { applied: null, problems };

    const result = applyDesignSettingsPatch(current, remaining);
    if (result.ok) return { applied: result.value, problems };

    const wasChangingLook = changingLook();
    const refused = result.violations.map((violation) => violation.path.split("[")[0]);
    let removed = false;
    for (const violation of result.violations) {
      problems.push({ path: violation.path, code: violation.code });
    }
    for (const path of refused) removed = drop(path) || removed;
    if (wasChangingLook && refused.some((path) => LOOK_BOUND.includes(path))) {
      removed = dropLookChange() || removed;
    }
    // Nothing identifiable to leave out, so none of it can be trusted.
    if (!removed) return { applied: null, problems };
  }
}

/**
 * A complete design value, or `{}`, which the specification stores as "all
 * defaults" and which is returned here written out in full. Any other partial
 * value is refused because storing it would reset the athlete's other choices;
 * partial changes go through `applyDraftPatch`.
 */
const designSettings: Rule = (value, fail) => {
  const supplied = objectEntries(value);
  if (!supplied) return fail("not-an-object");
  if (!designFits(value)) return fail("too-large");

  const layout = objectEntries(supplied.get("layout"));
  if (supplied.has("layout") && !layout) return fail("not-an-object", ".layout");

  const parsed = parseDesignSettings(value);
  if (!parsed.ok) {
    for (const violation of parsed.violations) {
      fail(violation.code, violation.path ? `.${violation.path}` : "");
    }
    return;
  }

  const stored = serializeDesignSettings(parsed.value);
  if (supplied.size === 0) return stored;
  const complete =
    Object.keys(stored).every((key) => supplied.has(key)) &&
    Object.keys(stored.layout as object).every((key) => layout?.has(key));

  return complete ? stored : fail("incomplete");
};

/** The allow-list. `Record` makes a column added to DraftFields a compile error until listed. */
const RULES: Record<keyof DraftFields, Rule> = {
  slug,
  first_name: shortText,
  last_name: shortText,
  sport: shortText,
  position: shortText,
  class_year: shortText,
  school_or_team: shortText,
  city: shortText,
  state: shortText,
  height_in: bodyMeasure(BODY_LIMITS.heightIn),
  weight_lb: bodyMeasure(BODY_LIMITS.weightLb),
  bio: text(DRAFT_LIMITS.bio),
  hero_photo_position_x: numberBetween(0, 1),
  hero_photo_position_y: numberBetween(0, 1),
  hero_photo_zoom: numberBetween(MIN_HERO_ZOOM, MAX_HERO_ZOOM),
  hero_photo_path: photoPath("hero"),
  profile_photo_path: photoPath("profile"),
  highlight_links: highlightLinks,
  recruiting_status: (value, fail) =>
    value === "open" || value === "not_open" || value === "undecided" ? value : fail("invalid-value"),
  recruiting_contact: shortText,
  recruiting_notes: shortText,
  social_instagram: shortText,
  social_twitter: shortText,
  social_tiktok: shortText,
  social_hudl: shortText,
  social_youtube: shortText,
  social_website: shortText,
  nil_open: (value, fail) => (typeof value === "boolean" ? value : fail("wrong-type")),
  nil_contact: shortText,
  nil_interests: shortText,
  design_settings: designSettings,
};

export const DRAFT_FIELD_NAMES = Object.keys(RULES) as readonly (keyof DraftFields)[];

const KNOWN_FIELDS: ReadonlySet<string> = new Set(DRAFT_FIELD_NAMES);

function rejected(violations: DraftViolation[]): { ok: false; violations: DraftViolation[] } {
  return { ok: false, violations: violations.slice(0, MAX_VIOLATIONS) };
}

/** Violations for keys that are not on the allow-list. */
function unlistedKeys(entries: Map<string, unknown>): DraftViolation[] {
  return [...entries.keys()]
    .filter((key) => !KNOWN_FIELDS.has(key))
    .map((key) => ({
      field: key.slice(0, 64),
      code: FORBIDDEN_FIELDS.has(key) ? "forbidden-field" : "unknown-field",
    }));
}

/**
 * Validates a complete draft given as JSON text: exactly the listed fields, every
 * one present. This is the shape a create or save would send. All violations are
 * collected.
 */
export function validateDraftFields(json: string, context: DraftContext): DraftResult {
  const entries = parseInput(json);
  if (typeof entries === "string") return rejected([{ field: "", code: entries }]);

  const violations = unlistedKeys(entries);
  const value: Record<string, unknown> = {};

  for (const name of DRAFT_FIELD_NAMES) {
    if (!entries.has(name)) {
      violations.push({ field: name, code: "missing-field" });
      continue;
    }
    const fail: Fail = (code, path = "") => {
      if (violations.length < MAX_VIOLATIONS) violations.push({ field: `${name}${path}`, code });
    };
    value[name] = RULES[name](entries.get(name), fail, context);
  }

  return violations.length > 0 ? rejected(violations) : { ok: true, value: value as DraftFields };
}

export type DraftPatchResult =
  /** The patch as a whole is unusable: not a JSON object, or naming a field it may not. */
  | { ok: false; violations: DraftViolation[] }
  | {
      ok: true;
      /** Only the fields that passed. This is what a partial save sends. */
      changes: Partial<DraftFields>;
      /** The stored draft with `changes` applied, for display. */
      value: DraftFields;
      /** Edits that were not applied. The editor keeps these pending. */
      rejected: DraftViolation[];
    };

/**
 * Checks a partial change given as JSON text, field by field. An omitted field is
 * left alone; `null` clears a field that allows it. `design_settings` may itself
 * be partial and follows `applyDesignSettingsPatch`.
 *
 * `current` is the stored draft, the application's own data.
 *
 * One half-typed field does not discard the others, and a stored field that no
 * longer passes does not block edits to the rest. So `value` is not proof that
 * the whole draft is valid: validate it in full before publishing.
 */
export function applyDraftPatch(
  current: DraftFields,
  patchJson: string,
  context: DraftContext
): DraftPatchResult {
  const supplied = parseInput(patchJson);
  if (typeof supplied === "string") return rejected([{ field: "", code: supplied }]);

  const unlisted = unlistedKeys(supplied);
  if (unlisted.length > 0) return rejected(unlisted);

  // Read the stored draft once; if it cannot be read, nothing can be applied to it.
  let base: DraftFields;
  try {
    base = { ...current };
  } catch {
    return rejected([{ field: "", code: "wrong-type" }]);
  }

  const changes: Record<string, unknown> = {};
  const refused: DraftViolation[] = [];
  const refuse = (field: string, code: DraftViolation["code"]) => {
    if (refused.length < MAX_VIOLATIONS) refused.push({ field, code });
  };

  for (const name of DRAFT_FIELD_NAMES) {
    if (!supplied.has(name)) continue;
    const input = supplied.get(name);

    if (name === "design_settings") {
      const { applied, problems } = applyDesignChange(
        normalizeDesignSettings(base.design_settings),
        input
      );
      for (const { path, code } of problems) refuse(path ? `${name}.${path}` : name, code);
      if (applied) changes[name] = serializeDesignSettings(applied);
      continue;
    }

    let failed = false;
    const fail: Fail = (code, path = "") => {
      failed = true;
      refuse(`${name}${path}`, code);
    };
    const checked = RULES[name](input, fail, context);
    if (!failed) changes[name] = checked;
  }

  return {
    ok: true,
    changes: changes as Partial<DraftFields>,
    value: { ...base, ...(changes as Partial<DraftFields>) },
    rejected: refused,
  };
}

/**
 * Domain model → draft fields. Trusted application data only. The result is not
 * yet validated: pass its JSON to `validateDraftFields`.
 */
export function toDraftFields(
  profile: AthleteProfileData,
  settings: DesignSettings,
  media: { heroPhotoPath: string | null; profilePhotoPath: string | null }
): DraftFields {
  // The second argument is a placeholder: publication is removed just below.
  const { is_published: _ignored, ...row } = toAthleteProfileUpdateRow(profile, false, media);
  void _ignored;
  return {
    ...row,
    hero_photo_path: media.heroPhotoPath,
    profile_photo_path: media.profilePhotoPath,
    design_settings: serializeDesignSettings(settings),
  };
}

/** Draft fields → domain model, normalized like any other stored row. */
export function fromDraftFields(fields: DraftFields): {
  profile: AthleteProfileData;
  designSettings: DesignSettings;
  heroPhotoPath: string | null;
  profilePhotoPath: string | null;
} {
  return {
    profile: toAthleteProfileData(fields),
    designSettings: normalizeDesignSettings(fields.design_settings),
    heroPhotoPath: fields.hero_photo_path,
    profilePhotoPath: fields.profile_photo_path,
  };
}
