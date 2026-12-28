/** A stand-in database and sign-in for the draft editor's tests. */
import type { DraftAuth } from "@/lib/draft-editor";
import { uncheckedSignIn, type BackendResponse, type DraftBackend } from "@/lib/draft-client";
import type { Creations } from "@/lib/draft-create";
import type { DraftFields } from "@/lib/draft-fields";
import { createDefaultDesignSettings, serializeDesignSettings } from "@/lib/design-settings";
import { documentedStatus } from "@/test-support/data-api-statuses";

export const ATHLETE_A = "3f2b8c1e-5d47-4a90-9e6b-0c1d2e3f4a5b";
export const ATHLETE_B = "9d1c7b6a-1111-4222-8333-444455556666";

const FIELDS: DraftFields = {
  slug: "test-athlete", first_name: "Test", last_name: "Athlete", sport: "", position: "", class_year: "",
  school_or_team: "", city: "", state: "", height_in: null, weight_lb: null, bio: "",
  hero_photo_position_x: 0.5, hero_photo_position_y: 0, hero_photo_zoom: 1, hero_photo_path: null,
  profile_photo_path: null, highlight_links: [], recruiting_status: "undecided", recruiting_contact: "",
  recruiting_notes: "", social_instagram: "", social_twitter: "", social_tiktok: "", social_hudl: "",
  social_youtube: "", social_website: "", nil_open: false, nil_contact: "", nil_interests: "",
  design_settings: serializeDesignSettings(createDefaultDesignSettings()),
};

const ok = (data: unknown): BackendResponse => ({ data, error: null, status: 200 });

type Row = DraftFields & { draft_id: string; revision: number };

export type DraftWorld = {
  rows: Map<string, Row>;
  who: string | null;
  offline: boolean;
  participation: string;
  /** While set, reads or writes wait for it. */
  holdReads: Promise<void> | null;
  holdWrites: Promise<void> | null;
  writes: { userId: string; changes: Record<string, unknown> }[];
  reads: number;
  /** Who each participation lookup was made as. */
  asked: string[];
  listeners: Set<(userId: string | null) => void>;
  signInAs(userId: string | null): void;
  auth: DraftAuth;
  backend: DraftBackend;
  /** Creates that reached the database. */
  creates: { userId: string; fields: Record<string, unknown> }[];
  /**
   * What happens to the next create: its answer is lost after it ran ("lose-answer"),
   * it is lost before it ran and `arrive` runs it later ("delay"), or the database
   * answers with this error code.
   */
  createFault: string | null;
  arrive: (() => void) | null;
  creations: Creations;
};

export function draftWorld(): DraftWorld {
  const rows = new Map<string, Row>(
    [ATHLETE_A, ATHLETE_B].map((id, index) => [
      id,
      { draft_id: `00000000-0000-4000-8000-00000000000${index}`, revision: 1, ...FIELDS, bio: index === 0 ? "bio of A" : "bio of B" },
    ])
  );
  const world: DraftWorld = {
    rows,
    who: ATHLETE_A,
    offline: false,
    participation: "adult_approved",
    holdReads: null,
    holdWrites: null,
    writes: [],
    reads: 0,
    asked: [],
    listeners: new Set(),
    creates: [],
    createFault: null,
    arrive: null,
    creations: new Map(),

    signInAs(userId) {
      world.who = userId;
      for (const listener of world.listeners) listener(userId);
    },
    auth: {
      subscribe(listener) {
        world.listeners.add(listener);
        queueMicrotask(() => {
          if (world.listeners.has(listener)) listener(world.who);
        });
        return () => void world.listeners.delete(listener);
      },
    },
    backend: {
      async signIn() {
        // Offline: the Auth server cannot be asked, but the browser's stored session can be read.
        if (world.offline) throw uncheckedSignIn(world.who);
        const userId = world.who;
        if (userId === null) return null;
        return {
          userId,
          async rpc(name, args) {
            if (name === "participation_status") return (world.asked.push(userId), ok(world.participation));
            await world.holdWrites;
            if (name === "create_profile_draft") {
              const fields = args?.p_fields as Record<string, unknown>;
              const run = () => {
                world.creates.push({ userId, fields });
                const there = rows.get(userId);
                if (there) return ok({ draft_id: there.draft_id, revision: there.revision, created: false });
                const draftId = `00000000-0000-4000-9000-${String(world.creates.length).padStart(12, "0")}`;
                rows.set(userId, { ...(fields as DraftFields), draft_id: draftId, revision: 1 });
                return ok({ draft_id: draftId, revision: 1, created: true });
              };
              const fault = world.createFault;
              world.createFault = null;
              if (fault === "delay") {
                world.arrive = () => void run();
                throw new Error("no answer");
              }
              if (fault === "lose-answer") {
                run();
                throw new Error("the answer was lost");
              }
              // At the status the Data API really gives the code (Data API contract closure: it used to be 400 for every code).
              return fault ? { data: null, error: { code: fault }, status: documentedStatus(fault) } : run();
            }
            const changes = args?.p_changes as Record<string, unknown>;
            world.writes.push({ userId, changes });
            const row = rows.get(userId);
            if (!row || row.draft_id !== args?.p_draft_id || row.revision !== args?.p_expected_revision) {
              return { data: null, error: { code: "PT409" }, status: 409 };
            }
            Object.assign(row, changes, { revision: row.revision + 1 });
            return ok({ draft_id: row.draft_id, revision: row.revision });
          },
          async draftRow() {
            await world.holdReads;
            world.reads += 1;
            const row = rows.get(userId);
            return ok(row ? { ...row } : null);
          },
        };
      },
    },
  };
  return world;
}

export function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}
