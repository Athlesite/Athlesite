/** The Studio bridge against the mock backend: edits, undo, failures, conflicts, accounts. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import { createDefaultDesignSettings, LOOK_IDS, LOOK_OPTIONS } from "@/lib/design-settings";
import { toDraftFields, type DraftFields } from "@/lib/draft-fields";
import { openStudioDraft, type StudioDraftBridge } from "@/lib/studio-draft-bridge";
import { draftToStudio, studioToDraft, type DesignProbe, type StudioProfile } from "@/lib/studio-draft-mapping";
import { createMockDraftServer, type MockDraftServer } from "@/test-support/draft-backend-mock";
import { studioProfile } from "@/test-support/studio-fixtures";

const A = "user-a";
const B = "user-b";
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The mock holds a draft that matches the fixture, so opening produces no edits of its own. */
function seed(over: Partial<DraftFields> = {}): DraftFields {
  return {
    ...toDraftFields(
      { ...createEmptyAthleteProfile(), slug: "test-athlete", firstName: "Test" },
      createDefaultDesignSettings(),
      { heroPhotoPath: null, profilePhotoPath: null }
    ),
    ...studioToDraft(studioProfile(), () => ["motion", "layout.shade"]).fields,
    ...over,
  } as DraftFields;
}

async function setup(options: { probe?: DesignProbe; studio?: StudioProfile; owner?: string } = {}) {
  const server: MockDraftServer = createMockDraftServer({ [A]: seed(), [B]: seed({ first_name: "Other" }) }, A);
  let now = 0;
  let timers: { at: number; run: () => void; id: number }[] = [];
  let ids = 0;
  const clock = {
    set: (run: () => void, ms: number) => (timers.push({ at: now + ms, run, id: (ids += 1) }), ids),
    clear: (handle: unknown) => void (timers = timers.filter((timer) => timer.id !== handle)),
  };
  async function advance(ms: number) {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.at <= until).sort((x, y) => x.at - y.at || x.id - y.id)[0];
      if (!next) break;
      timers = timers.filter((timer) => timer.id !== next.id);
      now = next.at;
      next.run();
      await settled();
      await settled();
    }
    now = until;
    await settled();
    await settled();
  }

  const opened = await openStudioDraft({
    backend: server.backend,
    ownerUserId: options.owner ?? A,
    studio: options.studio ?? studioProfile(),
    mock: true,
    autosave: { pauseMs: 1000, maxWaitMs: 5000, recheckMs: [0, 500], timers: clock },
    designProbe: options.probe,
  });
  assert.ok(opened.ok, opened.ok ? "" : opened.reason);
  const bridge: StudioDraftBridge = opened.bridge;
  let studio = opened.studio;
  const seen: string[] = [];
  bridge.onStatus((status) => seen.push(`${status.kind}/${status.studioState}`));

  /** What the Studio does: edit its profile, then announce it. */
  const edit = (fn: (profile: StudioProfile) => void) => {
    const next = structuredClone(studio);
    fn(next);
    studio = next;
    bridge.studioChanged(next);
  };
  /** Undo and redo hand back an earlier profile. */
  const restore = (profile: StudioProfile) => {
    studio = structuredClone(profile);
    bridge.studioChanged(studio);
  };
  const row = () => server.rows.get(A)!;
  return { server, bridge, advance, edit, restore, seen, row, current: () => studio };
}

describe("opening", () => {
  test("the draft is laid over the Studio, and nothing is sent for an unchanged one", async () => {
    const t = await setup();
    assert.equal(t.server.saves, 0);
    assert.equal(t.bridge.status().kind, "saved");
    assert.equal(t.bridge.hasUnsavedWork(), false);
  });

  test("no draft, another owner, signed out and unreachable are refused with a reason", async () => {
    const empty = createMockDraftServer({}, A);
    const none = await openStudioDraft({ backend: empty.backend, ownerUserId: A, studio: studioProfile(), mock: true });
    assert.ok(!none.ok && none.reason === "no-draft");
    assert.match(none.status.detail, /cannot create one/);

    const server = createMockDraftServer({ [A]: seed(), [B]: seed() }, B);
    const other = await openStudioDraft({ backend: server.backend, ownerUserId: A, studio: studioProfile() });
    assert.ok(!other.ok && other.reason === "account-changed");
    server.signInAs(null);
    const out = await openStudioDraft({ backend: server.backend, ownerUserId: A, studio: studioProfile() });
    assert.ok(!out.ok && out.reason === "signed-out");
    server.signInAs(A);
    server.fault = "offline";
    const down = await openStudioDraft({ backend: server.backend, ownerUserId: A, studio: studioProfile() });
    assert.ok(!down.ok && down.reason === "unavailable");
    for (const result of [none, other, out, down]) assert.equal(result.status.studioState, "error");
  });
});

describe("rapid edits", () => {
  test("typing is saved once, with the last value, after the pause", async () => {
    const t = await setup();
    for (const bio of ["H", "He", "Hel", "Hell", "Hello"]) {
      t.edit((p) => void (p.data.bio = bio));
      await t.advance(300);
    }
    assert.equal(t.server.saves, 0);
    assert.equal(t.bridge.status().kind, "unsaved");
    assert.equal(t.bridge.status().studioState, "saving");
    await t.advance(1000);
    assert.equal(t.server.saves, 1);
    assert.equal(t.row().fields.bio, "Hello");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("edits made while a save is out follow it, in order, one at a time", async () => {
    const t = await setup();
    const release = t.server.hold();
    t.edit((p) => void (p.data.bio = "one"));
    await t.advance(1000);
    t.edit((p) => void (p.data.city = "Dayton"));
    t.edit((p) => void (p.data.bio = "two"));
    await t.advance(5000);
    assert.equal(t.server.saves, 0, "the first save is still out, and nothing else is sent");
    release();
    await t.advance(10); // the held save lands, and schedules the next
    await t.advance(5000);
    assert.equal(t.row().fields.bio, "two");
    assert.equal(t.row().fields.city, "Dayton");
    assert.equal(t.server.saves, 2);
    assert.equal(t.row().revision, 3);
  });

  test("every Studio field reaches the draft, social links and nested fields included", async () => {
    const t = await setup();
    t.edit((p) => {
      p.data.firstName = "Sam";
      p.data.heightIn = 70;
      p.data.highlightLinks = [{ label: "Film", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }];
      (p.data.social as Record<string, string>).instagram = "@sam";
      p.data.nilOpen = true;
    });
    await t.advance(1000);
    assert.equal(t.row().fields.first_name, "Sam");
    assert.equal(t.row().fields.height_in, 70);
    assert.equal(t.row().fields.social_instagram, "@sam");
    assert.equal(t.row().fields.nil_open, true);
    assert.equal(t.row().fields.highlight_links.length, 1);
    assert.equal(t.bridge.status().kind, "saved");
  });
});

describe("undo and redo", () => {
  test("are ordinary edits: each is saved, and the draft follows the Studio", async () => {
    const t = await setup();
    const start = t.current();
    t.edit((p) => void (p.data.bio = "first"));
    await t.advance(1000);
    const afterFirst = t.current();
    t.edit((p) => void (p.data.bio = "second"));
    await t.advance(1000);
    assert.equal(t.row().fields.bio, "second");

    t.restore(afterFirst); // undo
    await t.advance(1000);
    assert.equal(t.row().fields.bio, "first");
    t.restore(start); // undo again
    await t.advance(1000);
    assert.equal(t.row().fields.bio, "A short story.");
    t.restore(afterFirst); // redo
    await t.advance(1000);
    assert.equal(t.row().fields.bio, "first");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("undoing back to what is stored before the pause sends nothing", async () => {
    const t = await setup();
    const start = t.current();
    t.edit((p) => void (p.data.bio = "typo"));
    t.restore(start);
    await t.advance(5000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("undo while a save is out is not lost", async () => {
    const t = await setup();
    const release = t.server.hold();
    const start = t.current();
    t.edit((p) => void (p.data.bio = "typed"));
    await t.advance(1000);
    t.restore(start);
    release();
    await t.advance(10); // the held save lands, and schedules the next
    await t.advance(5000);
    assert.equal(t.row().fields.bio, "A short story.");
  });
});

describe("unsupported Studio fields are tracked, never silently dropped", () => {
  test("they are listed beside 'saved', and the Studio keeps their values", async () => {
    const t = await setup();
    const status = t.bridge.status();
    assert.equal(status.kind, "saved");
    assert.match(status.text, /with exceptions/);
    for (const name of ["heroPhotoUrl", "jerseyNumber", "stats", "level", "design.motion", "design.layout.shade"]) {
      assert.ok(status.notStored.includes(name), name);
    }
    assert.equal(t.current().data.jerseyNumber, "14");
  });

  test("changing one sends nothing, and is never called stored", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.jerseyNumber = "99"));
    await t.advance(5000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.row().fields.bio, "A short story.");
    assert.ok(t.bridge.status().notStored.includes("jerseyNumber"));
    assert.equal(t.bridge.hasUnsavedWork(), false, "nothing to send, but still said not stored");
  });

  test("an unsupported value is not stored in the browser either", async () => {
    // The bridge's whole surface: no storage API is named in any new source file.
    for (const file of [
      "studio-draft-mapping.ts",
      "studio-draft-bridge.ts",
      "studio-save-status.ts",
    ]) {
      assert.doesNotMatch(readFileSync(`src/lib/${file}`, "utf8"), /localStorage|sessionStorage|indexedDB|document\.cookie/, file);
    }
    for (const file of readdirSync("src/test-support")) {
      if (file === "draft-backend-mock.ts" || file === "studio-fixtures.ts") {
        assert.doesNotMatch(readFileSync(`src/test-support/${file}`, "utf8"), /localStorage|sessionStorage|indexedDB/, file);
      }
    }
  });
});

describe("design: five looks and the v1.2 settings", () => {
  test("every look, with its own palette, type and cover, saves and reads back", async () => {
    for (const look of LOOK_IDS) {
      const t = await setup();
      const options = LOOK_OPTIONS[look];
      t.edit((p) => {
        p.design.look = look;
        p.design.palette = options.palettes[options.palettes.length - 1];
        p.design.type = options.types[options.types.length - 1];
        (p.design.layout as Record<string, unknown>).cover = options.covers[options.covers.length - 1];
      });
      await t.advance(1000);
      const stored = t.row().fields.design_settings as { look: string; palette: string; layout: { cover: string } };
      assert.equal(stored.look, look);
      assert.equal(stored.palette, options.palettes[options.palettes.length - 1]);
      assert.equal(stored.layout.cover, options.covers[options.covers.length - 1]);
      assert.equal(t.bridge.status().kind, "saved", look);
    }
  });

  test("switching look drops a palette the new look lacks, instead of being refused", async () => {
    const t = await setup();
    t.edit((p) => void (p.design.palette = "gold")); // a cinematic palette
    await t.advance(1000);
    t.edit((p) => {
      p.design.look = "portrait";
      p.design.palette = "";
      p.design.type = "";
      (p.design.layout as Record<string, unknown>).cover = "";
    });
    await t.advance(1000);
    assert.equal((t.row().fields.design_settings as { look: string }).look, "portrait");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("on this contract, shade and motion are reported as not stored and nothing is refused", async () => {
    const t = await setup();
    t.edit((p) => {
      (p.design.layout as Record<string, unknown>).shade = false;
      p.design.motion = "calm";
    });
    await t.advance(5000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.bridge.status().kind, "saved");
    assert.ok(t.bridge.status().notStored.includes("design.motion"));
    assert.ok(t.bridge.status().notStored.includes("design.layout.shade"));
    assert.equal(t.current().design.motion, "calm", "the Studio keeps its own value");
  });

  test("if a contract that knows them is claimed but is not there, the change is refused, held and never 'saved'", async () => {
    const t = await setup({ probe: () => [] });
    t.edit((p) => void (p.design.motion = "calm"));
    await t.advance(5000);
    const status = t.bridge.status();
    assert.equal(status.kind, "invalid");
    assert.equal(status.studioState, "error");
    assert.equal(t.server.saves, 0);
    assert.equal(t.current().design.motion, "calm", "what the athlete chose is kept");
  });

  test("a bad design value is refused by name and the rest still saves", async () => {
    const t = await setup();
    t.edit((p) => {
      p.design.accent = "red"; // not a hex colour
      p.data.city = "Dayton";
    });
    await t.advance(5000);
    assert.equal(t.row().fields.city, "Dayton");
    const status = t.bridge.status();
    assert.equal(status.kind, "invalid");
    assert.ok(status.pending.some((name) => name.startsWith("design")));
  });
});

describe("failures never read as saved", () => {
  test("offline: an error that keeps the edit, and a retry that sends it", async () => {
    const t = await setup();
    t.server.fault = "offline";
    t.edit((p) => void (p.data.bio = "kept"));
    await t.advance(1000);
    let status = t.bridge.status();
    assert.equal(status.kind, "offline");
    assert.equal(status.studioState, "error");
    assert.deepEqual(status.pending, ["bio"]);
    assert.equal(t.current().data.bio, "kept");
    assert.ok(t.bridge.hasUnsavedWork());
    await t.advance(60_000);
    assert.equal(t.server.saves, 0, "no automatic retry loop");
    t.server.fault = null;
    status = await t.bridge.retry();
    assert.equal(status.kind, "saved");
    assert.equal(t.row().fields.bio, "kept");
  });

  test("a lost answer is uncertain, is read back, and is not sent again", async () => {
    const t = await setup();
    t.server.fault = "lose-answer";
    t.edit((p) => void (p.data.bio = "maybe"));
    await t.advance(1000);
    assert.equal(t.server.saves, 1);
    await t.advance(5000);
    assert.equal(t.server.saves, 1, "not sent again");
    assert.equal(t.bridge.status().kind, "saved");
    assert.equal(t.row().fields.bio, "maybe");
  });

  test("while the outcome is unknown the Studio never shows saved", async () => {
    const t = await setup();
    t.server.fault = "lose-answer";
    const kinds: string[] = [];
    t.bridge.onStatus((status) => kinds.push(`${status.kind}:${status.studioState}`));
    t.edit((p) => void (p.data.bio = "maybe"));
    await t.advance(1000);
    const uncertain = kinds.filter((entry) => entry.startsWith("checking"));
    assert.ok(uncertain.length > 0);
    assert.ok(uncertain.every((entry) => entry.endsWith(":error")));
    const firstSaved = kinds.findIndex((entry) => entry === "saved:saved");
    const firstChecking = kinds.findIndex((entry) => entry.startsWith("checking"));
    assert.ok(firstSaved === -1 || firstSaved > firstChecking, "saved before the read-back found it");
  });

  test("a lost request is read back as not there, and waits for the athlete", async () => {
    const t = await setup();
    t.server.fault = "lose-request";
    t.edit((p) => void (p.data.bio = "never arrived"));
    await t.advance(10_000);
    const status = t.bridge.status();
    assert.equal(status.kind, "not-confirmed");
    assert.equal(status.studioState, "error");
    assert.equal(t.server.saves, 0);
    assert.deepEqual(status.actions, ["retry"]);
    const after = await t.bridge.retry();
    assert.equal(after.kind, "saved");
    assert.equal(t.row().fields.bio, "never arrived");
  });

  test("a field the database refuses is held and named; the rest saves", async () => {
    const t = await setup();
    t.edit((p) => {
      p.data.bio = "x".repeat(6000);
      p.data.city = "Dayton";
    });
    await t.advance(5000);
    assert.equal(t.row().fields.city, "Dayton");
    assert.equal(t.row().fields.bio, "A short story.");
    const status = t.bridge.status();
    assert.equal(status.kind, "invalid");
    assert.equal(status.studioState, "error");
    assert.ok(status.pending.includes("bio"));
    assert.equal((t.current().data.bio as string).length, 6000, "the typed text is still in the Studio");
    t.edit((p) => void (p.data.bio = "short again"));
    await t.advance(1000);
    assert.equal(t.bridge.status().kind, "saved");
    assert.equal(t.row().fields.bio, "short again");
  });

  test("not invited and revoked block with their own reason", async () => {
    for (const [fault, kind] of [["not-invited", "not-invited"], ["revoked", "not-eligible"]] as const) {
      const t = await setup();
      t.server.fault = fault;
      t.edit((p) => void (p.data.bio = "mine"));
      await t.advance(1000);
      const status = t.bridge.status();
      assert.equal(status.kind, kind, fault);
      assert.equal(status.studioState, "error");
      assert.equal(t.server.saves, 0);
      assert.ok(t.bridge.hasUnsavedWork());
    }
  });
});

describe("stale revisions", () => {
  test("a draft changed in another tab is a conflict, and nothing overwrites it", async () => {
    const t = await setup();
    t.server.changeElsewhere(A, { city: "Elsewhere" });
    t.edit((p) => void (p.data.bio = "mine"));
    await t.advance(1000);
    const status = t.bridge.status();
    assert.equal(status.kind, "conflict");
    assert.equal(status.studioState, "error");
    assert.deepEqual(status.actions, ["resolve-conflict"]);
    assert.equal(t.row().fields.bio, "A short story.");
    t.edit((p) => void (p.data.bio = "mine, longer"));
    await t.advance(60_000);
    assert.equal(t.server.saves, 0, "never writes again until resolved");
    assert.ok(t.bridge.hasUnsavedWork());
  });

  test("keep mine: my fields go over the newer draft, and the other tab's untouched changes come in", async () => {
    const t = await setup();
    t.server.changeElsewhere(A, { city: "Elsewhere", bio: "their bio" });
    t.edit((p) => void (p.data.bio = "my bio"));
    await t.advance(1000);
    assert.equal(t.bridge.status().kind, "conflict");
    const loaded = await t.bridge.resolveConflict("mine");
    assert.ok(loaded);
    assert.equal(loaded.data.city, "Elsewhere", "their change to a field I did not touch is brought in");
    assert.equal(loaded.data.bio, "my bio");
    t.restore(loaded);
    await t.advance(2000);
    assert.equal(t.row().fields.bio, "my bio");
    assert.equal(t.row().fields.city, "Elsewhere", "not overwritten by my stale value");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("use theirs: the newer draft is loaded and my typing is dropped, by choice", async () => {
    const t = await setup();
    t.server.changeElsewhere(A, { bio: "their bio" });
    t.edit((p) => void (p.data.bio = "my bio"));
    await t.advance(1000);
    const loaded = await t.bridge.resolveConflict("theirs");
    assert.ok(loaded);
    assert.equal(loaded.data.bio, "their bio");
    assert.equal(loaded.data.jerseyNumber, "14", "Studio-only fields survive");
    t.restore(loaded);
    await t.advance(5000);
    assert.equal(t.row().fields.bio, "their bio");
    assert.equal(t.server.saves, 0);
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("resolving does nothing when there is no conflict", async () => {
    const t = await setup();
    assert.equal(await t.bridge.resolveConflict("mine"), null);
    assert.equal(await t.bridge.resolveConflict("theirs"), null);
  });
});

describe("accounts", () => {
  test("another account: the Studio is to be covered, nothing is sent, and nothing of the draft is named", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "private edit"));
    t.server.signInAs(B);
    t.bridge.authChanged(B);
    assert.equal(t.bridge.hidden(), true);
    const status = t.bridge.status();
    assert.equal(status.kind, "account-changed");
    assert.deepEqual(status.pending, []);
    assert.deepEqual(status.notStored, []);
    assert.ok(!JSON.stringify(status).includes("private edit"));
    t.edit((p) => void (p.data.bio = "typed into the covered Studio"));
    await t.advance(60_000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.server.rows.get(B)!.fields.bio, "A short story.", "nothing reached the other account");
  });

  test("the owner coming back is verified first, then edits are sent, including ones made while hidden", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "before the switch"));
    t.server.signInAs(B);
    t.bridge.authChanged(B);
    t.edit((p) => void (p.data.city = "made while hidden"));
    await t.bridge.recheck();
    assert.equal(t.bridge.hidden(), true, "still B: not shown again");
    t.server.signInAs(A);
    await t.bridge.recheck();
    assert.equal(t.bridge.hidden(), false);
    await t.advance(2000);
    assert.equal(t.row().fields.bio, "before the switch");
    assert.equal(t.row().fields.city, "made while hidden");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("signed out: hidden, nothing sent, edits kept, and back in sends them", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "kept in memory"));
    t.server.signInAs(null);
    t.bridge.authChanged(null);
    assert.equal(t.bridge.hidden(), true);
    assert.equal(t.bridge.status().kind, "signed-out");
    assert.equal(t.bridge.status().studioState, "error");
    await t.advance(60_000);
    assert.equal(t.server.saves, 0);
    assert.ok(t.bridge.hasUnsavedWork());
    t.server.signInAs(A);
    t.bridge.authChanged(A);
    await t.advance(2000);
    assert.equal(t.row().fields.bio, "kept in memory");
  });

  test("a switch found only by a save hides the Studio and sends nothing to the other account", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "private"));
    t.server.signInAs(B); // no report reaches the bridge
    await t.advance(5000);
    assert.equal(t.bridge.hidden(), true);
    assert.equal(t.server.saves, 0);
    assert.equal(t.server.rows.get(B)!.fields.bio, "A short story.");
  });

  test("a save held across a switch lands on the owner's draft only", async () => {
    const t = await setup();
    const release = t.server.hold();
    t.edit((p) => void (p.data.bio = "mine"));
    await t.advance(1000);
    t.server.signInAs(B);
    t.bridge.authChanged(B);
    release();
    await t.advance(10); // the held save lands, and schedules the next
    await t.advance(10_000);
    assert.equal(t.server.rows.get(B)!.fields.bio, "A short story.");
    assert.ok(t.server.rows.get(B)!.revision === 1);
  });
});

describe("one active draft, and cleanup", () => {
  test("after dispose nothing is sent and nothing is reported", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "unsent"));
    const before = t.seen.length;
    t.bridge.dispose();
    t.edit((p) => void (p.data.bio = "after"));
    await t.advance(60_000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.seen.length, before);
    assert.equal(t.bridge.hasUnsavedWork(), false);
  });

  test("a second bridge for the same account sees a conflict instead of overwriting", async () => {
    const first = await setup();
    const second = await openStudioDraft({
      backend: first.server.backend,
      ownerUserId: A,
      studio: studioProfile(),
      mock: true,
      autosave: { pauseMs: 10, maxWaitMs: 50, recheckMs: [] },
    });
    assert.ok(second.ok);
    first.edit((p) => void (p.data.bio = "first"));
    await first.advance(1000);
    const other = structuredClone(second.studio);
    other.data.bio = "second";
    second.bridge.studioChanged(other);
    await second.bridge.flush();
    assert.equal(second.bridge.status().kind, "conflict");
    assert.equal(first.row().fields.bio, "first");
    second.bridge.dispose();
  });

  test("status labels always say mock when the backend is one", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.bio = "x"));
    await t.advance(1000);
    const status = t.bridge.status();
    assert.equal(status.mock, true);
    assert.equal(status.confirmed, false);
    assert.match(status.text, /mock/);
    const loaded = draftToStudio(t.row().fields, studioProfile());
    assert.equal(loaded.data.bio, "x");
  });
});

describe("film links in the Studio", () => {
  const SEASON = { label: "Season", url: "https://www.hudl.com/video/1" };

  test("a link with a poster and a focus point saves as label and url, and the Studio keeps the rest", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ ...SEASON, poster: "idb:abc", x: 0.3, y: 0.7 }]));
    await t.advance(1000);
    assert.deepEqual(t.row().fields.highlight_links, [SEASON]);
    assert.deepEqual(t.current().data.highlightLinks, [{ ...SEASON, poster: "idb:abc", x: 0.3, y: 0.7 }]);
    const status = t.bridge.status();
    assert.equal(status.kind, "saved");
    assert.deepEqual(status.issues, []);
    assert.ok(status.notStored.includes("highlightLinks.poster"));
    assert.ok(status.notStored.includes("highlightLinks.x"));
  });

  test("changing only a poster or a focus point sends nothing, and is not called stored", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ ...SEASON }]));
    await t.advance(1000);
    const saves = t.server.saves;
    t.edit((p) => void ((p.data.highlightLinks as Record<string, unknown>[])[0].poster = "idb:new"));
    t.edit((p) => void ((p.data.highlightLinks as Record<string, unknown>[])[0].x = 0.9));
    await t.advance(10_000);
    assert.equal(t.server.saves, saves);
    assert.ok(t.bridge.status().notStored.includes("highlightLinks.poster"));
    assert.equal((t.current().data.highlightLinks as { poster: string }[])[0].poster, "idb:new");
  });

  test("empty addresses are not a problem: blank rows save, and are never called refused", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ label: "Junior season", url: "" }, { label: "", url: "" }]));
    await t.advance(1000);
    assert.deepEqual(t.row().fields.highlight_links, [{ label: "Junior season", url: "" }, { label: "", url: "" }]);
    const status = t.bridge.status();
    assert.equal(status.kind, "saved");
    assert.deepEqual(status.issues, []);
  });

  test("a padded address saves trimmed, and the Studio keeps what was typed", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ label: "A", url: "  https://vimeo.com/1  " }]));
    await t.advance(1000);
    assert.deepEqual(t.row().fields.highlight_links, [{ label: "A", url: "https://vimeo.com/1" }]);
    assert.equal((t.current().data.highlightLinks as { url: string }[])[0].url, "  https://vimeo.com/1  ");
    assert.equal(t.bridge.status().kind, "saved");
  });

  test("each kind of bad address is refused by name before saving, and the rest of the page still saves", async () => {
    const bad = {
      "http://example.com/v": /Use https:\/\//,
      "www.hudl.com/video/1": /starting with https:\/\//,
      "javascript:alert(1)": /Only https:\/\/ links/,
      "https://192.168.0.1/x": /not a number address/,
      "https://example.com/my video": /space or a hidden character/,
      "https://user:pw@example.com/x": /Remove the login/,
    };
    for (const [url, message] of Object.entries(bad)) {
      const t = await setup();
      t.edit((p) => {
        p.data.highlightLinks = [{ label: "Season", url: "https://www.hudl.com/video/1" }, { label: "Odd one", url }];
        p.data.city = "Dayton";
      });
      await t.advance(5000);
      const status = t.bridge.status();
      assert.equal(status.kind, "invalid", url);
      assert.equal(status.studioState, "error", url);
      assert.match(status.issues[0], message, url);
      assert.match(status.issues[0], /^Video 2 "Odd one": /);
      assert.equal(t.row().fields.city, "Dayton", "the rest of the page still saves");
      assert.deepEqual(t.row().fields.highlight_links, [], "the film list is held back whole, and said to be");
      assert.equal((t.current().data.highlightLinks as { url: string }[])[1].url, url, "what was typed is kept");
      assert.ok(t.bridge.hasUnsavedWork());
    }
  });

  test("fixing the address saves the whole list", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ label: "A", url: "http://example.com/v" }]));
    await t.advance(5000);
    assert.equal(t.bridge.status().kind, "invalid");
    t.edit((p) => void ((p.data.highlightLinks as { url: string }[])[0].url = "https://example.com/v"));
    await t.advance(1000);
    assert.equal(t.bridge.status().kind, "saved");
    assert.deepEqual(t.row().fields.highlight_links, [{ label: "A", url: "https://example.com/v" }]);
  });

  test("a problem is never shown as saved even when everything else is stored", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ label: "A", url: "ftp://example.com/v" }]));
    const kinds: string[] = [];
    t.bridge.onStatus((status) => kinds.push(`${status.kind}:${status.studioState}`));
    t.edit((p) => void (p.data.bio = "changed"));
    await t.advance(5000);
    assert.ok(kinds.length > 0);
    assert.ok(kinds.every((entry) => !entry.startsWith("saved")), kinds.join());
  });

  test("a draft loaded again keeps the Studio's posters", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.highlightLinks = [{ ...SEASON, poster: "idb:abc", x: 0.3, y: 0.7 }]));
    await t.advance(1000);
    t.server.changeElsewhere(A, { city: "Elsewhere" });
    t.edit((p) => void (p.data.bio = "mine"));
    await t.advance(1000);
    assert.equal(t.bridge.status().kind, "conflict");
    const loaded = await t.bridge.resolveConflict("theirs");
    assert.ok(loaded);
    assert.deepEqual(loaded.data.highlightLinks, [{ ...SEASON, poster: "idb:abc", x: 0.3, y: 0.7 }]);
  });
});

describe("the committed recruiting status", () => {
  test("is held in the Studio, never sent, and said not to be saved", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.recruitingStatus = "committed"));
    t.edit((p) => void (p.data.committedTo = "Ohio State"));
    await t.advance(10_000);
    assert.equal(t.server.saves, 0);
    assert.equal(t.row().fields.recruiting_status, "undecided");
    const status = t.bridge.status();
    assert.equal(status.kind, "saved");
    assert.match(status.text, /with exceptions/);
    assert.ok(status.notStored.includes("recruitingStatus (committed)"));
    assert.match(status.detail, /"committed" cannot be saved yet/);
    assert.equal(t.current().data.recruitingStatus, "committed");
    assert.equal(t.current().data.committedTo, "Ohio State");
    assert.equal(status.confirmed, false);
  });

  test("it is not an error, and it does not block the rest of the page", async () => {
    const t = await setup();
    t.edit((p) => {
      p.data.recruitingStatus = "committed";
      p.data.city = "Dayton";
    });
    await t.advance(5000);
    assert.equal(t.row().fields.city, "Dayton");
    assert.equal(t.bridge.status().studioState, "saved");
    assert.deepEqual(t.bridge.status().issues, []);
  });

  test("choosing another status saves it, and the note goes", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.recruitingStatus = "committed"));
    await t.advance(5000);
    t.edit((p) => void (p.data.recruitingStatus = "open"));
    await t.advance(1000);
    assert.equal(t.row().fields.recruiting_status, "open");
    assert.ok(!t.bridge.status().notStored.some((name) => name.startsWith("recruitingStatus")));
  });

  test("a newer draft chosen after a conflict does not take it away", async () => {
    const t = await setup();
    t.edit((p) => void (p.data.recruitingStatus = "committed"));
    t.server.changeElsewhere(A, { city: "Elsewhere" });
    t.edit((p) => void (p.data.bio = "mine"));
    await t.advance(1000);
    const loaded = await t.bridge.resolveConflict("theirs");
    assert.ok(loaded);
    assert.equal(loaded.data.recruitingStatus, "committed");
    assert.equal(loaded.data.city, "Elsewhere");
  });
});

describe("no unsupported field is ever marked saved", () => {
  const changes: [string, (p: StudioProfile) => void][] = [
    ["jerseyNumber", (p) => void (p.data.jerseyNumber = "99")],
    ["tagline", (p) => void (p.data.tagline = "A new headline")],
    ["stats", (p) => void (p.data.stats = [{ label: "Yards", value: "900", context: "2026" }])],
    ["gpa", (p) => void (p.data.gpa = "3.9")],
    ["nilOffers", (p) => void (p.data.nilOffers = ["Camps and clinics"])],
    ["milestones", (p) => void (p.data.milestones = [{ year: "2026", title: "All-conference", detail: "" }])],
    ["heroPhotoUrl", (p) => void (p.data.heroPhotoUrl = "idb:new-photo")],
    ["design.motion", (p) => void (p.design.motion = "calm")],
    ["design.layout.shade", (p) => void ((p.design.layout as Record<string, unknown>).shade = false)],
    ["recruitingStatus (committed)", (p) => void (p.data.recruitingStatus = "committed")],
  ];

  for (const [name, change] of changes) {
    test(`${name}: nothing is sent, the server copy is unchanged, and the status names it`, async () => {
      const t = await setup();
      const before = structuredClone(t.row().fields);
      t.edit(change);
      await t.advance(10_000);
      assert.equal(t.server.saves, 0, "nothing was sent");
      assert.deepEqual(t.row().fields, before, "the server copy is unchanged");
      const status = t.bridge.status();
      assert.ok(status.notStored.includes(name), `${name} is not named in: ${status.notStored.join(", ")}`);
      assert.match(status.text, /with exceptions/);
      assert.equal(status.confirmed, false);
      assert.equal(t.bridge.hasUnsavedWork(), false, "nothing waits to be sent, and it is still said not stored");
    });
  }

  test("what the Studio holds for each stays in the Studio", async () => {
    const t = await setup();
    for (const [, change] of changes) t.edit(change);
    await t.advance(10_000);
    assert.equal(t.current().data.jerseyNumber, "99");
    assert.equal(t.current().data.recruitingStatus, "committed");
    assert.equal(t.current().design.motion, "calm");
    assert.equal(t.server.saves, 0);
  });
});
