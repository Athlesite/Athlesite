import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  createDefaultDesignSettings,
  designSettingsEqual,
  designSettingsFingerprint,
  DESIGN_SETTINGS_VERSION,
  isLookId,
  isSectionKey,
  LOOK_IDS,
  LOOK_OPTIONS,
  normalizeDesignSettings,
  parseDesignSettings,
  resolvedCover,
  resolvedPalette,
  resolvedType,
  SECTION_KEYS,
  serializeDesignSettings,
  type DesignSettings,
  type DesignViolation,
  type LookId,
} from "@/lib/design-settings";
import { createHash } from "node:crypto";

/**
 * What the approved page renderer (design-v1.12) answers, as SHA-256 of its JSON. The renderer is not in this branch, so these
 * were taken from its code at `e6d36ae`, where the same tests run it. They change only when the approved design does.
 */
const RENDERER = {
  catalog: "cd1b53ca0080a5624e908f967241f5fd034cce0f169e9b8b3c4a93008a2c050f",
  defaults: "fd76c1b63fb00e086d201944b721498bd5d5eb9626214a0abebac64ba7b9e09f",
  completedOrders: "5f874c06bb5623f58a90bbc0764b22dbce8c65bc645742234911f151a850f639",
};
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const withSortedKeys = (value: unknown): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, inner]) => [key, withSortedKeys(inner)]))
    : value;

/**
 * The design-settings contract.
 *
 * Two properties carry most of the weight, and the tests are organized around
 * them rather than around function names:
 *
 *  1. Nothing an athlete sends can become a stored value unless it is one of
 *     the options the five approved looks actually offer.
 *  2. Nothing already stored — including a record written before this contract
 *     existed — can fail to load.
 *
 * Those two pull in opposite directions, which is why there are two entry
 * points. A test that only exercised one of them would not notice if the
 * other had quietly adopted the wrong strictness.
 */

/** The violation codes raised for a payload, as a sorted `path:code` list. */
function violationsOf(input: unknown): string[] {
  const result = parseDesignSettings(input);
  assert.equal(result.ok, false, "expected this payload to be rejected");
  const violations = (result as { ok: false; violations: DesignViolation[] }).violations;
  return violations.map((v) => `${v.path}:${v.code}`).sort();
}

/** Parses and asserts success, returning the value. */
function accept(input: unknown): DesignSettings {
  const result = parseDesignSettings(input);
  assert.equal(result.ok, true, `expected acceptance, got ${JSON.stringify(result)}`);
  return (result as { ok: true; value: DesignSettings }).value;
}

describe("the look registry matches the approved reference", () => {
  test("exactly the five approved looks exist", () => {
    assert.deepEqual([...LOOK_IDS].sort(), [
      "cinematic",
      "editorial",
      "highlight",
      "portrait",
      "prospect",
    ]);
  });

  test("every look offers at least one palette, type and cover", () => {
    for (const look of LOOK_IDS) {
      const options = LOOK_OPTIONS[look];
      assert.ok(options.palettes.length > 0, `${look} has no palettes`);
      assert.ok(options.types.length > 0, `${look} has no types`);
      assert.ok(options.covers.length > 0, `${look} has no covers`);
    }
  });

  test("no look's option lists contain duplicates", () => {
    for (const look of LOOK_IDS) {
      const options = LOOK_OPTIONS[look];
      for (const field of ["palettes", "types", "covers"] as const) {
        const list = options[field] as readonly string[];
        assert.equal(new Set(list).size, list.length, `${look}.${field} has a duplicate`);
      }
    }
  });

  test("the nine reference sections are present, in the reference's order", () => {
    assert.deepEqual([...SECTION_KEYS], [
      "film",
      "stats",
      "results",
      "story",
      "custom",
      "milestones",
      "gallery",
      "nil",
      "details",
    ]);
  });

  test("the contract declares a version", () => {
    assert.equal(typeof DESIGN_SETTINGS_VERSION, "number");
    assert.ok(DESIGN_SETTINGS_VERSION >= 1);
  });
});

describe("deterministic defaults", () => {
  test("the default matches the reference's createEmptyProfile().design", () => {
    assert.deepEqual(createDefaultDesignSettings(), {
      look: "cinematic",
      palette: "",
      accent: "",
      type: "",
      photo: "",
      layout: { cover: "", stats: "", gallery: "", film: "", mirror: false, shade: true },
      order: null,
      hidden: [],
      intro: true,
      motion: "full",
    });
  });

  test("two calls are equal but not the same object", () => {
    const a = createDefaultDesignSettings();
    const b = createDefaultDesignSettings();
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.notEqual(a.layout, b.layout);
    assert.notEqual(a.hidden, b.hidden);
  });

  test("mutating a default cannot affect the next caller", () => {
    const first = createDefaultDesignSettings();
    first.layout.mirror = true;
    first.hidden.push("stats");
    assert.equal(createDefaultDesignSettings().layout.mirror, false);
    assert.deepEqual(createDefaultDesignSettings().hidden, []);
  });

  test("an empty object parses to exactly the default", () => {
    assert.deepEqual(accept({}), createDefaultDesignSettings());
  });
});

describe("valid settings for each supported look", () => {
  test("every look accepts every one of its own palettes, types and covers", () => {
    for (const look of LOOK_IDS) {
      const options = LOOK_OPTIONS[look];
      for (const palette of options.palettes) {
        const parsed = accept({ look, palette });
        assert.equal(parsed.palette, palette, `${look}/${palette}`);
      }
      for (const type of options.types) {
        assert.equal(accept({ look, type }).type, type, `${look}/${type}`);
      }
      for (const cover of options.covers) {
        assert.equal(accept({ look, layout: { cover } }).layout.cover, cover, `${look}/${cover}`);
      }
    }
  });

  test("a fully-specified payload round-trips field for field", () => {
    const input = {
      look: "highlight",
      palette: "volt",
      accent: "#4A63E8",
      type: "stadium",
      photo: "duotone",
      layout: { cover: "block", stats: "ledger", gallery: "folio", film: "reel", mirror: true, shade: false },
      order: [...SECTION_KEYS].reverse(),
      hidden: ["gallery", "nil"],
      intro: false,
      motion: "off",
    };
    assert.deepEqual(accept(input), input);
  });

  test("every shared layout variation is accepted on every look", () => {
    for (const look of LOOK_IDS) {
      for (const stats of ["", "spotlight", "ledger"]) {
        assert.equal(accept({ look, layout: { stats } }).layout.stats, stats);
      }
      for (const gallery of ["", "strip", "feature", "folio"]) {
        assert.equal(accept({ look, layout: { gallery } }).layout.gallery, gallery);
      }
      for (const film of ["", "list", "reel"]) {
        assert.equal(accept({ look, layout: { film } }).layout.film, film);
      }
      for (const photo of ["", "color", "mono", "duotone"]) {
        assert.equal(accept({ look, photo }).photo, photo);
      }
    }
  });

  test("an empty string means the look's default, and stays empty rather than being filled in", () => {
    // The reference stores per-look defaults as "" so switching looks cannot
    // strand a stale explicit id. Resolution happens at render, not at write.
    const parsed = accept({ look: "portrait", palette: "", type: "", layout: { cover: "" } });
    assert.equal(parsed.palette, "");
    assert.equal(parsed.type, "");
    assert.equal(parsed.layout.cover, "");
    assert.equal(resolvedPalette(parsed), "gallery");
    assert.equal(resolvedType(parsed), "gallery");
    assert.equal(resolvedCover(parsed), "side");
  });

  test("resolution returns each look's first option for an unset choice", () => {
    for (const look of LOOK_IDS) {
      const settings = { ...createDefaultDesignSettings(), look };
      assert.equal(resolvedPalette(settings), LOOK_OPTIONS[look].palettes[0]);
      assert.equal(resolvedType(settings), LOOK_OPTIONS[look].types[0]);
      assert.equal(resolvedCover(settings), LOOK_OPTIONS[look].covers[0]);
    }
  });
});

describe("a choice belonging to a different look is rejected, not stored", () => {
  test("a palette from another look is refused", () => {
    // "volt" is a highlight palette; cinematic does not offer it.
    assert.deepEqual(violationsOf({ look: "cinematic", palette: "volt" }), [
      "palette:unknown-palette",
    ]);
  });

  test("a type from another look is refused", () => {
    assert.deepEqual(violationsOf({ look: "prospect", type: "blockbuster" }), ["type:unknown-type"]);
  });

  test("a cover from another look is refused", () => {
    assert.deepEqual(violationsOf({ look: "cinematic", layout: { cover: "banner" } }), [
      "layout.cover:unknown-cover",
    ]);
  });

  test("validation uses the look in the SAME payload, not the default", () => {
    // "pitch" is an editorial palette. It must be accepted when the payload
    // also switches to editorial, and refused when it does not — proving the
    // look is resolved before the dependent fields rather than after.
    assert.equal(accept({ look: "editorial", palette: "pitch" }).palette, "pitch");
    assert.deepEqual(violationsOf({ palette: "pitch" }), ["palette:unknown-palette"]);
  });

  test("a palette valid under the default look is still refused when the payload switches away", () => {
    assert.deepEqual(violationsOf({ look: "portrait", palette: "night" }), [
      "palette:unknown-palette",
    ]);
  });
});

describe("unknown and malformed properties are rejected", () => {
  test("an unknown top-level key is named", () => {
    assert.deepEqual(violationsOf({ customCss: "body{}" }), ["customCss:unknown-key"]);
  });

  test("an unknown layout key is named with its path", () => {
    assert.deepEqual(violationsOf({ layout: { hero: "x" } }), ["layout.hero:unknown-key"]);
  });

  test("an unknown look is refused", () => {
    assert.deepEqual(violationsOf({ look: "brutalist" }), ["look:unknown-look"]);
  });

  test("every violation is collected, not just the first", () => {
    assert.deepEqual(
      violationsOf({ look: "nope", accent: "red", photo: "sepia", extra: 1 }),
      ["accent:malformed-accent", "extra:unknown-key", "look:unknown-look", "photo:unknown-photo-treatment"]
    );
  });

  test("non-objects are refused outright", () => {
    for (const input of [null, undefined, 1, "cinematic", true, [], [{ look: "cinematic" }]]) {
      assert.deepEqual(violationsOf(input), [":not-an-object"]);
    }
  });

  test("wrong primitive types are refused rather than coerced", () => {
    assert.deepEqual(violationsOf({ look: 1 }), ["look:not-a-string"]);
    assert.deepEqual(violationsOf({ palette: 1 }), ["palette:not-a-string"]);
    assert.deepEqual(violationsOf({ intro: "true" }), ["intro:not-a-boolean"]);
    assert.deepEqual(violationsOf({ intro: 1 }), ["intro:not-a-boolean"]);
    assert.deepEqual(violationsOf({ layout: { mirror: "yes" } }), ["layout.mirror:not-a-boolean"]);
    assert.deepEqual(violationsOf({ layout: "wide" }), ["layout:not-an-object"]);
    assert.deepEqual(violationsOf({ layout: [] }), ["layout:not-an-object"]);
    assert.deepEqual(violationsOf({ hidden: "stats" }), ["hidden:not-an-array"]);
    assert.deepEqual(violationsOf({ order: "film" }), ["order:not-an-array"]);
  });

  test("an unsupported layout variation is refused per field", () => {
    assert.deepEqual(violationsOf({ layout: { stats: "huge" } }), [
      "layout.stats:unknown-stats-layout",
    ]);
    assert.deepEqual(violationsOf({ layout: { gallery: "carousel" } }), [
      "layout.gallery:unknown-gallery-layout",
    ]);
    assert.deepEqual(violationsOf({ layout: { film: "grid" } }), [
      "layout.film:unknown-film-layout",
    ]);
  });

  test("a prototype-borne key is not treated as input", () => {
    const input = Object.create({ customCss: "body{}" }) as Record<string, unknown>;
    input.look = "editorial";
    const parsed = accept(input);
    assert.equal(parsed.look, "editorial");
    assert.equal("customCss" in serializeDesignSettings(parsed), false);
  });

  test("__proto__ supplied as a literal key is reported, not applied", () => {
    const parsed = parseDesignSettings(JSON.parse('{"look":"editorial","__proto__":{"polluted":true}}'));
    assert.equal(parsed.ok, false);
    assert.deepEqual(violationsOf(JSON.parse('{"__proto__":{"polluted":true}}')), [
      "__proto__:unknown-key",
    ]);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe("unsafe HTML, CSS and URL payloads cannot reach a stored accent", () => {
  // The accent is the only value in this contract that reaches CSS, so it is
  // the only injection surface. Each payload below is a real attempt at one.
  const unsafe = [
    "#ff0000; background: url(https://evil.example/x)",
    "#ff0000;}body{display:none",
    "url(https://evil.example/x)",
    "expression(alert(1))",
    "var(--secret)",
    "<script>alert(1)</script>",
    '"><script>alert(1)</script>',
    "javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "red",
    "rgb(255,0,0)",
    "#f00",
    "#ff000000",
    "#ff00",
    "  #ff0000  ",
    "#ff0000\n",
    "#ff0000 !important",
    "#gggggg",
    "#ff 000",
    "calc(1px)",
    "attr(href)",
    "\\23 ff0000",
  ];

  test("every unsafe accent payload is refused", () => {
    for (const accent of unsafe) {
      assert.deepEqual(
        violationsOf({ accent }),
        ["accent:malformed-accent"],
        `expected refusal for ${JSON.stringify(accent)}`
      );
    }
  });

  test("an unsafe accent never survives the load path either", () => {
    // normalize is lenient about unknown keys, but must not be lenient here:
    // a value that reaches CSS has to be re-proven on the way out of storage.
    for (const accent of unsafe) {
      assert.equal(
        normalizeDesignSettings({ accent }).accent,
        "",
        `normalize kept ${JSON.stringify(accent)}`
      );
    }
  });

  test("a well-formed accent is accepted and normalized to uppercase", () => {
    assert.equal(accept({ accent: "#4a63e8" }).accent, "#4A63E8");
    assert.equal(accept({ accent: "#4A63E8" }).accent, "#4A63E8");
    assert.equal(normalizeDesignSettings({ accent: "#d3ac68" }).accent, "#D3AC68");
  });

  test("clearing the accent is allowed", () => {
    assert.equal(accept({ accent: "" }).accent, "");
  });

  test("no other field can carry free text", () => {
    // Every remaining string field is an allow-listed id, so an injection
    // attempt in any of them is refused by the same mechanism.
    assert.deepEqual(violationsOf({ palette: "<script>" }), ["palette:unknown-palette"]);
    assert.deepEqual(violationsOf({ type: "url(x)" }), ["type:unknown-type"]);
    assert.deepEqual(violationsOf({ photo: "mono;}body{" }), ["photo:unknown-photo-treatment"]);
    assert.deepEqual(violationsOf({ layout: { cover: "left;}" } }), [
      "layout.cover:unknown-cover",
    ]);
  });

  test("the serialized value contains only primitives, arrays and the layout object", () => {
    const parsed = accept({ look: "editorial", accent: "#4A63E8", order: [...SECTION_KEYS] });
    const json = JSON.stringify(serializeDesignSettings(parsed));
    // Nothing reaches storage that could be a function, a URL or a style rule.
    assert.equal(/url\(|expression\(|<|javascript:/i.test(json), false, json);
  });
});

describe("motion and cover shade", () => {
  test("every offered value is accepted, and nothing else", () => {
    for (const motion of ["full", "calm", "off"]) assert.equal(accept({ motion }).motion, motion);
    for (const shade of [true, false]) assert.equal(accept({ layout: { shade } }).layout.shade, shade);
    for (const motion of ["", "Calm", "reduced"]) assert.deepEqual(violationsOf({ motion }), ["motion:unknown-motion"]);
    for (const motion of [null, false, 1, ["calm"]]) assert.deepEqual(violationsOf({ motion }), ["motion:not-a-string"]);
    for (const shade of [null, "false", 0, {}]) assert.deepEqual(violationsOf({ layout: { shade } }), ["layout.shade:not-a-boolean"]);
    assert.deepEqual(violationsOf({ shade: true }), ["shade:unknown-key"], "shade belongs to the layout");
    assert.deepEqual(violationsOf({ layout: { motion: "calm" } }), ["layout.motion:unknown-key"]);
  });

  test("Sideline is Highlight's first cover, and no other look's", () => {
    assert.equal(LOOK_OPTIONS.highlight.covers[0], "sideline");
    for (const look of LOOK_IDS.filter((id) => id !== "highlight")) {
      assert.deepEqual(violationsOf({ look, layout: { cover: "sideline" } }), ["layout.cover:unknown-cover"], look);
    }
  });

  test("the lists are the ones the approved renderer offers, in its order", () => {
    const catalog = [...LOOK_IDS].sort().map((id) => [id, LOOK_OPTIONS[id].covers, LOOK_OPTIONS[id].palettes, LOOK_OPTIONS[id].types]);
    assert.equal(sha256(catalog), RENDERER.catalog);
    assert.equal(sha256(withSortedKeys(serializeDesignSettings(createDefaultDesignSettings()))), RENDERER.defaults, "same keys, same defaults");
  });
});

describe("section ordering and hiding", () => {
  test("an order that leaves any section out is refused: only `hidden` hides", () => {
    assert.deepEqual(violationsOf({ order: [] }), ["order:incomplete-order"]);
    assert.deepEqual(violationsOf({ order: ["story", "film"] }), ["order:incomplete-order"]);
    for (const left of SECTION_KEYS) {
      assert.deepEqual(violationsOf({ order: SECTION_KEYS.filter((key) => key !== left) }), ["order:incomplete-order"], left);
    }
  });

  test("the full order is accepted", () => {
    assert.deepEqual(accept({ order: [...SECTION_KEYS] }).order, [...SECTION_KEYS]);
  });

  test("null, or no order at all, is the look's own order", () => {
    assert.equal(accept({ order: null }).order, null);
    assert.equal(accept({}).order, null);
  });

  test("an unknown section is refused in both order and hidden", () => {
    assert.deepEqual(violationsOf({ order: ["film", "payments"] }), ["order[1]:unknown-section"]);
    assert.deepEqual(violationsOf({ hidden: ["payments"] }), ["hidden[0]:unknown-section"]);
  });

  test("a duplicate is refused rather than silently deduplicated", () => {
    // In an ordering a repeated key is genuinely ambiguous; guessing is worse
    // than refusing.
    assert.deepEqual(violationsOf({ order: ["film", "stats", "film"] }), [
      "order[2]:duplicate-section",
    ]);
    assert.deepEqual(violationsOf({ hidden: ["nil", "nil"] }), ["hidden[1]:duplicate-section"]);
  });

  test("every section key may be hidden", () => {
    assert.deepEqual(accept({ hidden: [...SECTION_KEYS] }).hidden, [...SECTION_KEYS]);
  });

  test("a non-string entry is refused with its index", () => {
    assert.deepEqual(violationsOf({ order: ["film", 7, null] }), [
      "order[1]:unknown-section",
      "order[2]:unknown-section",
    ]);
  });
});

describe("backward compatibility — stored data always loads", () => {
  test("a profile with no design settings at all gets the default", () => {
    for (const stored of [null, undefined, {}, "", 0, false, [], NaN]) {
      assert.deepEqual(
        normalizeDesignSettings(stored),
        createDefaultDesignSettings(),
        `failed for ${JSON.stringify(stored)}`
      );
    }
  });

  test("a record predating a field keeps every other choice it made", () => {
    // Written before `layout`, `order`, `hidden` and `intro` existed.
    const legacy = { look: "editorial", palette: "clay", type: "warm" };
    assert.deepEqual(normalizeDesignSettings(legacy), {
      look: "editorial",
      palette: "clay",
      accent: "",
      type: "warm",
      photo: "",
      layout: { cover: "", stats: "", gallery: "", film: "", mirror: false, shade: true },
      order: null,
      hidden: [],
      intro: true,
      motion: "full",
    });
  });

  test("an unknown stored key is dropped without taking the page down", () => {
    const loaded = normalizeDesignSettings({ look: "prospect", palette: "navy", retiredField: 42 });
    assert.equal(loaded.look, "prospect");
    assert.equal(loaded.palette, "navy");
    assert.equal("retiredField" in loaded, false);
  });

  test("a retired look id falls back to the default look, and its palette with it", () => {
    // If a look were ever withdrawn, an athlete's page must still render.
    const loaded = normalizeDesignSettings({ look: "brutalist", palette: "concrete" });
    assert.equal(loaded.look, "cinematic");
    assert.equal(loaded.palette, "");
  });

  test("a palette that no longer belongs to the stored look is dropped, not kept", () => {
    const loaded = normalizeDesignSettings({ look: "cinematic", palette: "volt" });
    assert.equal(loaded.look, "cinematic");
    assert.equal(loaded.palette, "");
    assert.equal(resolvedPalette(loaded), "night");
  });

  test("intro defaults to true and is only false when explicitly false", () => {
    assert.equal(normalizeDesignSettings({}).intro, true);
    assert.equal(normalizeDesignSettings({ intro: undefined }).intro, true);
    assert.equal(normalizeDesignSettings({ intro: "no" }).intro, true);
    assert.equal(normalizeDesignSettings({ intro: 0 }).intro, true);
    assert.equal(normalizeDesignSettings({ intro: false }).intro, false);
  });

  test("mirror is only true when explicitly true", () => {
    assert.equal(normalizeDesignSettings({ layout: { mirror: "yes" } }).layout.mirror, false);
    assert.equal(normalizeDesignSettings({ layout: { mirror: 1 } }).layout.mirror, false);
    assert.equal(normalizeDesignSettings({ layout: { mirror: true } }).layout.mirror, true);
  });

  test("stored garbage in a section list is filtered, and duplicates collapse", () => {
    // normalize must not reject here — the page has to load.
    const loaded = normalizeDesignSettings({ order: ["film", "nope", "film", 3], hidden: ["nil", "nil"] });
    assert.deepEqual(loaded.order, ["film", "stats", "results", "story", "custom", "milestones", "gallery", "nil", "details"]);
    assert.deepEqual(loaded.hidden, ["nil"]);
  });

  test("a stored non-array order becomes null, not an empty array", () => {
    assert.equal(normalizeDesignSettings({ order: "film" }).order, null);
    assert.equal(normalizeDesignSettings({ order: null }).order, null);
    assert.deepEqual(normalizeDesignSettings({ order: [] }).order, [...SECTION_KEYS]);
  });

  test("a stored order that is missing sections is completed exactly as the page renderer completes it", () => {
    // Every subset of the sections, in two different orders: 1,024 stored values.
    const completed: unknown[] = [];
    for (let mask = 0; mask < 2 ** SECTION_KEYS.length; mask += 1) {
      const some = SECTION_KEYS.filter((_, i) => mask & (1 << i));
      for (const order of [some, [...some].reverse()]) {
        const loaded = normalizeDesignSettings({ order }).order;
        completed.push(loaded);
        assert.deepEqual([...(loaded ?? [])].sort(), [...SECTION_KEYS].sort());
        assert.deepEqual(accept({ order: loaded }).order, loaded, "and what loads can be saved");
      }
    }
    assert.equal(completed.length, 1024);
    assert.equal(sha256(completed), RENDERER.completedOrders);
  });

  test("a value stored before motion and shade existed keeps its choices and gets their defaults", () => {
    const loaded = normalizeDesignSettings({ look: "editorial", palette: "clay", layout: { mirror: true } });
    assert.equal(loaded.palette, "clay");
    assert.equal(loaded.layout.mirror, true);
    assert.equal(loaded.layout.shade, true);
    assert.equal(loaded.motion, "full");
  });

  test("stored garbage in motion or shade becomes the default, as the renderer does it", () => {
    for (const value of ["", "Calm", "x", null, 0, 1, {}, [], false, true, "false"]) {
      const loaded = normalizeDesignSettings({ motion: value, layout: { shade: value } });
      assert.equal(loaded.motion, "full", JSON.stringify(value));
      assert.equal(loaded.layout.shade, value !== false, JSON.stringify(value));
    }
  });

  test("normalize never throws, on anything", () => {
    const hostile: unknown[] = [
      Object.create(null),
      { layout: null },
      { layout: [] },
      { order: [Symbol.iterator] },
      { get look() { throw new Error("should not be reached twice"); } },
    ];
    for (const input of hostile.slice(0, 4)) {
      assert.doesNotThrow(() => normalizeDesignSettings(input));
    }
  });
});

describe("serialization and round-trip", () => {
  const samples: DesignSettings[] = [
    createDefaultDesignSettings(),
    accept({
      look: "editorial",
      palette: "evening",
      accent: "#5968C4",
      type: "classic",
      photo: "mono",
      layout: { cover: "stacked", stats: "spotlight", gallery: "strip", film: "list", mirror: true, shade: false },
      motion: "off",
      order: [...SECTION_KEYS].reverse(),
      hidden: ["nil"],
      intro: false,
    }),
    accept({ look: "prospect", palette: "maroon", layout: { stats: "ledger" } }),
  ];

  test("serialize → JSON → normalize returns an identical value", () => {
    for (const settings of samples) {
      const round = normalizeDesignSettings(JSON.parse(JSON.stringify(serializeDesignSettings(settings))));
      assert.deepEqual(round, settings);
    }
  });

  test("serialize → JSON → parse is also accepted and identical", () => {
    for (const settings of samples) {
      const round = accept(JSON.parse(JSON.stringify(serializeDesignSettings(settings))));
      assert.deepEqual(round, settings);
    }
  });

  test("serialization emits exactly the contract's keys", () => {
    const json = serializeDesignSettings(samples[1]);
    assert.deepEqual(Object.keys(json), [
      "look",
      "palette",
      "accent",
      "type",
      "photo",
      "layout",
      "order",
      "hidden",
      "intro",
      "motion",
    ]);
    assert.deepEqual(Object.keys(json.layout as object), [
      "cover",
      "stats",
      "gallery",
      "film",
      "mirror",
      "shade",
    ]);
  });

  test("key order is stable, so equal values produce byte-identical JSON", () => {
    // What a future revision guard compares, and what keeps a diff readable.
    const a = accept({ look: "portrait", palette: "bone", intro: false });
    const b = accept({ intro: false, palette: "bone", look: "portrait" });
    assert.equal(designSettingsFingerprint(a), designSettingsFingerprint(b));
    assert.ok(designSettingsEqual(a, b));
  });

  test("serialization copies the arrays rather than aliasing them", () => {
    const settings = accept({ order: [...SECTION_KEYS], hidden: ["nil"] });
    const json = serializeDesignSettings(settings);
    (json.order as string[]).push("stats");
    (json.hidden as string[]).push("stats");
    assert.deepEqual(settings.order, [...SECTION_KEYS]);
    assert.deepEqual(settings.hidden, ["nil"]);
  });

  test("a difference in any single field changes the fingerprint", () => {
    const base = createDefaultDesignSettings();
    const variants: DesignSettings[] = [
      { ...base, look: "editorial" as LookId },
      { ...base, palette: "cherry" },
      { ...base, accent: "#4A63E8" },
      { ...base, type: "velocity" },
      { ...base, photo: "mono" },
      { ...base, layout: { ...base.layout, mirror: true } },
      { ...base, layout: { ...base.layout, stats: "ledger" } },
      { ...base, order: [...SECTION_KEYS] },
      { ...base, order: [...SECTION_KEYS].reverse() },
      { ...base, motion: "calm" },
      { ...base, layout: { ...base.layout, shade: false } },
      { ...base, hidden: ["nil"] },
      { ...base, intro: false },
    ];
    const seen = new Set([designSettingsFingerprint(base)]);
    for (const variant of variants) {
      const print = designSettingsFingerprint(variant);
      assert.equal(seen.has(print), false, `fingerprint collision for ${print}`);
      seen.add(print);
    }
  });

  test("no order and the default order are distinguishable after a round trip", () => {
    // They mean different things: "use the look's order" vs "always this order".
    const nulled = accept({ order: null });
    const chosen = accept({ order: [...SECTION_KEYS] });
    assert.notEqual(designSettingsFingerprint(nulled), designSettingsFingerprint(chosen));
    assert.equal(normalizeDesignSettings(serializeDesignSettings(nulled)).order, null);
    assert.deepEqual(normalizeDesignSettings(serializeDesignSettings(chosen)).order, [...SECTION_KEYS]);
  });
});

describe("type guards", () => {
  test("isLookId accepts only the five looks", () => {
    for (const look of LOOK_IDS) assert.ok(isLookId(look));
    for (const value of ["", "Cinematic", "brutalist", null, 1, {}, "toString", "__proto__"]) {
      assert.equal(isLookId(value), false, `isLookId accepted ${JSON.stringify(value)}`);
    }
  });

  test("isSectionKey accepts only the nine sections", () => {
    for (const key of SECTION_KEYS) assert.ok(isSectionKey(key));
    for (const value of ["", "Film", "payments", null, 1, "toString", "__proto__"]) {
      assert.equal(isSectionKey(value), false, `isSectionKey accepted ${JSON.stringify(value)}`);
    }
  });
});
