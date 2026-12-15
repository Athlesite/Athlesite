/** A stand-in database and sign-in for the draft editor's tests. */
import type { DraftAuth } from "@/lib/draft-editor";
import type { BackendResponse, DraftBackend } from "@/lib/draft-client";
import type { DraftFields } from "@/lib/draft-fields";
import { createDefaultDesignSettings, serializeDesignSettings } from "@/lib/design-settings";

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
};

export function draftWorld(): DraftWorld {
  const rows = new Map<string, Row>(
    [ATHLETE_A, ATHLETE_B].map((id, index) => [
      id,
      { draft_id: `draft-${index}`, revision: 1, ...FIELDS, bio: index === 0 ? "bio of A" : "bio of B" },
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
        if (world.offline) throw new Error("offline");
        const userId = world.who;
        if (userId === null) return null;
        return {
          userId,
          async rpc(name, args) {
            if (name === "participation_status") return (world.asked.push(userId), ok(world.participation));
            await world.holdWrites;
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
