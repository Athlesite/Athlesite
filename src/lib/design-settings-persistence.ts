/**
 * Application-side half of persisting design settings: how a partial change from
 * an athlete combines with what is already stored.
 *
 * NOT WIRED TO THE DATABASE. `public.athlete_profiles` has no `design_settings`
 * column, so no query selects it and no save writes it. Adding it to either
 * before the column exists would fail every profile load or save.
 *
 * Nothing here is an enforcement layer. Saves run in the athlete's browser, and
 * RLS restricts which row an owner may write, not what a column may contain. So
 * every read must still go through `normalizeDesignSettings`, however the value
 * was written.
 */

import {
  normalizeDesignSettings,
  parseDesignSettings,
  serializeDesignSettings,
  type DesignParseResult,
  type DesignSettings,
  type DesignViolation,
} from "@/lib/design-settings";

/**
 * The stored column as this code expects to meet it. Optional because it does
 * not exist yet, and `unknown` because a stored value is never trusted.
 */
export type DesignSettingsColumn = {
  design_settings?: unknown;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * An explicit `undefined` on a known field means "not supplied", never "reset to
 * the default". An unknown key is kept whatever its value, so the parser still
 * rejects a misspelling.
 */
function supplied(value: Record<string, unknown>, known: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key, entry]) => entry !== undefined || !Object.prototype.hasOwnProperty.call(known, key)
    )
  );
}

/**
 * Validates an athlete's partial change against their current settings.
 *
 * Omitted fields, including omitted `layout` fields, keep their current value.
 * `order` and `hidden` are replaced whole when supplied; `order: null` returns
 * to the look's own order.
 *
 * The merged result goes through `parseDesignSettings`, so a change is validated
 * against the look it will actually apply to rather than the default look.
 *
 * Changing look: a stored palette, type or cover that the new look does not
 * offer becomes `""` (the new look's default). One the athlete supplies in the
 * same change is never adjusted — if the new look lacks it, it is rejected.
 */
export function applyDesignSettingsPatch(current: DesignSettings, patch: unknown): DesignParseResult {
  // Let the parser produce its own "not-an-object" rejection.
  if (!isPlainObject(patch)) return parseDesignSettings(patch);

  // Read the look from `changes`, never from `patch`: own keys only, so an
  // inherited value cannot switch looks.
  const changes = supplied(patch, serializeDesignSettings(current));

  // With an unknown look, normalizing falls back to the default look, so only the
  // look itself is reported, not the stored choices the athlete did not touch.
  const base =
    changes.look === undefined
      ? current
      : normalizeDesignSettings({ ...serializeDesignSettings(current), look: changes.look });

  const merged: Record<string, unknown> = { ...serializeDesignSettings(base), ...changes };

  if (isPlainObject(changes.layout)) {
    merged.layout = { ...base.layout, ...supplied(changes.layout, base.layout) };
  }

  return parseDesignSettings(merged);
}

export type DesignSettingsUpdate =
  | { ok: true; columns: { design_settings?: Record<string, unknown> } }
  | { ok: false; violations: DesignViolation[] };

/**
 * The columns a save should write for a design change.
 *
 * `patch === undefined` means the save carries no design change, so the column
 * is left out entirely — the same "absent means preserve" convention as
 * `MediaPathUpdate`. A rejected patch yields no columns at all.
 */
export function toDesignSettingsUpdate(stored: unknown, patch: unknown): DesignSettingsUpdate {
  if (patch === undefined) return { ok: true, columns: {} };

  const result = applyDesignSettingsPatch(normalizeDesignSettings(stored), patch);
  if (!result.ok) return result;

  return { ok: true, columns: { design_settings: serializeDesignSettings(result.value) } };
}
