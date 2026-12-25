import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import {
  toAthleteProfileRow,
  toAthleteProfileUpdateRow,
  toOwnerAthleteProfileRecord,
  toPublicAthleteProfileRecord,
  type AthleteProfileRow,
} from "@/lib/db-mappers";
import { createDefaultDesignSettings, type DesignSettings } from "@/lib/design-settings";
import {
  applyDesignSettingsPatch,
  toDesignSettingsUpdate,
  type DesignSettingsColumn,
} from "@/lib/design-settings-persistence";

const CUSTOMIZED: DesignSettings = {
  look: "editorial",
  palette: "clay",
  accent: "#4A63E8",
  type: "warm",
  photo: "mono",
  layout: { cover: "stacked", stats: "ledger", gallery: "folio", film: "reel", mirror: true, shade: false },
  order: ["story", "film", "stats", "results", "custom", "milestones", "gallery", "nil", "details"],
  hidden: ["nil"],
  intro: false,
  motion: "calm",
};

function accept(patch: unknown, current: DesignSettings = CUSTOMIZED): DesignSettings {
  const result = applyDesignSettingsPatch(current, patch);
  assert.ok(result.ok, `expected acceptance, got ${JSON.stringify(result)}`);
  return result.value;
}

function rejections(patch: unknown, current: DesignSettings = CUSTOMIZED): string[] {
  const result = applyDesignSettingsPatch(current, patch);
  assert.ok(!result.ok, "expected rejection");
  return result.violations.map((v) => `${v.path}:${v.code}`).sort();
}

function buildRow(extra: DesignSettingsColumn = {}): AthleteProfileRow & DesignSettingsColumn {
  return {
    ...toAthleteProfileRow(
      { ...createEmptyAthleteProfile(), slug: "test-athlete", firstName: "Test" },
      "owner-1"
    ),
    id: "row-1",
    hero_photo_path: null,
    profile_photo_path: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

describe("partial updates keep what the athlete did not change", () => {
  test("an empty patch changes nothing", () => {
    assert.deepEqual(accept({}), CUSTOMIZED);
  });

  test("one top-level field changes alone", () => {
    assert.deepEqual(accept({ intro: true }), { ...CUSTOMIZED, intro: true });
  });

  test("one layout field changes alone", () => {
    assert.deepEqual(accept({ layout: { mirror: false } }), {
      ...CUSTOMIZED,
      layout: { ...CUSTOMIZED.layout, mirror: false },
    });
  });

  test("explicit undefined is not a reset", () => {
    assert.deepEqual(
      accept({ look: undefined, palette: undefined, layout: { cover: undefined } }),
      CUSTOMIZED
    );
    assert.deepEqual(accept({ layout: undefined, order: undefined }), CUSTOMIZED);
  });

  test("inherited keys are not changes", () => {
    const patch = Object.assign(Object.create({ look: "cinematic", accent: "#000000" }), {
      intro: true,
    });
    assert.deepEqual(accept(patch), { ...CUSTOMIZED, intro: true });
  });

  test("a palette is validated against the current look, not the default look", () => {
    assert.equal(accept({ palette: "pitch" }).palette, "pitch");
    assert.deepEqual(rejections({ palette: "night" }), ["palette:unknown-palette"]);
  });

  test("order: null returns to the look's order; lists replace whole", () => {
    assert.equal(accept({ order: null }).order, null);
    assert.deepEqual(accept({ hidden: ["stats"] }).hidden, ["stats"]);
  });
});

describe("changing look", () => {
  test("choices the new look does not offer become its defaults; the rest survive", () => {
    const next = accept({ look: "cinematic" });
    assert.equal(next.look, "cinematic");
    assert.equal(next.palette, "");
    assert.equal(next.type, "");
    assert.equal(next.layout.cover, "");
    assert.equal(next.accent, CUSTOMIZED.accent);
    assert.equal(next.photo, CUSTOMIZED.photo);
    assert.equal(next.layout.stats, CUSTOMIZED.layout.stats);
    assert.deepEqual(next.order, CUSTOMIZED.order);
  });

  test("a choice both looks offer is kept", () => {
    const next = accept({ look: "portrait" }, { ...CUSTOMIZED, look: "cinematic", palette: "", type: "", layout: { ...CUSTOMIZED.layout, cover: "center" } });
    assert.equal(next.layout.cover, "center");
  });

  test("a choice supplied with the new look is validated, never silently blanked", () => {
    assert.deepEqual(rejections({ look: "cinematic", palette: "clay" }), ["palette:unknown-palette"]);
    assert.deepEqual(rejections({ look: "cinematic", layout: { cover: "stacked" } }), [
      "layout.cover:unknown-cover",
    ]);
  });

  test("an unknown look is rejected", () => {
    assert.deepEqual(rejections({ look: "brutalist" }), ["look:unknown-look"]);
  });
});

describe("invalid input is rejected", () => {
  test("a patch that is not an object", () => {
    for (const patch of [null, undefined, "editorial", 1, []]) {
      assert.deepEqual(rejections(patch), [":not-an-object"]);
    }
  });

  test("unknown keys, including a literal __proto__", () => {
    assert.deepEqual(rejections({ customCss: "body{}" }), ["customCss:unknown-key"]);
    assert.deepEqual(rejections({ layout: { hero: "x" } }), ["layout.hero:unknown-key"]);
    assert.deepEqual(rejections(JSON.parse('{"__proto__":{"polluted":true}}')), [
      "__proto__:unknown-key",
    ]);
    assert.deepEqual(rejections(JSON.parse('{"layout":{"__proto__":{}}}')), [
      "layout.__proto__:unknown-key",
    ]);
  });

  test("a misspelled key is rejected even when its value is undefined", () => {
    assert.deepEqual(rejections({ pallete: undefined }), ["pallete:unknown-key"]);
    assert.deepEqual(rejections({ layout: { miror: undefined } }), ["layout.miror:unknown-key"]);
  });

  test("a malformed value or layout", () => {
    assert.deepEqual(rejections({ accent: "url(x)" }), ["accent:malformed-accent"]);
    assert.deepEqual(rejections({ layout: null }), ["layout:not-an-object"]);
    assert.deepEqual(rejections({ layout: "wide" }), ["layout:not-an-object"]);
    assert.deepEqual(rejections({ hidden: null }), ["hidden:not-an-array"]);
  });
});

describe("write columns", () => {
  test("no design change omits the column, so the stored value is preserved", () => {
    assert.deepEqual(toDesignSettingsUpdate(CUSTOMIZED, undefined), { ok: true, columns: {} });
  });

  test("a rejected change produces no columns", () => {
    const result = toDesignSettingsUpdate(CUSTOMIZED, { accent: "red" });
    assert.equal(result.ok, false);
    assert.equal("columns" in result, false);
  });

  test("a change merges onto the stored value", () => {
    assert.deepEqual(toDesignSettingsUpdate(CUSTOMIZED, { photo: "duotone" }), {
      ok: true,
      columns: { design_settings: { ...CUSTOMIZED, photo: "duotone" } },
    });
  });

  test("a missing or corrupt stored value merges onto the defaults", () => {
    for (const stored of [undefined, null, "junk", []]) {
      assert.deepEqual(toDesignSettingsUpdate(stored, { intro: false }), {
        ok: true,
        columns: { design_settings: { ...createDefaultDesignSettings(), intro: false } },
      });
    }
  });
});

describe("loading the owner record", () => {
  test("a row without the column, or with null, gets the defaults", () => {
    for (const row of [buildRow(), buildRow({ design_settings: null })]) {
      assert.deepEqual(toOwnerAthleteProfileRecord(row).designSettings, createDefaultDesignSettings());
    }
  });

  test("a stored value is normalized on the way in", () => {
    const record = toOwnerAthleteProfileRecord(
      buildRow({ design_settings: { look: "editorial", palette: "clay", accent: "url(x)" } })
    );
    assert.deepEqual(record.designSettings, {
      ...createDefaultDesignSettings(),
      look: "editorial",
      palette: "clay",
    });
  });
});

describe("design settings stay private", () => {
  test("the public record never carries them, even if a row does", () => {
    const record = toPublicAthleteProfileRecord(buildRow({ design_settings: CUSTOMIZED }));
    assert.deepEqual(Object.keys(record).sort(), [
      "heroPhotoPath",
      "isPublished",
      "ownerUserId",
      "profile",
      "scope",
    ]);
    assert.equal("designSettings" in record.profile, false);
  });

  test("today's create and update rows do not write the column", () => {
    const profile = createEmptyAthleteProfile();
    assert.equal("design_settings" in toAthleteProfileRow(profile, "owner-1"), false);
    assert.equal("design_settings" in toAthleteProfileUpdateRow(profile, true), false);
  });
});
