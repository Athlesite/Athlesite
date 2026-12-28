/**
 * Athlete website design settings — the presentation contract.
 *
 * Presentation only. Nothing here is profile *content*: no athlete text, no
 * media paths, no URLs. The domain model in `athlete-profile.ts` owns what an
 * athlete *is*; this file owns how their page *looks*. Keeping the two apart is
 * what lets design be stored as one bounded, versioned JSON value without
 * widening the 18-column public projection by a single field.
 *
 * Every allow-list below was read out of the approved design reference at
 * `origin/claude/studio-design-reference` (first `d667cb0`; Sideline, `shade`,
 * `motion` and the complete-order rule from `design-v1.12`), from the looks
 * themselves — `design-reference/studio-v1/src/looks/*.js` (`types`, `covers`,
 * `palettes`), `src/profile.js` (the `design` object and its defaults),
 * `src/render.js` (the fallback rules and the accent format), and
 * `src/studio/panel.js` (the section-layout option sets). No value here was
 * invented, and no field was added that the five looks do not read.
 *
 * Two entry points, deliberately different in strictness:
 *
 *  - `parseDesignSettings` is the **input** gate. It rejects unknown keys,
 *    unknown look/palette/type/cover ids, malformed accents, and anything of
 *    the wrong type. Use it on anything an athlete sends before it is stored.
 *  - `normalizeDesignSettings` is the **load** path. It never throws and never
 *    rejects: it coerces whatever is already stored into a complete, valid
 *    value, so a profile saved before this contract existed — or before a
 *    field was added to it — keeps working. Returns defaults for `null`,
 *    `undefined`, and anything that is not an object.
 *
 * That split is the point. A write must be provably clean; a read must never
 * be able to break an athlete's existing page.
 */

/** Bumped only when a stored shape changes incompatibly. Persisted alongside the value. */
export const DESIGN_SETTINGS_VERSION = 1;

export type LookId = "cinematic" | "editorial" | "highlight" | "portrait" | "prospect";

/**
 * Photo treatment. `""` means "whatever this look does by default" — the
 * reference models every per-look default as an empty string rather than
 * duplicating the look's choice into the athlete's record, so switching looks
 * does not strand a stale explicit value.
 */
export type PhotoTreatment = "" | "color" | "mono" | "duotone";

export type StatsLayout = "" | "spotlight" | "ledger";
export type GalleryLayout = "" | "strip" | "feature" | "folio";
export type FilmLayout = "" | "list" | "reel";
/** How much the page moves: `full`, soft fades only (`calm`), or nothing at all (`off`). */
export type Motion = "full" | "calm" | "off";

/**
 * Page sections, in the reference's own default order (`DEFAULT_ORDER` in
 * `src/profile.js`).
 *
 * This is the set an athlete may *order and hide*, which is not the same as
 * the set that may be *published*. Several of these (stats, gallery,
 * milestones, results, custom, nil) have no approved public field today, so
 * they render empty and the public projection ignores them — see
 * `docs/ai/DECISIONS.md` § The minor public projection and the reference's
 * `02-VISIBILITY-MATRIX.md`. Listing them here grants no visibility; content
 * gating is a separate, independent control.
 */
export const SECTION_KEYS = [
  "film",
  "stats",
  "results",
  "story",
  "custom",
  "milestones",
  "gallery",
  "nil",
  "details",
] as const;

export type SectionKey = (typeof SECTION_KEYS)[number];

/** Per-look option sets. The FIRST entry of each list is that look's default. */
export const LOOK_OPTIONS = {
  cinematic: {
    palettes: ["night", "cherry", "forest", "gold"],
    types: ["blockbuster", "velocity", "premiere"],
    covers: ["left", "center", "split"],
  },
  editorial: {
    palettes: ["pitch", "porcelain", "clay", "evening"],
    types: ["feature", "warm", "classic"],
    covers: ["split", "cover", "stacked"],
  },
  highlight: {
    palettes: ["blaze", "volt", "electric", "crimson", "daylight"],
    types: ["scoreboard", "stadium", "arena"],
    covers: ["sideline", "number", "block", "center"],
  },
  portrait: {
    palettes: ["gallery", "bone", "charcoal"],
    types: ["gallery", "fashion", "heritage"],
    covers: ["side", "photo", "center"],
  },
  prospect: {
    palettes: ["chalk", "field", "maroon", "navy"],
    types: ["standard", "technical", "grotesk"],
    covers: ["card", "banner", "compact"],
  },
} as const satisfies Record<LookId, { palettes: readonly string[]; types: readonly string[]; covers: readonly string[] }>;

export const LOOK_IDS = Object.keys(LOOK_OPTIONS) as readonly LookId[];

/** The reference's default look (`createEmptyProfile().design.look`). */
export const DEFAULT_LOOK: LookId = "cinematic";

const PHOTO_TREATMENTS: readonly PhotoTreatment[] = ["", "color", "mono", "duotone"];
const STATS_LAYOUTS: readonly StatsLayout[] = ["", "spotlight", "ledger"];
const GALLERY_LAYOUTS: readonly GalleryLayout[] = ["", "strip", "feature", "folio"];
const FILM_LAYOUTS: readonly FilmLayout[] = ["", "list", "reel"];
const MOTIONS: readonly Motion[] = ["full", "calm", "off"];

/**
 * A custom accent is a six-digit hex colour and nothing else.
 *
 * Anchored at both ends with a fixed length, so none of the following can pass:
 * a CSS function (`url(...)`, `expression(...)`, `var(--x)`), a second
 * declaration smuggled behind a semicolon (`#ff0000; background: url(x)`),
 * markup (`<script>`), a named colour, `rgb()`, a 3-digit shorthand, or an
 * 8-digit value with alpha. The reference applies exactly this test before
 * emitting the value as a CSS custom property (`src/render.js`), and this is
 * the only field in the whole contract whose value reaches CSS at all.
 */
const ACCENT_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/** Layout variations. `cover` is per-look; the others are shared across looks. */
export type DesignLayout = {
  /** A cover id from this look's `covers`, or `""` for the look's default. */
  cover: string;
  stats: StatsLayout;
  gallery: GalleryLayout;
  film: FilmLayout;
  /** Flips the cover composition. */
  mirror: boolean;
  /** Darkens the cover photo behind the words. On unless the athlete turned it off. */
  shade: boolean;
};

export type DesignSettings = {
  look: LookId;
  /** A palette id from this look's `palettes`, or `""` for the look's first. */
  palette: string;
  /** `""`, or a custom accent as `#RRGGBB` (normalized to uppercase). */
  accent: string;
  /** A type-pairing id from this look's `types`, or `""` for the look's first. */
  type: string;
  photo: PhotoTreatment;
  layout: DesignLayout;
  /**
   * `null` = use the look's own order. Otherwise every one of SECTION_KEYS, once. An order never
   * hides anything: only `hidden` does. A shorter list is refused, because the renderer would show
   * the missing sections anyway and the database would have to guess.
   */
  order: SectionKey[] | null;
  /** Sections the athlete turned off. Duplicate-free subset of SECTION_KEYS. */
  hidden: SectionKey[];
  /** The look's opening animation. */
  intro: boolean;
  motion: Motion;
};

/**
 * The deterministic default, matching `createEmptyProfile().design` in the
 * reference. A fresh object every call — never a shared mutable constant.
 */
export function createDefaultDesignSettings(): DesignSettings {
  return {
    look: DEFAULT_LOOK,
    palette: "",
    accent: "",
    type: "",
    photo: "",
    layout: { cover: "", stats: "", gallery: "", film: "", mirror: false, shade: true },
    order: null,
    hidden: [],
    intro: true,
    motion: "full",
  };
}

export function isLookId(value: unknown): value is LookId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LOOK_OPTIONS, value);
}

export function isSectionKey(value: unknown): value is SectionKey {
  return typeof value === "string" && (SECTION_KEYS as readonly string[]).includes(value);
}

/**
 * Resolves what a look actually renders for a possibly-empty choice: the
 * athlete's value when they made one, otherwise that look's first option.
 * Mirrors `src/render.js`'s own fallback (`look.palettes.find(...) ||
 * look.palettes[0]`), so an id that is no longer offered falls back rather
 * than rendering nothing.
 */
export function resolvedPalette(settings: DesignSettings): string {
  const options = LOOK_OPTIONS[settings.look].palettes as readonly string[];
  return options.includes(settings.palette) ? settings.palette : options[0];
}

export function resolvedType(settings: DesignSettings): string {
  const options = LOOK_OPTIONS[settings.look].types as readonly string[];
  return options.includes(settings.type) ? settings.type : options[0];
}

export function resolvedCover(settings: DesignSettings): string {
  const options = LOOK_OPTIONS[settings.look].covers as readonly string[];
  return options.includes(settings.layout.cover) ? settings.layout.cover : options[0];
}

/* ------------------------------------------------------------------ *
 * Strict parse — the input gate
 * ------------------------------------------------------------------ */

/**
 * A rejection reason. Machine-readable `code` plus the `path` it occurred at,
 * so a caller can point at the offending control and a test can assert which
 * rule fired rather than merely that something failed.
 */
export type DesignViolation = {
  path: string;
  code:
    | "not-an-object"
    | "unknown-key"
    | "unknown-look"
    | "not-a-string"
    | "not-a-boolean"
    | "not-an-array"
    | "unknown-palette"
    | "unknown-type"
    | "unknown-cover"
    | "unknown-photo-treatment"
    | "unknown-stats-layout"
    | "unknown-gallery-layout"
    | "unknown-film-layout"
    | "unknown-motion"
    | "malformed-accent"
    | "unknown-section"
    | "duplicate-section"
    | "incomplete-order";
};

export type DesignParseResult =
  | { ok: true; value: DesignSettings }
  | { ok: false; violations: DesignViolation[] };

const TOP_LEVEL_KEYS: readonly string[] = [
  "look",
  "palette",
  "accent",
  "type",
  "photo",
  "layout",
  "order",
  "hidden",
  "intro",
  "motion",
];

const LAYOUT_KEYS: readonly string[] = ["cover", "stats", "gallery", "film", "mirror", "shade"];

/** Own enumerable keys only — a prototype-borne key is not an input. */
function ownKeys(value: object): string[] {
  return Object.keys(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates athlete-supplied design settings. Collects **every** violation
 * rather than stopping at the first, so one round trip can show an athlete
 * everything that is wrong.
 *
 * Absent keys are not errors: a partial object is completed from the defaults,
 * which is what lets the Studio send only what changed. Present-but-wrong is
 * always an error — this function never silently repairs a bad value, because
 * silently repairing an input is how an unsupported value becomes a stored one.
 *
 * `palette`, `type` and `layout.cover` are validated against the *resolved*
 * look — the one in this same payload, or the default when the payload omits
 * it — so a palette that belongs to a different look is rejected rather than
 * stored and silently ignored at render time.
 */
export function parseDesignSettings(input: unknown): DesignParseResult {
  if (!isPlainObject(input)) {
    return { ok: false, violations: [{ path: "", code: "not-an-object" }] };
  }

  const violations: DesignViolation[] = [];
  const value = createDefaultDesignSettings();

  for (const key of ownKeys(input)) {
    if (!TOP_LEVEL_KEYS.includes(key)) violations.push({ path: key, code: "unknown-key" });
  }

  // The look is resolved first: three other fields are validated against it.
  if (input.look !== undefined) {
    if (typeof input.look !== "string") violations.push({ path: "look", code: "not-a-string" });
    else if (!isLookId(input.look)) violations.push({ path: "look", code: "unknown-look" });
    else value.look = input.look;
  }
  const options = LOOK_OPTIONS[value.look];

  if (input.palette !== undefined) {
    if (typeof input.palette !== "string") violations.push({ path: "palette", code: "not-a-string" });
    else if (input.palette !== "" && !(options.palettes as readonly string[]).includes(input.palette)) {
      violations.push({ path: "palette", code: "unknown-palette" });
    } else value.palette = input.palette;
  }

  if (input.type !== undefined) {
    if (typeof input.type !== "string") violations.push({ path: "type", code: "not-a-string" });
    else if (input.type !== "" && !(options.types as readonly string[]).includes(input.type)) {
      violations.push({ path: "type", code: "unknown-type" });
    } else value.type = input.type;
  }

  if (input.accent !== undefined) {
    if (typeof input.accent !== "string") violations.push({ path: "accent", code: "not-a-string" });
    else if (input.accent !== "" && !ACCENT_PATTERN.test(input.accent)) {
      violations.push({ path: "accent", code: "malformed-accent" });
    } else value.accent = input.accent.toUpperCase();
  }

  if (input.photo !== undefined) {
    if (typeof input.photo !== "string") violations.push({ path: "photo", code: "not-a-string" });
    else if (!PHOTO_TREATMENTS.includes(input.photo as PhotoTreatment)) {
      violations.push({ path: "photo", code: "unknown-photo-treatment" });
    } else value.photo = input.photo as PhotoTreatment;
  }

  if (input.intro !== undefined) {
    if (typeof input.intro !== "boolean") violations.push({ path: "intro", code: "not-a-boolean" });
    else value.intro = input.intro;
  }

  if (input.motion !== undefined) {
    if (typeof input.motion !== "string") violations.push({ path: "motion", code: "not-a-string" });
    else if (!MOTIONS.includes(input.motion as Motion)) {
      violations.push({ path: "motion", code: "unknown-motion" });
    } else value.motion = input.motion as Motion;
  }

  if (input.layout !== undefined) {
    if (!isPlainObject(input.layout)) {
      violations.push({ path: "layout", code: "not-an-object" });
    } else {
      const layout = input.layout;
      for (const key of ownKeys(layout)) {
        if (!LAYOUT_KEYS.includes(key)) violations.push({ path: `layout.${key}`, code: "unknown-key" });
      }

      if (layout.cover !== undefined) {
        if (typeof layout.cover !== "string") violations.push({ path: "layout.cover", code: "not-a-string" });
        else if (layout.cover !== "" && !(options.covers as readonly string[]).includes(layout.cover)) {
          violations.push({ path: "layout.cover", code: "unknown-cover" });
        } else value.layout.cover = layout.cover;
      }

      if (layout.stats !== undefined) {
        if (typeof layout.stats !== "string") violations.push({ path: "layout.stats", code: "not-a-string" });
        else if (!STATS_LAYOUTS.includes(layout.stats as StatsLayout)) {
          violations.push({ path: "layout.stats", code: "unknown-stats-layout" });
        } else value.layout.stats = layout.stats as StatsLayout;
      }

      if (layout.gallery !== undefined) {
        if (typeof layout.gallery !== "string") violations.push({ path: "layout.gallery", code: "not-a-string" });
        else if (!GALLERY_LAYOUTS.includes(layout.gallery as GalleryLayout)) {
          violations.push({ path: "layout.gallery", code: "unknown-gallery-layout" });
        } else value.layout.gallery = layout.gallery as GalleryLayout;
      }

      if (layout.film !== undefined) {
        if (typeof layout.film !== "string") violations.push({ path: "layout.film", code: "not-a-string" });
        else if (!FILM_LAYOUTS.includes(layout.film as FilmLayout)) {
          violations.push({ path: "layout.film", code: "unknown-film-layout" });
        } else value.layout.film = layout.film as FilmLayout;
      }

      if (layout.mirror !== undefined) {
        if (typeof layout.mirror !== "boolean") violations.push({ path: "layout.mirror", code: "not-a-boolean" });
        else value.layout.mirror = layout.mirror;
      }

      if (layout.shade !== undefined) {
        if (typeof layout.shade !== "boolean") violations.push({ path: "layout.shade", code: "not-a-boolean" });
        else value.layout.shade = layout.shade;
      }
    }
  }

  // `order` is nullable by contract: null means "use the look's own order". Anything else names every section.
  if (input.order !== undefined && input.order !== null) {
    const parsed = parseSectionList(input.order, "order", violations);
    if (parsed && parsed.length < SECTION_KEYS.length) violations.push({ path: "order", code: "incomplete-order" });
    else if (parsed) value.order = parsed;
  }

  if (input.hidden !== undefined) {
    const parsed = parseSectionList(input.hidden, "hidden", violations);
    if (parsed) value.hidden = parsed;
  }

  if (violations.length > 0) return { ok: false, violations };
  return { ok: true, value };
}

/**
 * A duplicate-free list of known section keys. Duplicates are rejected rather
 * than deduplicated: in an ordering, a repeated key means the caller's intent
 * is genuinely ambiguous, and guessing at it is worse than refusing.
 */
function parseSectionList(
  input: unknown,
  path: string,
  violations: DesignViolation[]
): SectionKey[] | null {
  if (!Array.isArray(input)) {
    violations.push({ path, code: "not-an-array" });
    return null;
  }

  const seen = new Set<SectionKey>();
  const out: SectionKey[] = [];
  let failed = false;

  input.forEach((entry, index) => {
    if (!isSectionKey(entry)) {
      violations.push({ path: `${path}[${index}]`, code: "unknown-section" });
      failed = true;
      return;
    }
    if (seen.has(entry)) {
      violations.push({ path: `${path}[${index}]`, code: "duplicate-section" });
      failed = true;
      return;
    }
    seen.add(entry);
    out.push(entry);
  });

  return failed ? null : out;
}

/* ------------------------------------------------------------------ *
 * Lenient normalize — the load path
 * ------------------------------------------------------------------ */

function pickString(value: unknown, allowed: readonly string[], fallback: string): string {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

function normalizeSectionList(value: unknown): SectionKey[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<SectionKey>();
  for (const entry of value) {
    if (isSectionKey(entry)) seen.add(entry);
  }
  return [...seen];
}

/**
 * A stored order with every section in it. One that is missing some (saved before a section existed)
 * gets them where the approved renderer puts them (`normalizeProfile` in `src/profile.js`), so what
 * loads is what the page already showed: NIL before the details, results after the stats, the rest at
 * the end.
 */
function completeOrder(stored: readonly SectionKey[]): SectionKey[] {
  let order = [...stored];
  for (const key of SECTION_KEYS) {
    if (order.includes(key)) continue;
    const details = order.indexOf("details");
    const stats = order.indexOf("stats");
    if (key === "nil" && details >= 0) order.splice(details, 0, key);
    else if (key === "results" && stats >= 0) order.splice(stats + 1, 0, key);
    else order = [...order, key];
  }
  return order;
}

/**
 * Coerces anything already stored into complete, valid settings. Never throws.
 *
 * Reconciled field by field against the defaults rather than by object spread
 * — the same rule `normalizeAthleteProfileData` follows, and for the same
 * reason: a record written before a field existed must keep every other valid
 * choice it made instead of being reset wholesale.
 *
 * An unknown key in stored data is dropped silently here. That is not a
 * loosening of the input gate: data reaching this function was already
 * accepted by `parseDesignSettings` (or predates the contract), and refusing
 * to load it would take an athlete's page down over a field nothing reads.
 */
export function normalizeDesignSettings(value: unknown): DesignSettings {
  const defaults = createDefaultDesignSettings();
  if (!isPlainObject(value)) return defaults;

  const look = isLookId(value.look) ? value.look : defaults.look;
  const options = LOOK_OPTIONS[look];

  const rawLayout = isPlainObject(value.layout) ? value.layout : {};
  const accent =
    typeof value.accent === "string" && ACCENT_PATTERN.test(value.accent)
      ? value.accent.toUpperCase()
      : defaults.accent;

  const order = Array.isArray(value.order) ? completeOrder(normalizeSectionList(value.order)) : null;

  return {
    look,
    palette: pickString(value.palette, options.palettes, defaults.palette),
    accent,
    type: pickString(value.type, options.types, defaults.type),
    photo: pickString(value.photo, PHOTO_TREATMENTS, defaults.photo) as PhotoTreatment,
    layout: {
      cover: pickString(rawLayout.cover, options.covers, defaults.layout.cover),
      stats: pickString(rawLayout.stats, STATS_LAYOUTS, defaults.layout.stats) as StatsLayout,
      gallery: pickString(rawLayout.gallery, GALLERY_LAYOUTS, defaults.layout.gallery) as GalleryLayout,
      film: pickString(rawLayout.film, FILM_LAYOUTS, defaults.layout.film) as FilmLayout,
      mirror: rawLayout.mirror === true,
      shade: rawLayout.shade !== false,
    },
    order,
    hidden: normalizeSectionList(value.hidden),
    intro: value.intro !== false,
    motion: pickString(value.motion, MOTIONS, defaults.motion) as Motion,
  };
}

/* ------------------------------------------------------------------ *
 * Serialization
 * ------------------------------------------------------------------ */

/**
 * The canonical storage shape: a plain, key-ordered object with no prototype
 * surprises and no extra fields, suitable for one JSON column.
 *
 * Key order is fixed so two equal values serialize to identical JSON — which
 * is what lets a future revision guard compare a draft against a published
 * revision by value, and what keeps a diff readable.
 */
export function serializeDesignSettings(settings: DesignSettings): Record<string, unknown> {
  return {
    look: settings.look,
    palette: settings.palette,
    accent: settings.accent,
    type: settings.type,
    photo: settings.photo,
    layout: {
      cover: settings.layout.cover,
      stats: settings.layout.stats,
      gallery: settings.layout.gallery,
      film: settings.layout.film,
      mirror: settings.layout.mirror,
      shade: settings.layout.shade,
    },
    order: settings.order === null ? null : [...settings.order],
    hidden: [...settings.hidden],
    intro: settings.intro,
    motion: settings.motion,
  };
}

/** Stable JSON for equality and change detection. */
export function designSettingsFingerprint(settings: DesignSettings): string {
  return JSON.stringify(serializeDesignSettings(settings));
}

/** True when two settings would render identically. */
export function designSettingsEqual(a: DesignSettings, b: DesignSettings): boolean {
  return designSettingsFingerprint(a) === designSettingsFingerprint(b);
}
