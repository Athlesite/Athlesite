/**
 * Creating an athlete's first private draft, at most once at a time.
 *
 * NOT CONNECTED. Used by draft-editor.ts only.
 *
 * The database holds one draft for each athlete and answers a second create with
 * "exists", storing nothing. What this adds:
 *   - one request at a time for an athlete across the whole tab, so a remounted editor
 *     joins the request already out instead of sending another;
 *   - the request is sent only as the athlete it was typed by, and is withdrawn if it is
 *     no longer wanted at the moment it would leave;
 *   - an unknown outcome stays on record until a draft is actually found, whatever later
 *     attempts answer.
 */

import {
  createDraft,
  said,
  sameFields,
  type CreateDraftResult,
  type DraftBackend,
} from "@/lib/draft-client";
import { toDraftFields, validateDraftFields, type DraftFields } from "@/lib/draft-fields";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import { createDefaultDesignSettings } from "@/lib/design-settings";

export type CreationOutcome =
  | CreateDraftResult
  | { status: "account-changed" }
  /** Withdrawn before it left. */
  | { status: "cancelled" };

export type Creation = {
  /** What the latest attempt sent, as typed. */
  entered: Partial<DraftFields>;
  /** The attempt that is out now. */
  running: Promise<CreationOutcome> | null;
  /** An attempt may have been stored: no draft has been found since. */
  unconfirmed: boolean;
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

/** Whether everything typed is in the stored draft, as the database would store it. */
export function holds(stored: DraftFields, entered: Partial<DraftFields>, owner: string): boolean {
  const typed = newDraftFields(entered);
  const checked = validateDraftFields(JSON.stringify(typed), { ownerUserId: owner });
  const expected = checked.ok ? checked.value : typed;
  return Object.keys((said(entered) ?? {}) as object).every((key) => {
    const name = key as keyof DraftFields;
    return sameFields(stored[name], expected[name]);
  });
}

/** A draft was read: no earlier attempt can store anything any more. */
export function draftFound(creations: Creations, owner: string) {
  const entry = creations.get(owner);
  if (!entry) return;
  entry.unconfirmed = false;
  if (!entry.running) creations.delete(owner);
}

export function startCreation(
  creations: Creations,
  backend: DraftBackend,
  owner: string,
  entered: Partial<DraftFields>,
  wanted: () => boolean
): Promise<CreationOutcome> {
  const known = creations.get(owner);
  if (known?.running) return known.running;
  const entry: Creation = known ?? { entered, running: null, unconfirmed: false };
  entry.entered = entered;

  let instead: CreationOutcome | null = null;
  const asOwner: DraftBackend = {
    async signIn() {
      const who = await backend.signIn();
      if (!who) return null;
      if (who.userId !== owner) {
        instead = { status: "account-changed" };
        return null;
      }
      return {
        ...who,
        rpc(name, args) {
          // Asked here, with nothing awaited between the answer and the request.
          if (name === "create_profile_draft" && !wanted()) {
            instead = { status: "cancelled" };
            return Promise.resolve({ data: null, error: { code: "withdrawn" } });
          }
          return who.rpc(name, args);
        },
      };
    },
  };

  const running = createDraft(asOwner, newDraftFields(entered))
    .catch((): CreateDraftResult => ({ status: "unknown" }))
    .then((result) => {
      const outcome = instead ?? result;
      entry.running = null;
      if (outcome.status === "unknown") entry.unconfirmed = true;
      if (outcome.status === "created" || outcome.status === "exists") entry.unconfirmed = false;
      if (!entry.unconfirmed && creations.get(owner) === entry) creations.delete(owner);
      return outcome;
    });
  entry.running = running;
  creations.set(owner, entry);
  return running;
}
