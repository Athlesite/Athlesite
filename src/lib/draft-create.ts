/**
 * Creating an athlete's first private draft, at most once at a time.
 *
 * NOT CONNECTED. Used by draft-editor.ts only.
 *
 * The database holds one draft for each athlete and answers a second create with
 * "exists", storing nothing. What this adds:
 *   - one request at a time for an athlete across the whole tab, so a remounted editor
 *     joins the request already out instead of sending another;
 *   - the request is sent only as the athlete it was typed by, and is withdrawn if the
 *     editor no longer wants it by the time it would leave;
 *   - an unknown outcome is remembered and never resent here.
 */

import {
  createDraft,
  said,
  type CreateDraftResult,
  type DraftBackend,
} from "@/lib/draft-client";
import { toDraftFields, validateDraftFields, type DraftFields } from "@/lib/draft-fields";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import { createDefaultDesignSettings } from "@/lib/design-settings";

export type CreationOutcome = CreateDraftResult | { status: "account-changed" };

export type Creation = {
  /** As typed. */
  entered: Partial<DraftFields>;
  /** As the database would store it, to recognize it when read back. */
  fields: DraftFields;
  /** Undefined while the request is out. */
  outcome?: CreationOutcome;
  done: Promise<CreationOutcome>;
};

/** By athlete. Holds a request that is out, or one whose outcome is unknown. */
export type Creations = Map<string, Creation>;

/** In memory, for this tab. */
export const tabCreations: Creations = new Map();

/** A whole new draft: blank, with what the athlete typed over it. Photos come later. */
export function newDraftFields(entered: Partial<DraftFields>): DraftFields {
  const blank = toDraftFields(createEmptyAthleteProfile(), createDefaultDesignSettings(), {
    heroPhotoPath: null,
    profilePhotoPath: null,
  });
  return { ...blank, ...(said(entered) as Partial<DraftFields>), hero_photo_path: null, profile_photo_path: null };
}

export function startCreation(
  creations: Creations,
  backend: DraftBackend,
  owner: string,
  entered: Partial<DraftFields>,
  wanted: () => boolean
): Creation {
  const out = creations.get(owner);
  if (out && !out.outcome) return out;

  let foreign = false;
  const asOwner: DraftBackend = {
    async signIn() {
      const who = await backend.signIn();
      if (who && who.userId !== owner) {
        foreign = true;
        return null;
      }
      // Asked last: the request follows without another wait.
      if (who && !wanted()) throw new Error("withdrawn");
      return who;
    },
  };

  const typed = newDraftFields(entered);
  const checked = validateDraftFields(JSON.stringify(typed), { ownerUserId: owner });
  const creation: Creation = {
    entered,
    fields: checked.ok ? checked.value : typed,
    done: createDraft(asOwner, typed)
      .catch((): CreateDraftResult => ({ status: "unknown" }))
      .then((result) => {
        const outcome: CreationOutcome = foreign ? { status: "account-changed" } : result;
        creation.outcome = outcome;
        if (outcome.status !== "unknown" && creations.get(owner) === creation) creations.delete(owner);
        return outcome;
      }),
  };
  creations.set(owner, creation);
  return creation;
}
