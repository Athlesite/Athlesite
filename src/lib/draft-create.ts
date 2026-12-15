/**
 * Creating an athlete's first private draft, at most once at a time.
 *
 * NOT CONNECTED. Used by draft-editor.ts only.
 *
 * The database holds one draft for each athlete and answers a second create with
 * "exists", storing nothing. What this adds:
 *   - one request at a time for an athlete across the whole tab, so a remounted editor
 *     joins a request already out instead of sending another (a request not yet left when
 *     its editor stopped is withdrawn instead, and its input kept, see below);
 *   - the request is sent only as the athlete it was typed by, and is withdrawn if it is
 *     no longer wanted at the moment it would leave;
 *   - an unknown outcome stays on record until a draft is actually found, whatever later
 *     attempts answer;
 *   - what was sent, and the answer, stay on record until a reader takes them, so an
 *     editor mounted just too late to wait still gets them.
 */

import {
  allFinite,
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
  /** The latest answer, until a reader takes it. */
  outcome: CreationOutcome | null;
  /** An attempt may have been stored: no draft has been found since. */
  unconfirmed: boolean;
  /** Counts the attempts made, so a reader can tell whether the record it first saw is still the one there. */
  attempts: number;
};

/** The record a reader first saw. */
export type Seen = { entry: Creation | undefined; attempts: number };

export function seen(creations: Creations, owner: string): Seen {
  const entry = creations.get(owner);
  return { entry, attempts: entry?.attempts ?? 0 };
}

/** Still exactly what the reader saw: no newer attempt has been made on it, or put in its place. */
export function unchanged(creations: Creations, owner: string, before: Seen): boolean {
  const entry = creations.get(owner);
  return entry === before.entry && (entry?.attempts ?? 0) === before.attempts;
}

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
  // Written as JSON it would read as "no value", which a stored draft could match.
  if (!allFinite(typed)) return false;
  const checked = validateDraftFields(JSON.stringify(typed), { ownerUserId: owner });
  const expected = checked.ok ? checked.value : typed;
  return Object.keys((said(entered) ?? {}) as object).every((key) => {
    const name = key as keyof DraftFields;
    return sameFields(stored[name], expected[name]);
  });
}

/** An editor has the input and the answer. An unconfirmed attempt stays on record. */
export function taken(creations: Creations, owner: string) {
  const entry = creations.get(owner);
  if (!entry || entry.running) return;
  entry.outcome = null;
  if (!entry.unconfirmed) creations.delete(owner);
}

/**
 * A draft was read: no earlier attempt can store anything any more. `take` says the reader also
 * has the record's input and answer; a record another editor left is kept for that editor.
 */
export function draftFound(creations: Creations, owner: string, take = true) {
  const entry = creations.get(owner);
  if (!entry) return;
  entry.unconfirmed = false;
  if (take) taken(creations, owner);
}

export function startCreation(
  creations: Creations,
  backend: DraftBackend,
  owner: string,
  entered: Partial<DraftFields>,
  wanted: () => boolean,
  /** Fires when the request is no longer wanted, wherever it has got to. */
  withdrawn?: AbortSignal
): Promise<CreationOutcome> {
  const known = creations.get(owner);
  if (known?.running) return known.running;
  const entry: Creation = known ?? { entered, running: null, outcome: null, unconfirmed: false, attempts: 0 };
  entry.attempts += 1;
  entry.entered = entered;
  entry.outcome = null;

  let instead: CreationOutcome | null = null;
  // Stops the request itself. The library waits for an access token before it sends, and a
  // request withdrawn or timed out in that wait must not leave afterwards.
  const stop = new AbortController();
  const onWithdrawn = () => stop.abort();
  if (withdrawn?.aborted) stop.abort();
  else withdrawn?.addEventListener("abort", onWithdrawn, { once: true });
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
          return who.rpc(name, args, name === "create_profile_draft" ? stop.signal : undefined);
        },
      };
    },
  };

  const running = createDraft(asOwner, newDraftFields(entered))
    .catch((): CreateDraftResult => ({ status: "unknown" }))
    .then((result) => {
      const outcome = instead ?? result;
      withdrawn?.removeEventListener("abort", onWithdrawn);
      entry.running = null;
      entry.outcome = outcome;
      // Whatever has not left yet must not leave later, now that this attempt is over.
      if (outcome.status !== "created" && outcome.status !== "exists") stop.abort();
      if (outcome.status === "unknown") entry.unconfirmed = true;
      if (outcome.status === "created" || outcome.status === "exists") entry.unconfirmed = false;
      // Nothing was sent, and whoever wanted it sent has gone.
      // A withdrawn create keeps its input on record for the same account's next editor: it is
      // shown only after that editor's own check has confirmed the account.
      return outcome;
    });
  entry.running = running;
  creations.set(owner, entry);
  return running;
}
