/**
 * What a click on the preview page may name. LOCAL DEVELOPMENT ONLY.
 *
 * The renderer marks sections (`data-section`) and fields (`data-field`) so a click can open the
 * right editor. The bridge reports the raw attribute values; the shell accepts ONLY the names the
 * renderer really emits (a test reads every marker of every example in every look and checks it
 * is listed here), so a message can never name a screen or an input that does not exist.
 */

/** Sections the page marks. `hero` is the cover; `nav` and `footer` open nothing. */
export const PICK_SECTIONS: ReadonlySet<string> = new Set([
  "hero", "nav", "footer", "film", "stats", "results", "story", "custom", "milestones", "gallery", "details", "nil",
]);

/** Fields the page marks, the section whose screen holds them, and the input to focus (null: none to focus). */
export const PICK_FIELDS: Readonly<Record<string, { section: string; key: string | null }>> = {
  name: { section: "cover", key: "data.firstName" },
  tagline: { section: "cover", key: "data.tagline" },
  number: { section: "cover", key: "data.jerseyNumber" },
  heroPhoto: { section: "cover", key: null },
  bio: { section: "story", key: "data.bio" },
  "custom.body": { section: "custom", key: "data.custom.body" },
  nilInterests: { section: "nil", key: "data.nilInterests" },
};

export const hasField = (name: unknown): name is string => typeof name === "string" && Object.prototype.hasOwnProperty.call(PICK_FIELDS, name);
