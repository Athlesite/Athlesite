/**
 * A stand-in database and sign-in for the connected Studio lab. LOCAL DEVELOPMENT ONLY.
 *
 * It is the B2 test world (`draftWorld`: rows with revisions, a sign-in source, the Data API's refusals) plus the
 * things a person at the lab needs to push on by hand: who is signed in, the session expiring, the network going,
 * the next save failing in one of the ways a real one can, and "another tab" changing the draft.
 *
 * Nothing here reaches a network, a browser store or Supabase. It is only ever given to the draft adapter as its
 * backend, so every save, read and refusal goes through the real client, boundary and identity code.
 */

import type { BackendResponse, DraftBackend } from "@/lib/draft-client";
import type { DraftAuth } from "@/lib/draft-editor";
import type { DraftFields } from "@/lib/draft-fields";
import { studioToDraft, type StudioProfile } from "@/lib/studio-draft-mapping";
import { ATHLETE_A, ATHLETE_B, draftWorld, type DraftWorld } from "@/test-support/draft-editor-world";

export type LabAccount = "A" | "B";

export const LAB_ACCOUNTS: Record<LabAccount, { id: string; name: string }> = {
  A: { id: ATHLETE_A, name: "Avery (test account A)" },
  B: { id: ATHLETE_B, name: "Blake (test account B)" },
};

/** How the next save goes wrong, once. */
export type SaveFault =
  | "none"
  /** The request goes, no answer comes, and nothing was stored: a read-back finds nothing. */
  | "no-answer"
  /** The save is stored, and the answer never comes back. Whether it happened is unknown until it is read back. */
  | "lose-answer"
  /** The database refuses the fields (400, 23514). Nothing is stored. */
  | "refuse"
  /** The account may not save (403, 42501). Nothing is stored. */
  | "not-eligible";

export type LabMockState = {
  who: LabAccount | null;
  offline: boolean;
  nextSave: SaveFault;
  /** Saves that reached the database, by account. */
  saved: Record<LabAccount, number>;
  revision: Record<LabAccount, number>;
};

export type LabMock = {
  backend: DraftBackend;
  auth: DraftAuth;
  creations: DraftWorld["creations"];
  signInAs(account: LabAccount | null): void;
  /** The session ends: the next request finds nobody signed in. */
  expireSession(): void;
  setOffline(offline: boolean): void;
  nextSave(fault: SaveFault): void;
  /** Another tab or device saves `changes` to the account's draft: the revision moves on under this one. */
  otherTabEdit(account: LabAccount, changes: Partial<DraftFields>): void;
  /** The stored row of an account, as the database holds it (for tests and the controls). */
  row(account: LabAccount): (DraftFields & { draft_id: string; revision: number }) | undefined;
  state(): LabMockState;
  /** Every save that left the browser, whatever became of it: what was sent, for tests and for looking. */
  sent: { account: LabAccount | null; changes: Record<string, unknown>; fault: SaveFault }[];
  listen(listener: () => void): () => void;
};

/** What a person sees after a failed save: the service answers late, as a real one does. */
const LATENCY_MS = 250;

export function createLabMock(profiles: Record<LabAccount, StudioProfile>, options: { latencyMs?: number; startAs?: LabAccount | null } = {}): LabMock {
  const world = draftWorld();
  const latency = options.latencyMs ?? LATENCY_MS;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  let fault: SaveFault = "none";
  const saved: Record<LabAccount, number> = { A: 0, B: 0 };

  // Each account's stored draft is what a draft can hold of its example athlete, with its own username.
  for (const account of ["A", "B"] as const) {
    const id = LAB_ACCOUNTS[account].id;
    const row = world.rows.get(id);
    if (!row) throw new Error("the test world has no draft for " + account);
    Object.assign(row, studioToDraft(profiles[account]).fields, { revision: 1 });
  }
  const start = options.startAs === undefined ? "A" : options.startAs;
  world.who = start ? LAB_ACCOUNTS[start].id : null;

  const accountOf = (userId: string | null): LabAccount | null => (userId === LAB_ACCOUNTS.A.id ? "A" : userId === LAB_ACCOUNTS.B.id ? "B" : null);
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  const backend: DraftBackend = {
    async signIn() {
      const real = await world.backend.signIn();
      if (!real) return real;
      return {
        ...real,
        async rpc(name, args, signal) {
          if (name !== "save_profile_draft") {
            await wait(latency / 5);
            return real.rpc(name, args, signal);
          }
          const failing = fault;
          fault = "none";
          mock.sent.push({ account: accountOf(real.userId), changes: structuredClone((args?.p_changes ?? {}) as Record<string, unknown>), fault: failing });
          if (failing !== "none") notify();
          await wait(latency);
          if (failing === "no-answer") throw new Error("no answer came");
          if (failing === "refuse") return { data: null, error: { code: "23514" }, status: 400 } satisfies BackendResponse;
          if (failing === "not-eligible") return { data: null, error: { code: "42501" }, status: 403 } satisfies BackendResponse;
          const answer = await real.rpc(name, args, signal);
          if (answer.status === 200) {
            const account = accountOf(real.userId);
            if (account) saved[account] += 1;
          }
          if (failing === "lose-answer") throw new Error("the answer was lost");
          notify();
          return answer;
        },
        async draftRow(columns, signal) {
          await wait(latency / 5);
          return real.draftRow(columns, signal);
        },
      };
    },
  };

  const mock: LabMock = {
    sent: [],
    backend,
    auth: world.auth,
    creations: world.creations,
    signInAs(account) {
      world.offline = false;
      world.signInAs(account ? LAB_ACCOUNTS[account].id : null);
      notify();
    },
    expireSession() {
      world.signInAs(null);
      notify();
    },
    setOffline(offline) {
      world.offline = offline;
      notify();
    },
    nextSave(next) {
      fault = next;
      notify();
    },
    otherTabEdit(account, changes) {
      const row = world.rows.get(LAB_ACCOUNTS[account].id);
      if (!row) return;
      Object.assign(row, changes, { revision: row.revision + 1 });
      notify();
    },
    row(account) {
      const row = world.rows.get(LAB_ACCOUNTS[account].id);
      return row ? structuredClone(row) : undefined;
    },
    state() {
      return {
        who: accountOf(world.who),
        offline: world.offline,
        nextSave: fault,
        saved: { ...saved },
        revision: { A: world.rows.get(LAB_ACCOUNTS.A.id)?.revision ?? 0, B: world.rows.get(LAB_ACCOUNTS.B.id)?.revision ?? 0 },
      };
    },
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return mock;
}
