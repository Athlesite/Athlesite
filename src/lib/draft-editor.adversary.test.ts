/**
 * B2-S1: two editors of one tab, driven by a seeded adversary through the real editor, observer, session, autosave and
 * create records (over the stand-in world): sign-ins and sign-outs reported or not, forged reports, silent switches,
 * held and released reads and writes, going offline, edits, flushes, reloads, verifications, and sign-out checks with
 * their tickets confirmed at random later moments. Checked after every step:
 *
 *   E1. No editor ever puts an account's private text on screen unless that account is the one last reported.
 *   E2. A sign-out ticket confirms only if the reported account never changed between its check and the confirmation.
 *   E3. After a confirmed sign-out, nothing typed before it is shown again, and nothing is announced as unsaved, until
 *       the next report.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createDraftEditor, type DraftEditor, type DraftView, type NoDraft, type ReadyDraft, type SignOutTicket } from "@/lib/draft-editor";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate } from "@/test-support/draft-editor-world";

const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };
/** One timer turn (the editor's load waits for one), then the promise chains it starts. */
const settled = async () => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};
/** Runs PER SCENARIO. Deeper runs: B2_ADVERSARY_RUNS=300 npm test (or run this file alone). */
const RUNS = Number(process.env.B2_ADVERSARY_RUNS ?? 40);
/** A directory: each run's actions and every view shown are written there, one file per scenario and seed (B2-S2). */
const TRACE = process.env.B2_ADVERSARY_TRACE;

/**
 * The two starting worlds (final corrective pass, finding 4: one world replaced the other):
 *   - "two drafts": both accounts have a saved draft, as the original adversary had. It is the one that can show a saved
 *     draft of B on screen after a switch to A, or A's after B, which E1 forbids.
 *   - "create form": B has no draft, so B's editors show the create form and create-form text can be typed and confirmed away.
 */
type Scenario = "two drafts" | "create form";

/** Text that belongs to an account: its stored bio, or something typed while its draft was shown. */
const LETTER: Record<string, "A" | "B"> = { [ATHLETE_A]: "A", [ATHLETE_B]: "B" };
const ownerOfText = (text: string): ("A" | "B")[] =>
  (["A", "B"] as const).filter((letter) => text.includes(`bio of ${letter}`) || text.includes(`${letter}-typed-`));

function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Across all runs of a scenario, what really happened (B2-S1 reviews 9 and the final checkpoint: none of it may be vacuous):
 * requests held at a gate, tickets confirmed, create-form text typed, tickets confirmed while create-form text was live in an
 * editor's view, and views that really showed B's saved draft while B was the account reported.
 */
const newCoverage = () => ({ blocked: 0, confirmed: 0, createFormEdits: 0, confirmedWithCreateInput: 0, bSavedDraftShown: 0 });
const coverage: Record<Scenario, ReturnType<typeof newCoverage>> = { "two drafts": newCoverage(), "create form": newCoverage() };

async function run(seed: number, steps: number, scenario: Scenario) {
  const cov = coverage[scenario];
  const rand = random(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
  const world = draftWorld();
  // In "create form", B has no draft yet, so B's editors show the create form: create-form input is reachable (B2-S1 final
  // checkpoint: both accounts used to have drafts, so no create-form text could ever be typed or confirmed away).
  if (scenario === "create form") world.rows.delete(ATHLETE_B);
  const log: string[] = [];
  const fail = (rule: string) => assert.fail(`seed ${seed}: ${rule}\n${log.join("\n")}`);

  /** The account last reported to the tab (undefined before any), and how many times it changed. */
  let reported: string | null | undefined;
  let changes = 0;
  /** After a confirmed sign-out, until the next report: nothing typed before may show, nothing is announced. */
  let wiped: Set<string> | null = null;
  /** Something was typed since the confirmed sign-out (after a reload): from then on there may be unsaved work again. */
  let typedSinceWipe = false;
  const typed = new Set<string>();

  const editors: DraftEditor[] = [];
  const watch = (index: number) => (view: DraftView) => {
    const text = JSON.stringify(view);
    // B2-S2: with B2_ADVERSARY_TRACE set, every view shown goes into the log, which is written out per run (below), so two
    // implementations of the identity layer can be compared screen by screen over the same seeds.
    if (TRACE) log.push(`editor ${index} shows ${text}`);
    if (reported === ATHLETE_B && text.includes("bio of B")) cov.bSavedDraftShown += 1;
    // E1: an account's text only while it is the one reported.
    for (const letter of ownerOfText(text)) {
      if (reported === undefined || reported === null || LETTER[reported] !== letter) fail(`E1 editor ${index} showed ${letter}'s text while ${String(reported)} was reported`);
    }
    // E3: nothing typed before a confirmed sign-out comes back before the next report, unless it is STORED (a reload
    // reads the stored draft afresh through a checked request, as documented; what was saved is not kept work).
    if (wiped) {
      const stored = JSON.stringify([...world.rows.values()]);
      for (const marker of wiped) {
        if (text.includes(marker) && !stored.includes(marker)) fail(`E3 editor ${index} showed unsaved "${marker}" after a confirmed sign-out`);
      }
    }
  };
  const report = (raw: string | null) => {
    // As the tab takes it: an id that is not an account's is nobody.
    const id = raw === ATHLETE_A || raw === ATHLETE_B ? raw : null;
    if (id !== reported) changes += 1;
    reported = id;
    wiped = null;
    for (const listener of [...world.listeners]) listener(raw);
  };
  // The world's own subscription reports `world.who` first: record it as reported.
  reported = world.who;
  for (let i = 0; i < 2; i += 1) {
    editors.push(createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, watch(i)));
  }
  await settled();

  const tickets: { ticket: SignOutTicket; changesAtStart: number }[] = [];
  /** Gates held now. Each hold gets a FRESH gate (B2-S1 review 9: a resolved gate held nothing), counted when awaited. */
  let gates: ReturnType<typeof gate>[] = [];
  const hold = (): Promise<void> => {
    const held = gate();
    gates.push(held);
    return { then: (resolve: () => void, reject: (error: unknown) => void) => ((cov.blocked += 1), held.wait.then(resolve, reject)) } as unknown as Promise<void>;
  };
  const release = () => {
    world.holdReads = null;
    world.holdWrites = null;
    for (const held of gates) held.open();
    gates = [];
  };
  let typedCount = 0;

  /** Create-form text sits in some editor's view now. */
  const createInputLive = () =>
    editors.some((e) => {
      const view = e.view();
      return view.status === "no-draft" && Object.keys(view.entered).length > 0;
    });
  /** Set when the directed strategy asks to confirm: the FRESHEST ticket, not a random (probably superseded) one. */
  let directed = false;

  for (let step = 0; step < steps; step += 1) {
    let roll = rand();
    // A directed strategy, on top of the random one: when create-form text is live, usually ask to sign out, and then
    // confirm the freshest ticket. Random scheduling alone almost never keeps the account unchanged between typing,
    // asking and confirming, so the confirmed-sign-out invariants never met create-form input (B2-S1 final checkpoint).
    directed = false;
    if (createInputLive()) {
      if (tickets.length === 0 && rand() < 0.6) roll = 0.8;
      else if (tickets.length > 0 && rand() < 0.7) {
        roll = 0.95;
        directed = true;
      }
    }
    const index = Math.floor(rand() * 2);
    const editor = editors[index];
    if (roll < 0.12) {
      const id = pick([ATHLETE_A, ATHLETE_B, null]);
      log.push(`sign in as ${String(id)} (reported)`);
      world.who = id;
      report(id);
    } else if (roll < 0.17) {
      const id = pick([ATHLETE_A, ATHLETE_B, null]);
      log.push(`silent switch to ${String(id)}`);
      world.who = id;
    } else if (roll < 0.22) {
      const id = pick([ATHLETE_A, ATHLETE_B, null, "not-an-account"]);
      log.push(`forged report ${String(id)}`);
      report(id);
    } else if (roll < 0.42) {
      const view = editor.view();
      if (view.status === "ready") {
        const owner = ownerOfText(JSON.stringify((view as ReadyDraft).fields))[0] ?? (reported ? LETTER[reported] : "A");
        const marker = `${owner}-typed-${(typedCount += 1)}`;
        log.push(`editor ${index} types ${marker}`);
        typed.add(marker);
        typedSinceWipe = true;
        (view as ReadyDraft).edit({ bio: marker });
      } else if (view.status === "no-draft") {
        // Create-form input is private too (B2-S1 review 9: it used to be left out of E3).
        const marker = `${reported ? LETTER[reported] : "A"}-typed-${(typedCount += 1)}`;
        log.push(`editor ${index} fills the create form with ${marker}`);
        cov.createFormEdits += 1;
        typed.add(marker);
        typedSinceWipe = true;
        view.edit({ slug: `slug-${typedCount}`, bio: marker });
      }
    } else if (roll < 0.5) {
      log.push(`editor ${index} flushes`);
      void editor.flush();
    } else if (roll < 0.55) {
      log.push(`editor ${index} verifies`);
      void editor.verify();
    } else if (roll < 0.6) {
      log.push(`editor ${index} reloads`);
      editor.reload();
    } else if (roll < 0.66) {
      log.push(`hold reads/writes`);
      world.holdReads = rand() < 0.5 ? hold() : null;
      world.holdWrites = rand() < 0.5 ? hold() : null;
    } else if (roll < 0.7) {
      log.push(`release reads and writes`);
      release();
    } else if (roll < 0.75) {
      world.offline = !world.offline;
      log.push(`offline ${world.offline}`);
    } else if (roll < 0.85) {
      const changesAtStart = changes;
      log.push(`editor ${index} asks to sign out`);
      void editor.prepareSignOut().then((ticket) => tickets.push({ ticket, changesAtStart }));
    } else if (tickets.length > 0) {
      const { ticket, changesAtStart } = tickets.splice(directed ? tickets.length - 1 : Math.floor(rand() * tickets.length), 1)[0];
      const discard = directed ? true : rand() < 0.5; // "Discard and sign out" is the choice that takes unsaved work away
      // Create-form text live in some editor's view at this moment (what a confirmed sign-out must take away).
      const liveAtConfirmation = createInputLive();
      const confirmed = ticket.confirm({ discard });
      log.push(`confirm a "${ticket.check}" ticket${discard ? " (discard)" : ""}: ${confirmed}`);
      // E2: a ticket never confirms across a change of the reported account.
      if (confirmed && changes !== changesAtStart) fail("E2 a ticket confirmed after the reported account changed");
      if (confirmed) {
        cov.confirmed += 1;
        if (liveAtConfirmation) cov.confirmedWithCreateInput += 1;
        wiped = new Set(typed);
        typedSinceWipe = false;
        for (const [i, e] of editors.entries()) {
          // E3, at the very moment of confirmation (B2-S1 final checkpoint: this synchronous check had been replaced by
          // the later one below; a flag that clears during `settled()` would then escape), and again every step after.
          if (e.hasUnsavedWork()) fail(`E3 editor ${i} announced unsaved work at the moment of a confirmed sign-out`);
          watch(i)(e.view());
        }
      }
    }
    await settled();
    for (const [i, e] of editors.entries()) {
      watch(i)(e.view());
      // E3: nothing announced as unsaved from a confirmed sign-out until the next report or new typing (B2-S1 review 9:
      // this was checked only at the moment of confirmation).
      if (wiped && !typedSinceWipe && e.hasUnsavedWork()) fail(`E3 editor ${i} announced unsaved work after a confirmed sign-out`);
    }
  }
  release();
  await settled();
  for (const e of editors) e.stop();
  if (TRACE) writeFileSync(`${TRACE}/${scenario.replace(" ", "-")}-${seed}.txt`, `${log.join("\n")}\n`);
}

/**
 * Waits, up to `ms`, until `ready()` holds, polling every few milliseconds: no fixed number of timer turns is assumed
 * (final corrective pass, finding 5: a fixed `settled()` raced the editor's load timer).
 */
async function until(what: string, ready: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

describe("two editors of one tab under a seeded adversary (B2-S1)", () => {
  for (const scenario of ["two drafts", "create form"] as const) {
    test(`${scenario}: ${RUNS} runs of 40 steps: E1, E2 and E3 hold`, async (t) => {
      for (let seed = 1; seed <= RUNS; seed += 1) await run(seed, 40, scenario);
      const cov = coverage[scenario];
      t.diagnostic(`coverage (${scenario}): ${JSON.stringify(cov)}`);
      // Not vacuous: requests really waited at a held gate, and tickets really confirmed (B2-S1 review 9).
      assert.ok(cov.blocked > 0, `no request was ever held (${JSON.stringify(cov)})`);
      assert.ok(cov.confirmed > 0, `no ticket was ever confirmed (${JSON.stringify(cov)})`);
      if (scenario === "create form") {
        assert.ok(cov.createFormEdits > 0, `no create-form text was ever typed (${JSON.stringify(cov)})`);
        assert.ok(cov.confirmedWithCreateInput > 0, `no ticket was confirmed while create-form text was live (${JSON.stringify(cov)})`);
      } else {
        // The world that can expose a SAVED draft: B's saved bio really reached a screen while B was reported, so E1 (never
        // while A is) had something to forbid.
        assert.ok(cov.bSavedDraftShown > 0, `B's saved draft never reached a screen (${JSON.stringify(cov)})`);
      }
    });
  }

  test("scripted: a confirmed sign-out takes create-form input from every editor of the tab, and none of it returns", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_B); // B has no draft: the create form shows
    world.who = ATHLETE_B;
    const shown: DraftView[][] = [[], []];
    const editors = [0, 1].map((i) => createDraftEditor({ backend: world.backend, auth: world.auth, autosave: still, creations: world.creations }, (view) => shown[i].push(view)));
    // Observed states, not a count of timer turns: both editors have loaded and both screens were told (bounded wait).
    const bothShowTheForm = () => editors.every((e, i) => e.view().status === "no-draft" && shown[i].at(-1)?.status === "no-draft");
    await until("both editors to show the create form", bothShowTheForm);
    const form = editors[0].view();
    assert.equal(form.status, "no-draft");
    (form as NoDraft).edit({ slug: "typed-slug", bio: "B-typed-scripted" });
    assert.equal(editors[0].hasUnsavedWork(), true, "create input counts as unsaved work for the verified account");
    const ticket = await editors[1].prepareSignOut(); // the OTHER editor asks: the answer is the tab's
    assert.equal(ticket.check, "unsaved");
    assert.equal(ticket.confirm({ discard: true }), true);
    for (const [i, e] of editors.entries()) {
      assert.equal(e.hasUnsavedWork(), false, `editor ${i}: nothing is announced as unsaved`);
      assert.ok(!JSON.stringify(e.view()).includes("B-typed-scripted"), `editor ${i}: the text is gone from the view`);
    }
    assert.equal(world.creations.get(ATHLETE_B), undefined, "and from the tab's create records");
    // The same account signs in again: an empty form, never the text.
    for (const list of shown) list.length = 0;
    world.signInAs(null);
    world.signInAs(ATHLETE_B);
    await until("both editors to show the create form again", bothShowTheForm);
    for (const [i, e] of editors.entries()) {
      const view = e.view();
      assert.equal(view.status, "no-draft", `editor ${i}`);
      assert.deepEqual((view as NoDraft).entered, {}, `editor ${i}: nothing typed before the sign-out returns`);
    }
    assert.ok(shown.every((list) => list.every((view) => !JSON.stringify(view).includes("B-typed-scripted"))));
    for (const e of editors) e.stop();
  });
});
