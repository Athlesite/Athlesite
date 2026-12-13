import {
  clampHeroZoom,
  normalizeAthleteProfileData,
  type AthleteProfileData,
  type PublicAthleteProfileFields,
} from "@/lib/athlete-profile";
import { normalizeDesignSettings, type DesignSettings } from "@/lib/design-settings";
import type { DesignSettingsColumn } from "@/lib/design-settings-persistence";

/**
 * The `public.athlete_profiles` row shape, exactly as the database defines it.
 *
 * This is the one place vendor/storage shapes are allowed to appear. The domain
 * model in athlete-profile.ts stays plain TypeScript and knows nothing about
 * Supabase or snake_case — see docs/ai/DECISIONS.md § Vendors & Infrastructure.
 *
 * Column names here must stay in step with supabase/migrations/. If they drift,
 * this file is where the mismatch should surface.
 */
export type AthleteProfileRow = {
  id: string;
  owner_user_id: string;
  slug: string;

  first_name: string;
  last_name: string;
  sport: string;
  position: string;
  class_year: string;
  school_or_team: string;
  city: string;
  state: string;
  height_in: number | null;
  weight_lb: number | null;
  bio: string;

  hero_photo_position_x: number | string;
  hero_photo_position_y: number | string;
  hero_photo_zoom: number | string;

  hero_photo_path: string | null;
  profile_photo_path: string | null;

  highlight_links: unknown;

  recruiting_status: string;
  recruiting_contact: string;
  recruiting_notes: string;

  social_instagram: string;
  social_twitter: string;
  social_tiktok: string;
  social_hudl: string;
  social_youtube: string;
  social_website: string;

  nil_open: boolean;
  nil_contact: string;
  nil_interests: string;

  is_published: boolean;
  created_at: string;
  updated_at: string;
};

/**
 * The subset of the row an anonymous caller is allowed to read.
 *
 * Mirrors the column grant in
 * supabase/migrations/20260911000001_restrict_anon_profile_columns.sql. RLS
 * restricts rows; that grant restricts columns. Selecting anything outside this
 * set as `anon` fails the whole query with 42501, so the two lists must agree —
 * `npm run check:columns` asserts that they do.
 */
export type PublicAthleteProfileRow = Pick<
  AthleteProfileRow,
  | "owner_user_id"
  | "slug"
  | "first_name"
  | "last_name"
  | "sport"
  | "position"
  | "class_year"
  | "city"
  | "state"
  | "height_in"
  | "weight_lb"
  | "bio"
  | "hero_photo_position_x"
  | "hero_photo_position_y"
  | "hero_photo_zoom"
  | "hero_photo_path"
  | "highlight_links"
  | "is_published"
>;

/**
 * What a public profile page needs, and nothing more.
 *
 * Deliberately carries no `id`, timestamps, or `profile_photo_path`: an
 * anonymous caller cannot read those columns, so a type promising them would be
 * lying, and the lie would surface as `undefined` at runtime rather than as a
 * compile error.
 *
 * An Edit Profile flow needs the athlete's *whole* row and runs as the
 * authenticated owner. That belongs in its own query and its own type — do not
 * widen this one to serve it.
 *
 * Media fields are object *paths*, never URLs. Signed URLs are generated at
 * render time (docs/ai/GUARDRAILS.md § Storage).
 *
 * `profile` is deliberately `PublicAthleteProfileFields`, not the full
 * `AthleteProfileData` (Checkpoint 5D.3). The distinction is load-bearing:
 * `toAthleteProfileData` normalizes a *partial* row, so on the public read
 * path the un-fetched private columns come back as `recruitingStatus:
 * "undecided"`, `nilOpen: false`, and empty contacts/socials — values a
 * renderer cannot tell apart from a real athlete's choice. Rendering one
 * would not be a missing field, it would be a fabricated claim about a
 * minor. Narrowing the type here makes reading one a compile error rather
 * than a judgement call at every call site.
 */
export type PublicAthleteProfileRecord = {
  /**
   * Discriminant, not application data. Structurally, OwnerAthleteProfileRecord
   * contains every field this type does plus more, so without a field that
   * differs between them TypeScript's structural typing would let the owner
   * shape satisfy this one anywhere it's expected — exactly the silent-widening
   * risk this guards against. See the compile-time check right after
   * toOwnerAthleteProfileRecord below.
   */
  scope: "public";
  ownerUserId: string;
  isPublished: boolean;
  heroPhotoPath: string | null;
  profile: PublicAthleteProfileFields;
};

/**
 * PostgREST can return `numeric` columns as either a JSON number or a string
 * depending on value and version, so coerce rather than trusting the type.
 * Invalid values fall through to normalizeAthleteProfileData's clamping.
 */
function numeric(value: number | string | null | undefined): number | undefined {
  if (value == null) return undefined;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Database row → domain model.
 *
 * The assembled object is passed through normalizeAthleteProfileData rather
 * than returned directly. That reuses the existing field-by-field clamping and
 * defaulting (hero zoom range, focal point 0-1, recruiting status enum, nested
 * social and highlightLinks) instead of duplicating it here, so a row written
 * by an older client — or hand-edited in the SQL editor — cannot produce an
 * invalid domain object.
 *
 * Takes a `Partial` row because the anonymous read path selects only the
 * columns `anon` may see. The fields it omits — school, recruiting, NIL and
 * social — arrive as `undefined` and normalize to their empty defaults, which
 * is correct: no public page renders them. Anything that genuinely needs those
 * values must read the full row as the authenticated owner.
 */
export function toAthleteProfileData(row: Partial<AthleteProfileRow>): AthleteProfileData {
  return normalizeAthleteProfileData({
    slug: row.slug,
    firstName: row.first_name,
    lastName: row.last_name,
    sport: row.sport,
    position: row.position,
    classYear: row.class_year,
    schoolOrTeam: row.school_or_team,
    city: row.city,
    state: row.state,
    heightIn: row.height_in,
    weightLb: row.weight_lb,
    bio: row.bio,

    heroPhotoPositionX: numeric(row.hero_photo_position_x),
    heroPhotoPositionY: numeric(row.hero_photo_position_y),
    heroPhotoZoom: numeric(row.hero_photo_zoom),

    highlightLinks: row.highlight_links,

    recruitingStatus: row.recruiting_status,
    recruitingContact: row.recruiting_contact,
    recruitingNotes: row.recruiting_notes,

    social: {
      instagram: row.social_instagram,
      twitter: row.social_twitter,
      tiktok: row.social_tiktok,
      hudl: row.social_hudl,
      youtube: row.social_youtube,
      website: row.social_website,
    },

    nilOpen: row.nil_open,
    nilContact: row.nil_contact,
    nilInterests: row.nil_interests,
  });
}

/** Public-readable row → the record a profile page renders. */
export function toPublicAthleteProfileRecord(
  row: PublicAthleteProfileRow
): PublicAthleteProfileRecord {
  return {
    scope: "public",
    ownerUserId: row.owner_user_id,
    isPublished: row.is_published,
    heroPhotoPath: row.hero_photo_path,
    profile: toAthleteProfileData(row),
  };
}

/**
 * The full record an authenticated owner may read of their own row.
 *
 * Deliberately a separate, unrelated type from PublicAthleteProfileRecord —
 * not a superset via extension — so a component that expects one can never
 * accept the other by accident. This is what an athlete's own /edit-profile
 * reads; a public /[slug] view must never receive this shape.
 *
 * Media fields are object *paths*, never URLs. Signed URLs are generated at
 * render time (docs/ai/GUARDRAILS.md § Storage).
 */
export type OwnerAthleteProfileRecord = {
  /** Discriminant — see the matching field on PublicAthleteProfileRecord. */
  scope: "owner";
  id: string;
  ownerUserId: string;
  slug: string;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
  heroPhotoPath: string | null;
  profilePhotoPath: string | null;
  profile: AthleteProfileData;
  /**
   * Private, editable presentation settings. On the owner record only, and
   * deliberately not part of AthleteProfileData, which the public record's
   * fields are derived from.
   *
   * Always the defaults today: there is no column to load them from. See
   * design-settings-persistence.ts.
   */
  designSettings: DesignSettings;
};

/**
 * Full row → the record the athlete's own edit surface reads.
 *
 * Callers must only ever pass a row already scoped to the current
 * authenticated user (see getOwnProfile in profile-repository.ts) — this
 * function performs no ownership check itself. RLS is the actual backstop.
 */
export function toOwnerAthleteProfileRecord(
  row: AthleteProfileRow & DesignSettingsColumn
): OwnerAthleteProfileRecord {
  return {
    scope: "owner",
    id: row.id,
    ownerUserId: row.owner_user_id,
    slug: row.slug,
    isPublished: row.is_published,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    heroPhotoPath: row.hero_photo_path,
    profilePhotoPath: row.profile_photo_path,
    profile: toAthleteProfileData(row),
    designSettings: normalizeDesignSettings(row.design_settings),
  };
}

/**
 * The columns the Edit Profile flow may write.
 *
 * Deliberately its own type, not `AthleteProfileWriteRow` reused or
 * parameterized: this shape must be structurally incapable of touching
 * ownership, identity, or timestamps, so an update built from it cannot leak
 * into any of those regardless of what `profile` contains.
 *
 * Structurally excluded, on purpose:
 * - `id`, `owner_user_id`, `created_at`, `updated_at` — the database's /
 *   the session's to manage. `owner_user_id` in particular is never a
 *   settable column here; the caller's own row is reached by filtering the
 *   `.update()` on it, never by writing it.
 *
 * `hero_photo_path` / `profile_photo_path` are conditional — present only
 * when this save's media intent for that slot is "replace" or "remove" (see
 * `MediaPathUpdate`). Omitted entirely means "preserve", exactly like the
 * create path's own convention.
 *
 * `hero_photo_position_x/y` and `hero_photo_zoom` (Checkpoint 5C) are
 * unconditional, like every other profile field — framing is ordinary
 * profile data an athlete may adjust any time a hero exists, not something
 * gated behind whether this particular save also replaces the photo.
 *
 * `is_published` is always present and always exactly what the caller
 * intends — never a hardcoded value the way `toAthleteProfileRow` forces
 * `true` for onboarding. That, together with the above, is why this stays a
 * separate type/function rather than a parameterized version of the create
 * path.
 */
export type AthleteProfileUpdateRow = {
  slug: string;
  first_name: string;
  last_name: string;
  sport: string;
  position: string;
  class_year: string;
  school_or_team: string;
  city: string;
  state: string;
  height_in: number | null;
  weight_lb: number | null;
  bio: string;
  hero_photo_position_x: number;
  hero_photo_position_y: number;
  hero_photo_zoom: number;
  highlight_links: { label: string; url: string }[];
  recruiting_status: string;
  recruiting_contact: string;
  recruiting_notes: string;
  social_instagram: string;
  social_twitter: string;
  social_tiktok: string;
  social_hudl: string;
  social_youtube: string;
  social_website: string;
  nil_open: boolean;
  nil_contact: string;
  nil_interests: string;
  is_published: boolean;
  hero_photo_path?: string | null;
  profile_photo_path?: string | null;
};

/**
 * Domain model → the row Edit Profile writes.
 *
 * `isPublished` is a separate argument, not read off `profile`, for the same
 * reason `ownerUserId` is separate on `toAthleteProfileRow`: it is not
 * profile content an athlete edits field-by-field, it is a toggle the save
 * action itself decides, and keeping it out of `AthleteProfileData` means
 * there is no field on the domain type that could silently drift from what
 * the Publish switch actually shows.
 *
 * `media` reuses the exact same `MediaPathUpdate` type and "absent means
 * preserve, string means set, null means clear" convention the create path
 * already established — see MediaPathUpdate's own docblock, which named this
 * exact edit flow as the reason `null` exists at all.
 *
 * Never reuse or parameterize `toAthleteProfileRow` for this — see this
 * function's own type, `AthleteProfileUpdateRow`, for exactly why.
 */
export function toAthleteProfileUpdateRow(
  profile: AthleteProfileData,
  isPublished: boolean,
  media: MediaPathUpdate = {}
): AthleteProfileUpdateRow {
  const row: AthleteProfileUpdateRow = {
    slug: profile.slug,
    first_name: profile.firstName,
    last_name: profile.lastName,
    sport: profile.sport,
    position: profile.position,
    class_year: profile.classYear,
    school_or_team: profile.schoolOrTeam,
    city: profile.city,
    state: profile.state,
    height_in: profile.heightIn,
    weight_lb: profile.weightLb,
    bio: profile.bio,

    hero_photo_position_x: profile.heroPhotoPositionX,
    hero_photo_position_y: profile.heroPhotoPositionY,
    // Clamped in the domain layer to the same 1–1.8 range as the column's
    // check constraint, mirroring toAthleteProfileRow's own defensive clamp.
    hero_photo_zoom: clampHeroZoom(profile.heroPhotoZoom),

    highlight_links: profile.highlightLinks,

    recruiting_status: profile.recruitingStatus,
    recruiting_contact: profile.recruitingContact,
    recruiting_notes: profile.recruitingNotes,

    social_instagram: profile.social.instagram,
    social_twitter: profile.social.twitter,
    social_tiktok: profile.social.tiktok,
    social_hudl: profile.social.hudl,
    social_youtube: profile.social.youtube,
    social_website: profile.social.website,

    nil_open: profile.nilOpen,
    nil_contact: profile.nilContact,
    nil_interests: profile.nilInterests,

    is_published: isPublished,
  };

  // Only touch a media column when this save actually has an instruction for
  // it — see MediaPathUpdate.
  if (media.heroPhotoPath !== undefined) {
    row.hero_photo_path = media.heroPhotoPath;
  }
  if (media.profilePhotoPath !== undefined) {
    row.profile_photo_path = media.profilePhotoPath;
  }

  return row;
}

/**
 * Compile-time proof that the two record shapes cannot be confused for one
 * another. If the `scope` discriminant above were ever removed,
 * OwnerAthleteProfileRecord would once again be structurally assignable to
 * PublicAthleteProfileRecord (it contains every field the public shape does,
 * plus more), and `@ts-expect-error` below would itself start failing —
 * "Unused '@ts-expect-error' directive" — turning that regression into a
 * build failure instead of a silent gap. This line produces no runtime code.
 */
// @ts-expect-error — OwnerAthleteProfileRecord must not satisfy PublicAthleteProfileRecord.
const _ownerIsNotPublic: PublicAthleteProfileRecord = null as unknown as OwnerAthleteProfileRecord;
void _ownerIsNotPublic;

/**
 * Compile-time proof that a public record cannot surface a private field
 * (Checkpoint 5D.3).
 *
 * Each line below reads a field that exists on the athlete's full row but is
 * outside the anonymous 18-column grant. Every one must be a type error: if
 * `PublicAthleteProfileRecord["profile"]` were ever widened back to
 * `AthleteProfileData`, these reads would start succeeding, the
 * `@ts-expect-error` directives would report themselves as unused, and the
 * build would fail — turning a silent re-widening into a loud one.
 *
 * What makes this worth guarding rather than trusting to review: these reads
 * would not fail at runtime or look obviously wrong. They would quietly
 * return `"undecided"` / `false` / `""` — normalized defaults for columns
 * that were never fetched — and a renderer would present them as the
 * athlete's own answers. These lines produce no runtime code.
 */
type _PublicProfile = PublicAthleteProfileRecord["profile"];

type _PrivateFieldsAreUnreadable = {
  // @ts-expect-error — recruiting status is private; a public surface must not read it.
  recruitingStatus: _PublicProfile["recruitingStatus"];
  // @ts-expect-error — NIL openness is private.
  nilOpen: _PublicProfile["nilOpen"];
  // @ts-expect-error — recruiting contact is private.
  recruitingContact: _PublicProfile["recruitingContact"];
  // @ts-expect-error — NIL contact is private.
  nilContact: _PublicProfile["nilContact"];
  // @ts-expect-error — recruiting notes are private.
  recruitingNotes: _PublicProfile["recruitingNotes"];
  // @ts-expect-error — NIL interests are private.
  nilInterests: _PublicProfile["nilInterests"];
  // @ts-expect-error — social links are private.
  social: _PublicProfile["social"];
  // @ts-expect-error — school/team is deliberately outside the public grant.
  schoolOrTeam: _PublicProfile["schoolOrTeam"];
};

// Type-only: erased entirely at build time, so this asserts without running.
const _privateFieldsAreUnreadable: _PrivateFieldsAreUnreadable | undefined = undefined;
void _privateFieldsAreUnreadable;

/**
 * The columns the application writes. Deliberately narrower than
 * AthleteProfileRow:
 *
 * - `id`, `created_at`, `updated_at` are the database's to manage.
 * - `hero_photo_path` / `profile_photo_path` are present only when the media
 *   actually changed. PostgREST writes only the columns in the payload, so
 *   omitting them preserves whatever the athlete already had. Sending null
 *   unconditionally would wipe their photos on the next save.
 */
export type AthleteProfileWriteRow = {
  owner_user_id: string;
  slug: string;
  first_name: string;
  last_name: string;
  sport: string;
  position: string;
  class_year: string;
  school_or_team: string;
  city: string;
  state: string;
  height_in: number | null;
  weight_lb: number | null;
  bio: string;
  hero_photo_position_x: number;
  hero_photo_position_y: number;
  hero_photo_zoom: number;
  highlight_links: { label: string; url: string }[];
  recruiting_status: string;
  recruiting_contact: string;
  recruiting_notes: string;
  social_instagram: string;
  social_twitter: string;
  social_tiktok: string;
  social_hudl: string;
  social_youtube: string;
  social_website: string;
  nil_open: boolean;
  nil_contact: string;
  nil_interests: string;
  is_published: boolean;
  hero_photo_path?: string | null;
  profile_photo_path?: string | null;
};

/**
 * Three-state media instruction, one entry per slot:
 *
 * - **absent / undefined** — preserve whatever is stored. The column is left out
 *   of the payload entirely.
 * - **a path string** — the athlete uploaded a replacement; point at it.
 * - **null** — deliberately clear the photo.
 *
 * Onboarding never produces `null` today. It cannot distinguish "removed this
 * photo" from "never picked one", because the wizard does not load an existing
 * profile's media — so treating an empty slot as a clear would delete a
 * returning athlete's photo. `null` is reserved for a future edit flow that
 * knows what was there to begin with.
 */
export type MediaPathUpdate = {
  heroPhotoPath?: string | null;
  profilePhotoPath?: string | null;
};

/**
 * Domain model → the row we write.
 *
 * `ownerUserId` is a separate argument rather than a field on
 * AthleteProfileData because ownership is not profile content — it comes from
 * the authenticated session and must never be caller-supplied. The database
 * rejects a mismatch regardless (RLS `with check (auth.uid() = owner_user_id)`),
 * but keeping it out of the domain type means there is no field for a caller to
 * set hopefully in the first place.
 *
 * `is_published` is **false** here, and is deliberately NOT a parameter.
 *
 * Publication is an explicit act for every athlete: a create never publishes. This
 * replaced an earlier model where this builder hardcoded `true`, so a first save
 * silently made a profile public — which made consent-before-publication impossible
 * and meant `is_published` changed as a side effect of saving.
 *
 * Why hardcoded rather than a parameter: a parameter is something a caller can pass
 * `true` to, which is exactly how auto-publish would come back. There is no legitimate
 * create-time publish, so the function offers no way to express one. Publication
 * happens only through the update path, where `toAthleteProfileUpdateRow` takes
 * `is_published` explicitly and `EditProfileForm` seeds it from the stored value — so
 * an ordinary save preserves whatever the athlete chose, in either direction.
 *
 * This is an application-layer guarantee only. An owner's own session can still write
 * `is_published` directly under RLS; database-boundary enforcement of publication
 * eligibility is a later checkpoint.
 */
export function toAthleteProfileRow(
  profile: AthleteProfileData,
  ownerUserId: string,
  media: MediaPathUpdate = {}
): AthleteProfileWriteRow {
  const row: AthleteProfileWriteRow = {
    owner_user_id: ownerUserId,
    slug: profile.slug,
    first_name: profile.firstName,
    last_name: profile.lastName,
    sport: profile.sport,
    position: profile.position,
    class_year: profile.classYear,
    school_or_team: profile.schoolOrTeam,
    city: profile.city,
    state: profile.state,
    height_in: profile.heightIn,
    weight_lb: profile.weightLb,
    bio: profile.bio,

    hero_photo_position_x: profile.heroPhotoPositionX,
    hero_photo_position_y: profile.heroPhotoPositionY,
    // Clamped in the domain layer to the same 1–1.8 range as the column's
    // check constraint. If those ever drift apart, saves start failing here.
    hero_photo_zoom: clampHeroZoom(profile.heroPhotoZoom),

    highlight_links: profile.highlightLinks,

    recruiting_status: profile.recruitingStatus,
    recruiting_contact: profile.recruitingContact,
    recruiting_notes: profile.recruitingNotes,

    social_instagram: profile.social.instagram,
    social_twitter: profile.social.twitter,
    social_tiktok: profile.social.tiktok,
    social_hudl: profile.social.hudl,
    social_youtube: profile.social.youtube,
    social_website: profile.social.website,

    nil_open: profile.nilOpen,
    nil_contact: profile.nilContact,
    nil_interests: profile.nilInterests,

    // A create never publishes. See this function's docblock.
    is_published: false,
  };

  // Only touch a media column when the caller actually has an instruction for
  // it. `undefined` means "leave whatever is stored alone", which is different
  // from `null` meaning "clear it".
  if (media.heroPhotoPath !== undefined) {
    row.hero_photo_path = media.heroPhotoPath;
  }
  if (media.profilePhotoPath !== undefined) {
    row.profile_photo_path = media.profilePhotoPath;
  }

  return row;
}
