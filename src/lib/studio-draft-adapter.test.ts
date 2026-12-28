import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { BackendResponse, DraftBackend } from "@/lib/draft-client";
import { createStudioDraftAdapter, type StudioDraftAdapter, type StudioAdapterView } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import { ATHLETE_A, ATHLETE_B, draftWorld, gate, type DraftWorld } from "@/test-support/draft-editor-world";
import { studioProfile } from "@/test-support/studio-fixtures";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** A load starts one tick after the sign-in report. */
const settled = () => tick().then(tick);
/** Saves happen only when a test flushes. */
const still = { timers: { set: () => 0, clear: () => {} }, recheckMs: [] };

async function open(world: DraftWorld = draftWorld(), base: StudioProfile = studioProfile(), backend: DraftBackend = world.backend) {
  const adapter = createStudioDraftAdapter({ deps: { backend, auth: world.auth, autosave: still, creations: world.creations }, base });
  const seen: StudioAdapterView[] = [];
  adapter.onChange((view) => seen.push(view));
  await settled();
  return { world, adapter, seen };
}

/** The Studio profile the adapter would show now. */
const shown = (adapter: StudioDraftAdapter): StudioProfile => {
  const { studio } = adapter.view();
  assert.ok(studio, "the Studio should be shown");
  return studio;
};
const typed = (adapter: StudioDraftAdapter, change: (profile: StudioProfile) => void) => {
  const profile = shown(adapter);
  change(profile);
  adapter.studioChanged(profile);
};
const rowOf = (world: DraftWorld, owner = ATHLETE_A) => {
  const row = world.rows.get(owner);
  assert.ok(row);
  return row;
};
/** What the stored draft says, as one string, to prove that nothing of an account leaked. */
const everything = (adapter: StudioDraftAdapter) => JSON.stringify(adapter.view());

describe("opening", () => {
  test("lays the account's own draft over the base, and keeps what the Studio alone holds", async () => {
    const t = await open();
    const view = t.adapter.view();
    assert.equal(view.hidden, false);
    assert.equal(view.studio?.data.bio, "bio of A");
    assert.equal(view.studio?.data.jerseyNumber, "14", "a Studio-only value survives");
    assert.equal(view.status.kind, "saved");
    assert.deepEqual(view.status.notStored, [], "a Studio default nobody touched is not the athlete's work");
    assert.equal(view.status.kind, "saved");
    assert.equal(t.world.writes.length, 0, "opening sends nothing");
  });

  test("shows nothing, and says so, until a draft is open", async () => {
    const world = draftWorld();
    world.who = null;
    const t = await open(world);
    const view = t.adapter.view();
    assert.equal(view.hidden, true);
    assert.equal(view.studio, null);
    assert.equal(view.status.kind, "signed-out");
  });

  test("no draft, not invited: no Studio, and the reason", async () => {
    const world = draftWorld();
    world.rows.delete(ATHLETE_A);
    world.participation = "not_invited";
    const t = await open(world);
    const view = t.adapter.view();
    assert.equal(view.studio, null);
    assert.equal(view.status.kind, "not-invited");
    assert.equal(view.draft.status, "no-draft");
  });
});

describe("what a draft cannot hold", () => {
  test("is reported only once the athlete changes it, and not once it is changed back", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.jerseyNumber = "99"));
    assert.deepEqual(t.adapter.view().status.notStored, ["jerseyNumber"]);
    await t.adapter.flush();
    assert.match(t.adapter.view().status.text, /with exceptions/);
    typed(t.adapter, (profile) => (profile.data.jerseyNumber = "14"));
    assert.deepEqual(t.adapter.view().status.notStored, []);
    assert.doesNotMatch(t.adapter.view().status.text, /exceptions/);
  });

  test("covers design keys, social links beyond the six, and film poster metadata too", async () => {
    const t = await open();
    typed(t.adapter, (profile) => {
      profile.design.mark = "x";
      (profile.data.social as Record<string, unknown>).mastodon = "@x";
      profile.data.highlightLinks = [{ label: "x", url: "https://www.hudl.com/video/1", poster: "p.webp" }];
    });
    for (const name of ["design.mark", "social.mastodon", "highlightLinks.poster"]) assert.ok(t.adapter.view().status.notStored.includes(name), name);
    assert.equal(t.adapter.view().status.notStored.some((name) => /motion|shade/.test(name)), false, "motion and shade are stored");
  });
});

describe("saving what the Studio changed", () => {
  test("sends only the field that changed, and says saved only once the database has it", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.bio = "A new story."));
    assert.equal(t.adapter.view().status.kind, "unsaved");
    assert.equal(t.world.writes.length, 0, "nothing is sent before the pause is over");
    assert.equal(await t.adapter.flush(), true);
    assert.deepEqual(t.world.writes, [{ userId: ATHLETE_A, changes: { bio: "A new story." } }]);
    assert.equal(rowOf(t.world).bio, "A new story.");
    const status = t.adapter.view().status;
    assert.equal(status.kind, "saved");
    assert.equal(status.confirmed, true);
  });

  test("a change and its undo send nothing more than the one field, and an unchanged profile sends nothing", async () => {
    const t = await open();
    t.adapter.studioChanged(shown(t.adapter));
    typed(t.adapter, (profile) => (profile.data.bio = "typed"));
    typed(t.adapter, (profile) => (profile.data.bio = "bio of A"));
    await t.adapter.flush();
    for (const write of t.world.writes) assert.deepEqual(Object.keys(write.changes), ["bio"]);
  });

  test("film links go as label and address only; the row id and poster stay on the Studio's row", async () => {
    const t = await open();
    const id = "6f1d2c3b-4a5e-4b7c-8d9e-0a1b2c3d4e5f";
    typed(t.adapter, (profile) => {
      profile.data.highlightLinks = [{ id, label: " Junior highlights ", url: "  https://www.hudl.com/video/1  ", poster: "p.webp" }];
    });
    assert.ok(t.adapter.view().status.notStored.includes("highlightLinks.poster"));
    await t.adapter.flush();
    const sent = t.world.writes.at(-1)?.changes.highlight_links;
    assert.deepEqual(sent, [{ label: " Junior highlights ", url: "https://www.hudl.com/video/1" }]);
    const kept = shown(t.adapter).data.highlightLinks as Record<string, unknown>[];
    assert.equal(kept[0].id, id);
    assert.equal(kept[0].poster, "p.webp");
    assert.equal(JSON.stringify(rowOf(t.world)).includes(id), false, "an id is never stored");
  });

  test("a link the draft would refuse is said in words, kept as typed, and never sent", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.highlightLinks = [{ label: "x", url: "http://example.com/a" }]));
    assert.equal(t.adapter.view().status.kind, "invalid");
    assert.match(t.adapter.view().status.issues.join(" "), /https/);
    assert.equal(shown(t.adapter).data.highlightLinks && (shown(t.adapter).data.highlightLinks as { url: string }[])[0].url, "http://example.com/a");
  });

  test("a value the draft refuses is held, never stored, and nothing else is lost", async () => {
    const t = await open();
    typed(t.adapter, (profile) => {
      profile.data.recruitingStatus = "not-a-status";
      profile.data.bio = "kept bio";
    });
    await t.adapter.flush();
    assert.equal(rowOf(t.world).bio, "kept bio");
    assert.equal(rowOf(t.world).recruiting_status, "undecided");
    assert.equal(shown(t.adapter).data.recruitingStatus, "not-a-status");
    assert.notEqual(t.adapter.view().status.kind, "saved");
  });
});

describe("the Sideline cover", () => {
  const highlight = (cover: string) => (profile: StudioProfile) => {
    profile.design.look = "highlight";
    profile.design.palette = "";
    profile.design.type = "";
    (profile.design.layout as Record<string, unknown>).cover = cover;
  };

  test("is stored by its own name, and comes back the same", async () => {
    const t = await open();
    typed(t.adapter, highlight("sideline"));
    await t.adapter.flush();
    const stored = rowOf(t.world).design_settings as unknown as { look: string; layout: { cover: string } };
    assert.equal(stored.look, "highlight");
    assert.equal(stored.layout.cover, "sideline");
    assert.equal(t.adapter.view().status.kind !== "invalid", true);
    assert.equal((shown(t.adapter).design.layout as { cover: string }).cover, "sideline");

    const again = await open(t.world);
    assert.equal((shown(again.adapter).design.layout as { cover: string }).cover, "sideline", "a reload shows it the same way");
    assert.equal(again.world.writes.length, t.world.writes.length, "reading it back changes nothing");
  });

  test("a cover the Studio chose other than Sideline is stored as it is", async () => {
    const t = await open();
    typed(t.adapter, highlight("number"));
    await t.adapter.flush();
    assert.equal((rowOf(t.world).design_settings as unknown as { layout: { cover: string } }).layout.cover, "number");
    assert.equal((shown(t.adapter).design.layout as { cover: string }).cover, "number");
  });
});

describe("hiding, and what is kept", () => {
  test("signed out: the Studio is withheld at once, and nothing of the draft is in the view", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.bio = "secret typed bio"));
    t.world.signInAs(null);
    await settled();
    const view = t.adapter.view();
    assert.equal(view.hidden, true);
    assert.equal(view.studio, null);
    assert.equal(view.status.kind, "signed-out");
    for (const text of ["secret typed bio", "bio of A", "Test High"]) assert.equal(everything(t.adapter).includes(text), false);
    assert.equal(t.world.writes.length, 0);
  });

  test("the same account returning gets its edits back, and a change made meanwhile is sent then", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.bio = "typed before"));
    t.world.signInAs(null);
    await settled();
    const meanwhile = studioProfile();
    Object.assign(meanwhile.data, { bio: "typed before", city: "Dayton" });
    t.adapter.studioChanged(meanwhile);
    assert.equal(t.world.writes.length, 0, "nothing is sent while hidden");
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.adapter.view().hidden, false);
    assert.equal(shown(t.adapter).data.bio, "typed before");
    await t.adapter.flush();
    const row = rowOf(t.world);
    assert.equal(row.bio, "typed before");
    assert.equal(row.city, "Dayton");
  });

  test("another account: nothing of the first is shown or sent to the second", async () => {
    const t = await open();
    typed(t.adapter, (profile) => {
      profile.data.bio = "A's unsaved words";
      profile.data.jerseyNumber = "99";
    });
    t.world.signInAs(ATHLETE_B);
    await settled();
    const view = t.adapter.view();
    assert.equal(view.hidden, false);
    assert.equal(view.studio?.data.bio, "bio of B");
    assert.equal(view.studio?.data.jerseyNumber, "14", "the neutral base, not what A had typed");
    assert.equal(everything(t.adapter).includes("A's unsaved words"), false);
    await t.adapter.flush();
    assert.equal(t.world.writes.some((write) => write.userId === ATHLETE_B), false, "nothing is sent for B");
    assert.equal(rowOf(t.world, ATHLETE_B).bio, "bio of B");
    assert.equal(rowOf(t.world, ATHLETE_A).bio, "bio of A", "and A's row was not written either");
  });

  test("a switch while the Studio is hidden never carries the old profile across", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.bio = "A typed this"));
    t.world.signInAs(null);
    await settled();
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(shown(t.adapter).data.bio, "bio of B");
    await t.adapter.flush();
    assert.equal(t.world.writes.length, 0);
  });

  test("a confirmed sign-out wipes what the adapter holds, and the next sign-in starts from the base", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.bio = "never saved"));
    t.world.offline = true; // the check sends what it can first; offline, it cannot
    const first = await t.adapter.prepareSignOut();
    assert.equal(first.check, "unsaved");
    assert.equal(first.confirm(), false, "without a discard, unsaved work stops the sign-out");
    const second = await t.adapter.prepareSignOut();
    assert.equal(second.confirm({ discard: true }), true);
    t.world.offline = false;
    await settled();
    assert.equal(t.adapter.view().studio, null);
    assert.equal(everything(t.adapter).includes("never saved"), false);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(shown(t.adapter).data.bio, "bio of A");
  });

  test("a sign-out check with nothing unsaved says so", async () => {
    const t = await open();
    const ticket = await t.adapter.prepareSignOut();
    assert.equal(ticket.check, "clean");
  });
});

describe("a conflict", () => {
  /** Another tab changed the draft: `bio` and `first_name`, one revision on. */
  async function conflicted() {
    const t = await open();
    typed(t.adapter, (profile) => {
      profile.data.bio = "typed here";
      profile.data.city = "Typed City";
    });
    const row = rowOf(t.world);
    Object.assign(row, { bio: "typed elsewhere", first_name: "Elsewhere", revision: row.revision + 1 });
    await t.adapter.flush();
    const view = t.adapter.view();
    assert.equal(view.status.kind, "conflict");
    assert.deepEqual(view.status.actions, ["resolve-conflict"]);
    return t;
  }

  test("nothing more is sent, edits are kept, and nothing is chosen for the athlete", async () => {
    const t = await conflicted();
    const sent = t.world.writes.length;
    await t.adapter.flush();
    assert.equal(t.world.writes.length, sent);
    assert.equal(shown(t.adapter).data.bio, "typed here");
    assert.equal(rowOf(t.world).bio, "typed elsewhere");
  });

  test("theirs: the newer draft is loaded and what was typed is dropped", async () => {
    const t = await conflicted();
    const before = t.adapter.view().loadId;
    assert.equal(await t.adapter.resolveConflict("theirs"), "resolved");
    const view = t.adapter.view();
    assert.notEqual(view.loadId, before, "the page is told to load a new profile");
    assert.equal(view.studio?.data.bio, "typed elsewhere");
    assert.equal(view.studio?.data.city, "", "the typed city is gone; the stored one is back");
    assert.equal(view.studio?.data.firstName, "Elsewhere");
    assert.equal(view.studio?.data.jerseyNumber, "14", "Studio-only values stay");
    assert.equal(view.status.kind, "saved");
    await t.adapter.flush();
    assert.equal(rowOf(t.world).city, "");
  });

  test("mine: what was typed goes over the newer draft, and what only the other side changed comes in", async () => {
    const t = await conflicted();
    assert.equal(await t.adapter.resolveConflict("mine"), "resolved");
    const view = t.adapter.view();
    assert.equal(view.studio?.data.bio, "typed here");
    assert.equal(view.studio?.data.city, "Typed City");
    assert.equal(view.studio?.data.firstName, "Elsewhere", "the other side's untouched change comes in");
    await t.adapter.flush();
    const row = rowOf(t.world);
    assert.equal(row.bio, "typed here");
    assert.equal(row.city, "Typed City");
    assert.equal(row.first_name, "Elsewhere");
    assert.equal(t.adapter.view().status.kind, "saved");
  });

  test("with no conflict there is nothing to resolve, and nothing happens", async () => {
    const t = await open();
    assert.equal(await t.adapter.resolveConflict("mine"), "nothing-to-resolve");
    assert.equal(await t.adapter.resolveConflict("theirs"), "nothing-to-resolve");
    assert.equal(t.world.writes.length, 0);
  });

  test("signed out before the newer draft arrives: the choice is cancelled and nothing typed is sent", async () => {
    const t = await conflicted();
    const hold = gate();
    t.world.holdReads = hold.wait;
    const outcome = t.adapter.resolveConflict("mine");
    await tick();
    t.world.signInAs(null);
    await settled();
    assert.equal(await outcome, "cancelled");
    t.world.holdReads = null;
    hold.open();
    const sent = t.world.writes.length;
    t.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(shown(t.adapter).data.bio, "bio of B");
    await t.adapter.flush();
    assert.equal(t.world.writes.length, sent);
  });

  test("the newer draft cannot be read: the choice waits for the next open of the same sign-in", async () => {
    const t = await conflicted();
    t.world.offline = true;
    assert.equal(await t.adapter.resolveConflict("theirs"), "not-loaded");
    const view = t.adapter.view();
    assert.equal(view.hidden, true);
    assert.equal(view.studio, null);
    t.world.offline = false;
    await t.adapter.retry();
    await settled();
    assert.equal(shown(t.adapter).data.bio, "typed elsewhere");
  });
});

describe("answers the backend should not give", () => {
  /** A backend whose draft rows and function answers are replaced. */
  function lying(world: DraftWorld, replace: { rpc?: (name: string, answer: BackendResponse) => BackendResponse; row?: () => BackendResponse }): DraftBackend {
    return {
      async signIn(...args) {
        const real = await world.backend.signIn(...args);
        if (!real) return real;
        return {
          ...real,
          async rpc(name, args2, signal) {
            const answer = await real.rpc(name, args2, signal);
            return replace.rpc ? replace.rpc(name, answer) : answer;
          },
          async draftRow(columns, signal) {
            const answer = await real.draftRow(columns, signal);
            return replace.row ? replace.row() : answer;
          },
        };
      },
    };
  }

  test("a row that is not a draft: nothing is shown, and the Studio is withheld", async () => {
    const world = draftWorld();
    const t = await open(world, studioProfile(), lying(world, { row: () => ({ data: { surprise: true }, error: null, status: 200 }) }));
    const view = t.adapter.view();
    assert.equal(view.studio, null);
    assert.equal(view.hidden, true);
    assert.notEqual(view.status.kind, "saved");
  });

  test("a save answered with the wrong revision is never called saved", async () => {
    const world = draftWorld();
    const wrong = lying(world, {
      rpc: (name, answer) => (name === "save_profile_draft" && answer.status === 200 ? { ...answer, data: { draft_id: "00000000-0000-4000-8000-000000000000", revision: 9 } } : answer),
    });
    const t = await open(world, studioProfile(), wrong);
    typed(t.adapter, (profile) => (profile.data.bio = "typed"));
    await t.adapter.flush();
    const status = t.adapter.view().status;
    assert.notEqual(status.kind, "saved");
    assert.equal(status.confirmed, false);
    assert.equal(shown(t.adapter).data.bio, "typed", "what was typed is kept");
  });

  test("a save with no answer at all is not saved either, and is not sent again by itself", async () => {
    const world = draftWorld();
    const mute = lying(world, {
      rpc: (name, answer) => {
        if (name === "save_profile_draft") throw new Error("no answer");
        return answer;
      },
    });
    const t = await open(world, studioProfile(), mute);
    typed(t.adapter, (profile) => (profile.data.bio = "typed"));
    await t.adapter.flush();
    assert.notEqual(t.adapter.view().status.kind, "saved");
    assert.equal(t.adapter.view().status.confirmed, false);
    const sent = world.writes.length;
    await t.adapter.flush();
    assert.equal(world.writes.length, sent);
  });

  test("an unreachable server hides the Studio and offers a retry that opens it", async () => {
    const world = draftWorld();
    world.offline = true;
    const t = await open(world);
    assert.equal(t.adapter.view().hidden, true);
    assert.deepEqual(t.adapter.view().status.actions, ["retry"]);
    world.offline = false;
    await t.adapter.retry();
    await settled();
    assert.equal(shown(t.adapter).data.bio, "bio of A");
  });
});

describe("the adapter's own limits", () => {
  test("it never reaches the profile table or the network by itself", () => {
    for (const file of ["studio-draft-adapter", "studio-draft-mapping", "studio-save-status", "studio-link-check", "studio-film-id"]) {
      const source = readFileSync(new URL(`./${file}.ts`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      for (const forbidden of ["athlete_profiles", "supabase", "createClient", "fetch(", ".insert(", ".upsert(", ".update(", ".rpc(", "localStorage", "sessionStorage", "indexedDB"]) {
        assert.equal(source.includes(forbidden), false, `${file}.ts mentions ${forbidden}`);
      }
      // A table read or write (`x.from("table")`); `Array.from(...)` is not one.
      assert.equal(/\.from\(\s*["'`]/.test(source), false, `${file}.ts names a table`);
    }
  });
});

describe("the words after the sign-in ends match what is really held", () => {
  test("a session that ends under unsaved work says it is kept, and it really comes back for the same account", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status")); // refused, so held and unsaved
    await t.adapter.flush();
    t.world.signInAs(null);
    await settled();
    const view = t.adapter.view();
    assert.equal(view.status.text, "Signed out");
    assert.equal(view.status.title, "You’ve been signed out");
    assert.match(view.status.detail, /Your changes are still here, as long as you don’t close or reload this page/);
    assert.equal(view.status.signInLabel, "Sign in again");
    assert.equal(view.studio, null);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(shown(t.adapter).data.recruitingStatus, "not-a-status", "what was promised is what came back");
  });

  test("a session that ends with nothing waiting promises nothing", async () => {
    const t = await open();
    t.world.signInAs(null);
    await settled();
    assert.equal(t.adapter.view().status.detail, "Sign in again to keep editing your page.");
    assert.doesNotMatch(t.adapter.view().status.detail, /still here/);
  });

  test("fields only this tab holds count as waiting: they really are kept for the same account", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.jerseyNumber = "55"));
    t.world.signInAs(null);
    await settled();
    assert.match(t.adapter.view().status.detail, /Your changes are still here/);
  });

  test("a deliberate sign-out says what it discarded, and nothing of it is kept or comes back", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await t.adapter.flush();
    const ticket = await t.adapter.prepareSignOut();
    assert.equal(ticket.check, "unsaved");
    assert.equal(ticket.confirm({ discard: true }), true);
    t.world.signInAs(null);
    await settled();
    const view = t.adapter.view();
    assert.equal(view.status.text, "Signed out");
    assert.equal(view.status.title, "You’re signed out");
    assert.equal(view.status.signInLabel, "Sign in");
    assert.match(view.status.detail, /^Your unsaved changes were discarded\. Nothing of your draft is kept in this tab/);
    assert.equal(everything(t.adapter).includes("not-a-status"), false);
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.notEqual(shown(t.adapter).data.recruitingStatus, "not-a-status", "the discarded change does not come back");
  });

  test("a clean deliberate sign-out claims nothing was discarded", async () => {
    const t = await open();
    const ticket = await t.adapter.prepareSignOut();
    assert.equal(ticket.check, "clean");
    ticket.confirm();
    t.world.signInAs(null);
    await settled();
    assert.doesNotMatch(t.adapter.view().status.detail, /discarded/);
    assert.equal(t.adapter.view().status.title, "You’re signed out");
    assert.match(t.adapter.view().status.detail, /Nothing of your draft is kept/);
  });

  test("another account signing in is told nothing of the first one's work", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await t.adapter.flush();
    t.world.signInAs(ATHLETE_B);
    await settled();
    const text = everything(t.adapter);
    assert.equal(text.includes("not-a-status"), false);
    assert.doesNotMatch(t.adapter.view().status.detail, /kept|discard|unsaved/i);
  });

  test("the words reset when a draft shows again: no stale 'session ended' after signing in", async () => {
    const t = await open();
    t.world.signInAs(null);
    await settled();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(t.adapter.view().status.kind, "saved");
    t.world.signInAs(null);
    await settled();
    assert.equal(t.adapter.view().status.title, "You’ve been signed out");
  });
});

describe("work kept after a session ended is still protected, and only while it really is kept (review finding 3)", () => {
  test("a session that ends under unsaved work still counts as unsaved work; one that ends with nothing waiting does not", async () => {
    const work = await open();
    typed(work.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await work.adapter.flush();
    assert.equal(work.adapter.hasUnsavedWork(), true);
    work.world.signInAs(null);
    await settled();
    assert.equal(work.adapter.hasUnsavedWork(), true, "kept in this tab, in memory only, so leaving loses it");

    const none = await open();
    none.world.signInAs(null);
    await settled();
    assert.equal(none.adapter.hasUnsavedWork(), false);
  });

  test("the same account signing in again gets it back; a deliberate sign-out or another account clears the protection", async () => {
    const t = await open();
    typed(t.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await t.adapter.flush();
    t.world.signInAs(null);
    await settled();
    t.world.signInAs(ATHLETE_A);
    await settled();
    assert.equal(shown(t.adapter).data.recruitingStatus, "not-a-status");
    assert.equal(t.adapter.hasUnsavedWork(), true, "and it is unsaved work again");

    const switched = await open();
    typed(switched.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await switched.adapter.flush();
    switched.world.signInAs(null);
    await settled();
    switched.world.signInAs(ATHLETE_B);
    await settled();
    assert.equal(switched.adapter.hasUnsavedWork(), false, "another account never inherits the protection or the work");

    const leaving = await open();
    typed(leaving.adapter, (profile) => (profile.data.recruitingStatus = "not-a-status"));
    await leaving.adapter.flush();
    const ticket = await leaving.adapter.prepareSignOut();
    ticket.confirm({ discard: true });
    leaving.world.signInAs(null);
    await settled();
    assert.equal(leaving.adapter.hasUnsavedWork(), false, "discarded on purpose: nothing is held");
  });
});
