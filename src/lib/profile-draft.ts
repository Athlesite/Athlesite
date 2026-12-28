/**
 * Pure decisions for draft editing: what differs between a draft and the
 * published snapshot, and what a revisioned draft save actually did.
 *
 * NOT WIRED TO ANYTHING. There is no draft table. See
 * docs/proposals/private-draft-publish.md, which is proposed and not approved.
 * Nothing here enforces revisions; only the database can.
 */

import { createEmptyAthleteProfile, type AthleteProfileData } from "@/lib/athlete-profile";
import { designSettingsEqual, type DesignSettings } from "@/lib/design-settings";
import { isDefiniteUpdateFailure } from "@/lib/profile-update-decisions";

/**
 * What a draft holds, and what was published from it.
 *
 * Public photos are separate copies under their own paths. For a published
 * snapshot, `heroPhotoPath` must therefore be the DRAFT path the copy was made
 * from, never the published copy's path, or every profile would look changed.
 */
export type ProfileSnapshot = {
  profile: AthleteProfileData;
  designSettings: DesignSettings;
  heroPhotoPath: string | null;
  /**
   * SHA-256 of the hero's bytes: for a draft, of what preview loaded; for a
   * published snapshot, of what was copied. Null when not known. The same path
   * can hold new bytes, so a path alone cannot show that nothing changed.
   */
  heroPhotoSha256: string | null;
  /** Kept with the draft only. It is not public and is never published. */
  profilePhotoPath: string | null;
};

export type SnapshotField =
  | keyof AthleteProfileData
  | "designSettings"
  | "heroPhotoPath"
  | "profilePhotoPath";

/** Value equality for the plain data a profile holds; object key order is ignored. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;

  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    )
  );
}

/**
 * The fields in which two snapshots differ. Both must already be normalized, as
 * the row mappers leave them.
 *
 * The profile field list comes from the empty profile, so a field added to the
 * model is compared without anyone remembering to add it here.
 */
export function changedSnapshotFields(a: ProfileSnapshot, b: ProfileSnapshot): SnapshotField[] {
  const changed: SnapshotField[] = (
    Object.keys(createEmptyAthleteProfile()) as (keyof AthleteProfileData)[]
  ).filter((field) => !sameValue(a.profile[field], b.profile[field]));

  if (!designSettingsEqual(a.designSettings, b.designSettings)) changed.push("designSettings");
  if (a.heroPhotoPath !== b.heroPhotoPath) changed.push("heroPhotoPath");
  if (a.profilePhotoPath !== b.profilePhotoPath) changed.push("profilePhotoPath");

  return changed;
}

/**
 * Whether there is anything to publish. An unpublished profile (`published` is
 * null) always has, whatever the draft holds. The profile photo is ignored,
 * since publishing does not carry it.
 *
 * With a hero, "nothing to publish" needs both hashes known and equal. When in
 * doubt this answers true: a needless publish is harmless, a hidden change is not.
 */
export function hasUnpublishedChanges(
  draft: ProfileSnapshot,
  published: ProfileSnapshot | null
): boolean {
  if (published === null) return true;
  if (changedSnapshotFields(draft, published).some((field) => field !== "profilePhotoPath")) {
    return true;
  }
  return (
    draft.heroPhotoPath !== null &&
    (draft.heroPhotoSha256 === null || draft.heroPhotoSha256 !== published.heroPhotoSha256)
  );
}

/** The error code the proposed revision trigger raises. */
export const DRAFT_REVISION_CONFLICT_CODE = "PT409";

/** What came back from the one write request. */
export type DraftWriteResponse =
  | { kind: "row"; revision: number }
  | { kind: "no-row" }
  | { kind: "error"; code: string | undefined }
  | { kind: "no-response" };

export type DraftSaveResult =
  /** Committed. The next save starts from `revision`. */
  | { status: "saved"; revision: number }
  /** Someone else saved first. Stop autosaving; do not retry over them. */
  | { status: "conflict" }
  /**
   * The database definitely refused the write. Resending the same draft will
   * fail again, so show the athlete an error.
   */
  | { status: "rejected"; code: string }
  /**
   * Zero rows, no error. Not proof of a conflict: a failed RLS `using` clause or
   * a replaced draft looks the same. Reread to find out.
   */
  | { status: "not-applied" }
  /** The outcome cannot be told from the response. Reread, then reconcile. */
  | { status: "unknown" };

export function classifyDraftSave(
  expectedRevision: number,
  response: DraftWriteResponse
): DraftSaveResult {
  switch (response.kind) {
    case "row":
      return response.revision === expectedRevision + 1
        ? { status: "saved", revision: response.revision }
        : { status: "unknown" };
    case "no-row":
      return { status: "not-applied" };
    case "error":
      if (response.code === DRAFT_REVISION_CONFLICT_CODE) return { status: "conflict" };
      return response.code !== undefined && isDefiniteUpdateFailure(response.code)
        ? { status: "rejected", code: response.code }
        : { status: "unknown" };
    case "no-response":
      return { status: "unknown" };
  }
}

export type DraftReconciliation =
  | { status: "saved"; revision: number }
  /**
   * The draft has not moved. The request may still be in flight, but resending
   * with the same expected revision is safe: at most one can commit.
   */
  | { status: "retry" }
  | { status: "conflict" };

/**
 * Resolves an `unknown` or `not-applied` save from a fresh read of the same
 * draft. A missing or replaced draft must not be passed here.
 */
export function reconcileDraftSave(
  sent: { expectedRevision: number; snapshot: ProfileSnapshot },
  current: { revision: number; snapshot: ProfileSnapshot }
): DraftReconciliation {
  if (current.revision === sent.expectedRevision) return { status: "retry" };

  // Matching content means this request, or one identical to it, is what is
  // stored. Either way nothing of the athlete's is lost by carrying on.
  return changedSnapshotFields(sent.snapshot, current.snapshot).length === 0
    ? { status: "saved", revision: current.revision }
    : { status: "conflict" };
}
