/**
 * A MOCK draft backend, in memory, for tests and the local Studio demo.
 *
 * It stands in for Supabase and is NOT Supabase. Nothing here is persisted: the drafts live in
 * this object and vanish with it. Anything it "saves" has not been saved anywhere real.
 *
 * It behaves like the M1 database where the editor depends on it:
 *   - a save names a draft and the revision it was made from, and a stale one is refused (PT409);
 *   - the changes are validated by the real field rules, and a refusal names the field (23514);
 *   - only an eligible athlete may save (42501), and `participation_status()` says why not;
 *   - an unsigned or switched account is told apart (signIn returns null or another user).
 *
 * And it can misbehave on request, so the editor's recovery paths can be exercised:
 * offline, a lost answer, a lost request, a delay, a draft changed in another tab, a revoked
 * invitation, a sign-out.
 */

import type { BackendResponse, DraftBackend, DraftSignIn } from "@/lib/draft-client";
import { DRAFT_FIELD_NAMES, validateDraftFields, type DraftFields } from "@/lib/draft-fields";

export type MockFault = "offline" | "lose-answer" | "lose-request" | "revoked" | "not-invited" | "signed-out";

type Row = { draftId: string; revision: number; fields: DraftFields };

export type MockDraftServer = {
  backend: DraftBackend;
  /** Who is signed in. Null for nobody. */
  who: string | null;
  /** Applied to the NEXT save only, then cleared. */
  fault: MockFault | null;
  /** Extra wait before each answer, in real time. For the browser demo. */
  latencyMs: number;
  /** Holds every save until the returned function is called. For tests that need a save in flight. */
  hold(): () => void;
  /** Saves that reached the mock database. */
  saves: number;
  rows: Map<string, Row>;
  status: Map<string, string>;
  signInAs(userId: string | null): void;
  /** Another tab changes the draft: the revision moves on. */
  changeElsewhere(userId: string, changes: Partial<DraftFields>): void;
  /** Called after any change of who is signed in. */
  onAuth(listener: (userId: string | null) => void): () => void;
  onActivity(listener: () => void): () => void;
};

const ok = (data: unknown): BackendResponse => ({ data, error: null, status: 200 });
const refused = (code: string, status: number, details?: string): BackendResponse => ({
  data: null,
  error: { code, details },
  status,
});
const wait = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

export function createMockDraftServer(seed: Record<string, DraftFields>, initialUser: string | null): MockDraftServer {
  const authListeners = new Set<(userId: string | null) => void>();
  const activityListeners = new Set<() => void>();
  const rows = new Map<string, Row>(
    Object.entries(seed).map(([userId, fields], index) => [
      userId,
      { draftId: `mock-draft-${index + 1}`, revision: 1, fields: structuredClone(fields) },
    ])
  );
  const status = new Map<string, string>(Object.keys(seed).map((userId) => [userId, "adult_approved"]));

  let held: Promise<void> | null = null;
  const activity = () => activityListeners.forEach((listener) => listener());

  const server: MockDraftServer = {
    who: initialUser,
    fault: null,
    latencyMs: 0,
    hold() {
      let release = () => {};
      held = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    saves: 0,
    rows,
    status,
    backend: {
      async signIn() {
        await wait(server.latencyMs);
        if (server.fault === "offline") throw new Error("offline");
        const userId = server.who;
        if (userId === null) return null;
        const who: DraftSignIn = {
          userId,
          async rpc(name, args) {
            if (name === "participation_status") return ok(status.get(userId) ?? "not_invited");
            if (name !== "save_profile_draft") return refused("PGRST202", 404);
            return save(userId, args ?? {});
          },
          async draftRow() {
            await wait(server.latencyMs);
            const row = rows.get(userId);
            return ok(row ? { draft_id: row.draftId, revision: row.revision, ...structuredClone(row.fields) } : null);
          },
        };
        return who;
      },
    },
    signInAs(userId) {
      server.who = userId;
      authListeners.forEach((listener) => listener(userId));
      activity();
    },
    changeElsewhere(userId, changes) {
      const row = rows.get(userId);
      if (!row) return;
      row.fields = { ...row.fields, ...structuredClone(changes) };
      row.revision += 1;
      activity();
    },
    onAuth(listener) {
      authListeners.add(listener);
      return () => void authListeners.delete(listener);
    },
    onActivity(listener) {
      activityListeners.add(listener);
      return () => void activityListeners.delete(listener);
    },
  };

  async function save(userId: string, args: Record<string, unknown>): Promise<BackendResponse> {
    await wait(server.latencyMs);
    await held;
    const fault = server.fault;
    server.fault = null;
    if (fault === "lose-request") throw new Error("the request was lost");
    if (fault === "revoked") status.set(userId, "revoked");
    if (fault === "not-invited") status.set(userId, "not_invited");
    if (fault === "signed-out") return refused("PGRST303", 401);

    const state = status.get(userId);
    if (state !== "adult_approved") return refused("42501", 403);

    const row = rows.get(userId);
    if (!row || row.draftId !== args.p_draft_id || row.revision !== args.p_expected_revision) {
      return refused("PT409", 409);
    }
    const changes = args.p_changes;
    if (typeof changes !== "object" || changes === null || Array.isArray(changes)) return refused("23514", 400, ":wrong-type");
    const unknown = Object.keys(changes).find((key) => !(DRAFT_FIELD_NAMES as readonly string[]).includes(key));
    if (unknown) return refused("23514", 400, `${unknown}:unknown-field`);

    const merged = { ...row.fields, ...(changes as Partial<DraftFields>) };
    const checked = validateDraftFields(JSON.stringify(merged), { ownerUserId: userId });
    if (!checked.ok) {
      const v = checked.violations.find((item) => item.field.split(/[.[]/)[0] in (changes as object)) ?? checked.violations[0];
      return refused("23514", 400, `${v.field}:${v.code}`);
    }

    row.fields = structuredClone(checked.value);
    row.revision += 1;
    server.saves += 1;
    activity();
    if (fault === "lose-answer") throw new Error("the answer was lost");
    return ok({ draft_id: row.draftId, revision: row.revision });
  }

  return server;
}
