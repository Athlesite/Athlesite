/**
 * One account's publishing in the Studio: what was asked, what is known of it, and whether the page is up.
 * No network here: `PublishPort` is given (the lab's local/publish-client.ts, the app's app/publish-port.ts).
 *
 * The rules this file keeps, whatever the screen does:
 *   - One attempt at a time. While one is out, or its outcome is not known, another cannot begin.
 *   - "Published" is said only on the publisher's word that the page IS up. A lost answer is "uncertain": neither success
 *     nor failure, also when no trace of it is found: it may still be on its way. It is then ASKED about, with the same five arguments, which can only find or finish that same attempt.
 *     A new attempt is only ever the athlete's own next press.
 *   - Taking the page down never waits for a publish: not for one that is out, uncertain or refused.
 *   - It belongs to one sign-in. When that changes, everything here is dropped and late answers are ignored.
 */

/** Exactly what was reviewed: the five arguments of `begin_publication`. */
export type PublishRequest = {
  draftId: string;
  draftRevision: number;
  liveId: string;
  liveRevision: number;
  /** SHA-256 of the photo bytes the athlete was shown; null when the draft has no photo. */
  heroSha256: string | null;
};

/** The athlete's own live page, as they may read it. */
export type LivePage = { id: string; revision: number; slug: string; isPublished: boolean };

export type Refusal =
  | "draft-changed" | "page-changed" | "photo" | "off" | "not-eligible" | "signed-out"
  | "username-taken" | "username-locked" | "too-many" | "needs-attention";

export type PublishAnswer =
  | { kind: "published"; stillPublished: boolean }
  | { kind: "refused"; why: Refusal; field?: string }
  /** `because`: what stood in the way so far. The attempt is still open all the same. */
  | { kind: "uncertain"; because?: Refusal };

export type PublishPort = {
  /** Set while nobody may publish, in the athlete's words. Nothing is then ever sent to publish; taking a page down still works. */
  closed?: string;
  /** The own live page; null when there is none; "unknown" when it could not be read. */
  live(): Promise<LivePage | null | "unknown">;
  publish(request: PublishRequest): Promise<PublishAnswer>;
  /** What became of exactly this attempt. Never begins one. */
  check(request: PublishRequest): Promise<PublishAnswer>;
  unpublish(): Promise<"done" | "refused" | "uncertain">;
  /** Where a visitor finds the page. */
  address(slug: string): string;
};

export type PublishState =
  | { kind: "idle" }
  | { kind: "sending"; request: PublishRequest }
  | { kind: "uncertain"; request: PublishRequest; checking: boolean; because?: Refusal }
  | { kind: "published"; request: PublishRequest; stillPublished: boolean }
  | { kind: "refused"; request: PublishRequest; why: Refusal; field?: string };

export type PublishSnapshot = {
  /** The sign-in this belongs to, or null. */
  owner: string | null;
  state: PublishState;
  /** Undefined until it was read. */
  live: LivePage | null | "unknown" | undefined;
  takingDown: "no" | "working" | "refused" | "uncertain";
};

export type Publishing = {
  /** Why nobody may publish now, or null. */
  closed: string | null;
  snapshot(): PublishSnapshot;
  subscribe(listener: () => void): () => void;
  /** Whose publishing this is now. Another value (or null) drops everything. */
  belongTo(owner: string | null): void;
  readLive(): Promise<LivePage | null | "unknown">;
  /** False when nothing was sent, because an attempt is out or its outcome is not known. */
  publish(request: PublishRequest): boolean;
  check(): Promise<void>;
  takeDown(): Promise<void>;
  address(slug: string): string;
};

const EMPTY = { state: { kind: "idle" }, live: undefined, takingDown: "no" } as const;

/** `recheckMs`: when an uncertain attempt is asked about by itself. After that only when the athlete asks. */
export function createPublishing(port: PublishPort, recheckMs: readonly number[] = [1000, 4000, 10_000]): Publishing {
  let snap: PublishSnapshot = { owner: null, ...EMPTY };
  /** Goes up when the owner changes. An answer that started under an older number is not for anyone here. */
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const set = (change: Partial<PublishSnapshot>) => {
    snap = { ...snap, ...change };
    for (const listener of [...listeners]) listener();
  };
  const stopTimer = () => { if (timer !== null) clearTimeout(timer); timer = null; };

  async function readLive(): Promise<LivePage | null | "unknown"> {
    const mine = turn;
    const live = await port.live().catch(() => "unknown" as const);
    if (mine === turn && snap.owner !== null) set({ live });
    return mine === turn ? live : "unknown";
  }

  function settle(request: PublishRequest, answer: PublishAnswer, nth: number) {
    if (answer.kind === "uncertain") {
      // A later question often finds no trace and no reason. What was said before is still the last that is known.
      const because = answer.because ?? (snap.state.kind === "uncertain" ? snap.state.because : undefined);
      set({ state: { kind: "uncertain", request, checking: false, ...(because ? { because } : {}) } });
      if (nth < recheckMs.length) timer = setTimeout(() => void ask(nth + 1), recheckMs[nth]);
      return;
    }
    set({ state: { ...answer, request } });
    void readLive();
  }

  async function ask(nth: number): Promise<void> {
    const { state } = snap;
    if (state.kind !== "uncertain" || state.checking) return;
    stopTimer();
    const mine = turn;
    set({ state: { ...state, checking: true } });
    const answer = await port.check(state.request).catch(() => ({ kind: "uncertain" }) as const);
    if (mine === turn) settle(state.request, answer, nth);
  }

  return {
    closed: port.closed ?? null,
    snapshot: () => snap,
    subscribe(listener) { listeners.add(listener); return () => void listeners.delete(listener); },
    belongTo(owner) {
      if (owner === snap.owner) return;
      turn += 1;
      stopTimer();
      set({ owner, ...EMPTY });
      if (owner !== null) void readLive();
    },
    readLive,
    publish(request) {
      if (port.closed || snap.owner === null || snap.state.kind === "sending" || snap.state.kind === "uncertain" || snap.takingDown === "working") return false;
      const mine = turn;
      set({ state: { kind: "sending", request }, takingDown: "no" });
      void port.publish(request).catch(() => ({ kind: "uncertain" }) as const).then((answer) => { if (mine === turn) settle(request, answer, 0); });
      return true;
    },
    // Asked by the athlete, so the automatic questions do not start over.
    check: () => ask(recheckMs.length),
    async takeDown() {
      if (snap.owner === null || snap.takingDown === "working") return;
      const mine = turn;
      set({ takingDown: "working" });
      const answer = await port.unpublish().catch(() => "uncertain" as const);
      if (mine !== turn) return;
      // The page itself says whether it is down, whatever became of the answer.
      const live = await readLive();
      if (mine !== turn) return;
      const down = live === null || (live !== "unknown" && !live.isPublished);
      const said = snap.state.kind === "published" ? { state: { ...snap.state, stillPublished: false } } : {};
      set(down ? { takingDown: "no", ...said } : { takingDown: answer === "refused" ? "refused" : "uncertain" });
    },
    address: (slug) => port.address(slug),
  };
}

/** What stands in the way of a try that is still open. None of these is the end of it, so none may say that it was refused. */
export const WAITING_TEXT: Partial<Record<Refusal, string>> = {
  photo: "the photo you checked couldn’t be read again exactly as it was.",
  off: "publishing is switched off right now.",
  "not-eligible": "this account can’t publish right now.",
  "username-taken": "that link name belongs to someone else right now.",
  "username-locked": "your page keeps the link name it was first published with.",
  "needs-attention": "something on your page can’t be published as it is.",
  "too-many": "there were too many tries in the last hour.",
  "signed-out": "you’re signed out.",
};

/** What a refusal says to the athlete. Every one of these means: nothing was published. */
export const REFUSAL_TEXT: Record<Refusal, string> = {
  "draft-changed": "Nothing was published: your draft was changed in another tab or on another device after you opened this.",
  "page-changed": "Nothing was published: your public page was changed or taken down after you opened this. Check it again before you publish.",
  photo: "Nothing was published: the photo you checked couldn’t be read again exactly as it was. Check it again before you publish.",
  off: "Nothing was published: publishing is switched off right now.",
  "not-eligible": "Nothing was published: this account can’t publish right now.",
  "signed-out": "Nothing was published: you’re signed out.",
  "username-taken": "Nothing was published: that link name belongs to someone else.",
  "username-locked": "Nothing was published: your page keeps the link name it was first published with.",
  "too-many": "Nothing was published: too many tries in the last hour. Try again later.",
  "needs-attention": "Nothing was published: something on your page can’t be published as it is.",
};
