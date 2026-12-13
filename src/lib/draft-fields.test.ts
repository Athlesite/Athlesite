import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createEmptyAthleteProfile, isReservedSlug } from "@/lib/athlete-profile";
import { toAthleteProfileUpdateRow } from "@/lib/db-mappers";
import {
  createDefaultDesignSettings,
  LOOK_IDS,
  LOOK_OPTIONS,
  SECTION_KEYS,
  serializeDesignSettings,
} from "@/lib/design-settings";
import {
  applyDraftPatch,
  BODY_LIMITS,
  DRAFT_FIELD_NAMES,
  DRAFT_LIMITS,
  fromDraftFields,
  toDraftFields,
  validateDraftFields,
  type DraftFields,
  type DraftPatchResult,
  type DraftResult,
} from "@/lib/draft-fields";

const OWNER = { ownerUserId: "owner-1" };
const HERO = "owner-1/hero/abc.jpg";

function fields(overrides: Partial<DraftFields> = {}): DraftFields {
  return {
    ...toDraftFields(
      { ...createEmptyAthleteProfile(), slug: "test-athlete", firstName: "Test" },
      createDefaultDesignSettings(),
      { heroPhotoPath: HERO, profilePhotoPath: null }
    ),
    ...overrides,
  };
}

const check = (input: unknown) => validateDraftFields(input, OWNER);
const patch = (change: unknown, current = fields()) => applyDraftPatch(current, change, OWNER);

/** Everything refused: the whole input, or the individual edits of a patch. */
function codes(result: DraftResult | DraftPatchResult): string[] {
  const refused = !result.ok ? result.violations : "rejected" in result ? result.rejected : [];
  assert.ok(refused.length > 0, "expected something to be refused");
  return refused.map((v) => `${v.field}:${v.code}`);
}

function value(result: DraftResult | DraftPatchResult): DraftFields {
  assert.ok(result.ok, `expected acceptance, got ${JSON.stringify(result)}`);
  if ("rejected" in result) assert.deepEqual(result.rejected, []);
  return result.value;
}

function applied(result: DraftPatchResult) {
  assert.ok(result.ok, `expected a usable patch, got ${JSON.stringify(result)}`);
  return result;
}

const rejects = (name: keyof DraftFields, input: unknown, expected: string) =>
  assert.deepEqual(codes(check({ ...fields(), [name]: input })), [expected], `${name}`);

describe("the allow-list", () => {
  test("is exactly the editable profile columns plus design_settings", () => {
    const row = toAthleteProfileUpdateRow(createEmptyAthleteProfile(), false, {
      heroPhotoPath: null,
      profilePhotoPath: null,
    });
    const expected = [...Object.keys(row).filter((k) => k !== "is_published"), "design_settings"];
    assert.deepEqual([...DRAFT_FIELD_NAMES].sort(), expected.sort());
  });

  test("a complete draft is accepted unchanged", () => {
    assert.deepEqual(value(check(fields())), fields());
  });

  test("privileged fields are refused by name, in a full save and in a patch", () => {
    for (const key of [
      "id",
      "owner_user_id",
      "ownerUserId",
      "draft_id",
      "draftId",
      "revision",
      "is_published",
      "isPublished",
      "design_settings_version",
      "hero_source_path",
      "hero_source_sha256",
      "created_at",
      "updated_at",
    ]) {
      assert.deepEqual(codes(check({ ...fields(), [key]: "x" })), [`${key}:forbidden-field`]);
      for (const supplied of ["x", undefined]) {
        assert.deepEqual(codes(patch({ [key]: supplied })), [`${key}:forbidden-field`]);
      }
    }
  });

  test("unknown keys are refused, including __proto__ and camelCase names", () => {
    assert.deepEqual(codes(patch({ firstName: "x" })), ["firstName:unknown-field"]);
    assert.deepEqual(codes(patch(JSON.parse('{"__proto__":{"is_published":true}}'))), [
      "__proto__:unknown-field",
    ]);
    assert.equal(({} as Record<string, unknown>).is_published, undefined);
  });

  test("a missing field is reported in a full save", () => {
    const { bio: _bio, ...rest } = fields();
    void _bio;
    assert.deepEqual(codes(check(rest)), ["bio:missing-field"]);
  });
});

describe("malformed payloads", () => {
  test("anything but a plain object is refused", () => {
    class Payload {}
    const throwing = Object.defineProperty({}, "bio", {
      enumerable: true,
      get() {
        throw new Error("no");
      },
    });
    for (const input of [null, undefined, 1, "x", true, [], new Payload(), new Date(), throwing]) {
      assert.deepEqual(codes(check(input)), [":wrong-type"]);
      assert.deepEqual(codes(patch(input)), [":wrong-type"]);
    }
  });

  test("inherited fields are not input", () => {
    assert.deepEqual(codes(check(Object.create(fields()))), [":wrong-type"]);
  });

  test("a getter is read once, so it cannot pass the check and then change", () => {
    let reads = 0;
    const input = Object.defineProperty({ ...fields() }, "bio", {
      enumerable: true,
      get: () => (reads++ === 0 ? "fine" : "x".repeat(100_000)),
    });
    assert.equal(value(check(input)).bio, "fine");
    assert.equal(reads, 1);
  });

  test("wrong types are not coerced", () => {
    rejects("first_name", 1, "first_name:wrong-type");
    rejects("first_name", null, "first_name:wrong-type");
    rejects("height_in", "70", "height_in:wrong-type");
    rejects("height_in", 70.5, "height_in:wrong-type");
    rejects("hero_photo_zoom", Number.NaN, "hero_photo_zoom:wrong-type");
    rejects("nil_open", "true", "nil_open:wrong-type");
    rejects("highlight_links", {}, "highlight_links:wrong-type");
    rejects("recruiting_status", "maybe", "recruiting_status:invalid-value");
  });

  test("numbers outside their range are refused", () => {
    rejects("height_in", -1, "height_in:out-of-range");
    rejects("weight_lb", 2_147_483_648, "weight_lb:out-of-range");
    rejects("hero_photo_position_x", 1.01, "hero_photo_position_x:out-of-range");
    rejects("hero_photo_zoom", 1.81, "hero_photo_zoom:out-of-range");
    value(check(fields({ height_in: null, hero_photo_zoom: 1.8, hero_photo_position_y: 0 })));
  });

  test("text PostgreSQL could not store is refused", () => {
    rejects("bio", "a\u0000b", "bio:invalid-characters");
    rejects("city", "\ud800", "city:invalid-characters");
    value(check(fields({ city: "São Paulo 🏟" })));
  });

  test("highlight links carry exactly a label and a url", () => {
    for (const link of [
      null,
      "x",
      { label: "a" },
      { label: "a", url: 1 },
      { label: "a", url: "b", extra: "c" },
    ]) {
      rejects("highlight_links", [link], "highlight_links[0]:wrong-type");
    }
  });
});

describe("size limits", () => {
  test("bio and short text are counted in characters, at the boundary", () => {
    value(check(fields({ bio: "é".repeat(DRAFT_LIMITS.bio) })));
    value(check(fields({ first_name: "🏟".repeat(DRAFT_LIMITS.text) })));
    rejects("bio", "a".repeat(DRAFT_LIMITS.bio + 1), "bio:too-long");
    rejects("first_name", "a".repeat(DRAFT_LIMITS.text + 1), "first_name:too-long");
    rejects("recruiting_notes", "a".repeat(5_000_000), "recruiting_notes:too-long");
  });

  test("highlight links are measured as PostgreSQL prints them", () => {
    const link = (length: number) => [{ label: "", url: "https://".padEnd(length, "a") }];
    const printedEmpty = '[{"url": "", "label": ""}]';
    const largest = DRAFT_LIMITS.highlightLinksBytes - printedEmpty.length;
    value(check(fields({ highlight_links: link(largest) })));
    rejects("highlight_links", link(largest + 1), "highlight_links:too-large");
  });

  test("oversized link arrays are refused", () => {
    const many = Array.from({ length: 100_000 }, () => ({ label: "", url: "" }));
    rejects("highlight_links", many, "highlight_links:too-large");
  });

  test("design size is measured as jsonb text and must be under the limit", () => {
    // `{"x": ""}` is nine bytes around the string.
    const sized = (bytes: number) => ({ x: "a".repeat(bytes - '{"x": ""}'.length) });
    assert.deepEqual(codes(check(fields({ design_settings: sized(4095) }))), [
      "design_settings.x:unknown-key",
    ]);
    rejects("design_settings", sized(4096), "design_settings:too-large");
  });

  test("an oversized design value is refused before it is parsed", () => {
    const huge = { hidden: Array.from({ length: 100_000 }, () => "film") };
    rejects("design_settings", huge, "design_settings:too-large");
    assert.deepEqual(codes(patch({ design_settings: huge })), ["design_settings:too-large"]);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.deepEqual(codes(patch({ design_settings: circular })), ["design_settings:too-large"]);
  });

  test("the largest valid design value is well within the limit", () => {
    for (const look of LOOK_IDS) {
      const json = JSON.stringify(
        serializeDesignSettings({
          ...createDefaultDesignSettings(),
          look,
          palette: LOOK_OPTIONS[look].palettes[0],
          accent: "#FFFFFF",
          order: [...SECTION_KEYS],
          hidden: [...SECTION_KEYS],
        })
      );
      assert.ok(json.length < DRAFT_LIMITS.designSettingsBytes / 2, json);
    }
  });

  test("the number of reported violations is bounded", () => {
    const junk = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, 1]));
    assert.equal(codes(patch(junk)).length, 20);
    assert.ok(codes(patch({ ["x".repeat(10_000)]: 1 }))[0].length < 100);
  });
});

describe("photo paths", () => {
  test("only the signed-in athlete's own folder, in the matching slot", () => {
    for (const path of [
      "owner-2/hero/abc.jpg",
      "owner-1/profile/abc.jpg",
      "owner-1/hero",
      "owner-1/hero/a/b.jpg",
      "owner-1/hero/..",
      "owner-1/hero/.",
      "owner-1/hero/a b.jpg",
      "owner-1/hero/a%2F..%2Fb",
      "owner-1\\hero\\abc.jpg",
      "/owner-1/hero/abc.jpg",
      "https://example.com/x.jpg",
      "",
    ]) {
      rejects("hero_photo_path", path, "hero_photo_path:invalid-path");
    }
    rejects("profile_photo_path", HERO, "profile_photo_path:invalid-path");
    value(check(fields({ profile_photo_path: "owner-1/profile/abc.webp" })));
  });

  test("with no signed-in owner, no path is accepted", () => {
    const result = validateDraftFields(fields(), { ownerUserId: "" });
    assert.deepEqual(codes(result), ["hero_photo_path:invalid-path"]);
  });
});

describe("partial updates", () => {
  const current = fields({ bio: "Kept", height_in: 70 });

  test("omitted and undefined fields are kept", () => {
    assert.deepEqual(value(patch({}, current)), current);
    assert.deepEqual(value(patch({ bio: undefined, city: "Austin" }, current)), {
      ...current,
      city: "Austin",
    });
  });

  test("null clears a field that allows it", () => {
    const next = value(patch({ height_in: null, hero_photo_path: null }, current));
    assert.equal(next.height_in, null);
    assert.equal(next.hero_photo_path, null);
    assert.deepEqual(codes(patch({ bio: null }, current)), ["bio:wrong-type"]);
  });

  test("a partial design change keeps the other choices", () => {
    const start = value(patch({ design_settings: { intro: false } }, current));
    const next = value(patch({ design_settings: { layout: { mirror: true } } }, start));
    assert.equal(next.design_settings.intro, false);
    assert.equal((next.design_settings.layout as { mirror: boolean }).mirror, true);
  });

  test("design violations name the control at fault", () => {
    assert.deepEqual(codes(patch({ design_settings: { accent: "url(x)" } })), [
      "design_settings.accent:malformed-accent",
    ]);
    assert.deepEqual(codes(patch({ design_settings: null })), ["design_settings:not-an-object"]);
  });

  test("a design change to a stored empty value is completed from the defaults", () => {
    const stored = fields({ design_settings: {} });
    assert.deepEqual(applied(patch({ design_settings: { intro: false } }, stored)).changes, {
      design_settings: {
        ...serializeDesignSettings(createDefaultDesignSettings()),
        intro: false,
      },
    });
  });

  test("a full save reads {} as all defaults and writes them out", () => {
    assert.deepEqual(
      value(check(fields({ design_settings: {} }))).design_settings,
      serializeDesignSettings(createDefaultDesignSettings())
    );
  });

  test("a full save refuses any other partial design value rather than resetting it", () => {
    rejects("design_settings", { look: "editorial" }, "design_settings:incomplete");
    rejects("design_settings", { layout: {} }, "design_settings:incomplete");
  });

  test("a stored value that no longer passes does not block other edits", () => {
    const stored = fields({ bio: "a".repeat(DRAFT_LIMITS.bio + 1) });
    const result = applied(patch({ city: "Austin" }, stored));
    assert.deepEqual(result.changes, { city: "Austin" });
    assert.deepEqual(result.rejected, []);
    // It is still caught where the whole draft is checked.
    assert.deepEqual(codes(check(result.value)), ["bio:too-long"]);
    assert.equal(value(patch({ bio: "Short" }, stored)).bio, "Short");
  });
});

describe("one bad edit does not lose the good ones", () => {
  test("a half-typed weight keeps the city change and leaves the weight as stored", () => {
    const current = fields({ weight_lb: 185 });
    const result = applied(patch({ weight_lb: 1, city: "Austin" }, current));
    assert.deepEqual(result.changes, { city: "Austin" });
    assert.equal(result.value.weight_lb, 185);
    assert.deepEqual(codes(result), ["weight_lb:out-of-range"]);
  });

  test("a half-typed accent keeps the other design choices in the same patch", () => {
    const result = applied(
      patch({ design_settings: { accent: "#12", intro: false, layout: { mirror: true, stats: "no" } } })
    );
    const design = result.changes.design_settings as Record<string, unknown>;
    assert.equal(design.intro, false);
    assert.equal(design.accent, "");
    assert.equal((design.layout as { mirror: boolean }).mirror, true);
    assert.deepEqual(codes(result).sort(), [
      "design_settings.accent:malformed-accent",
      "design_settings.layout.stats:unknown-stats-layout",
    ]);
  });

  test("choices made for a refused look are not applied to the current one", () => {
    const result = applied(
      patch({ design_settings: { look: "nope", palette: "cherry", intro: false } })
    );
    const design = result.changes.design_settings as Record<string, unknown>;
    assert.equal(design.look, "cinematic");
    assert.equal(design.palette, "");
    assert.equal(design.intro, false);
    assert.ok(codes(result).includes("design_settings.palette:depends-on-rejected"));
  });

  test("a look is not switched when a choice made with it is refused", () => {
    for (const choice of [{ palette: "cherry" }, { type: "blockbuster" }, { layout: { cover: "left" } }]) {
      const result = applied(
        patch({ design_settings: { look: "editorial", ...choice, intro: false } })
      );
      const design = result.changes.design_settings as Record<string, unknown>;
      assert.equal(design.look, "cinematic", JSON.stringify(choice));
      assert.equal(design.palette, "");
      assert.equal(design.intro, false);
      assert.ok(codes(result).includes("design_settings.look:depends-on-rejected"));
    }
  });

  test("an unrelated refusal does not hold back a change of look", () => {
    const result = applied(
      patch({ design_settings: { look: "editorial", palette: "clay", accent: "x" } })
    );
    const design = result.changes.design_settings as Record<string, unknown>;
    assert.equal(design.look, "editorial");
    assert.equal(design.palette, "clay");
    assert.deepEqual(codes(result), ["design_settings.accent:malformed-accent"]);
  });

  test("resending the current look does not tie other choices to it", () => {
    const result = applied(
      patch({ design_settings: { look: "cinematic", palette: "cherry", type: "nope" } })
    );
    const design = result.changes.design_settings as Record<string, unknown>;
    assert.equal(design.palette, "cherry");
    assert.deepEqual(codes(result), ["design_settings.type:unknown-type"]);
  });

  test("a full list with an extra property is refused without taking the patch down", () => {
    const list = Object.assign(["film"], { forEach: "not a function" });
    const result = applied(patch({ design_settings: { order: list, intro: false }, city: "Austin" }));
    assert.equal(result.changes.city, "Austin");
    assert.equal((result.changes.design_settings as Record<string, unknown>).intro, false);
    assert.deepEqual(codes(result), ["design_settings.order:not-an-array"]);

    const complete = serializeDesignSettings(createDefaultDesignSettings());
    rejects("design_settings", { ...complete, order: list }, "design_settings.order:not-an-array");
  });

  test("a literal dotted key is not mistaken for the nested control", () => {
    const result = applied(
      patch({ design_settings: { "layout.cover": "x", layout: { cover: "split", mirror: true } } })
    );
    const design = result.changes.design_settings as { layout: Record<string, unknown> };
    assert.equal(design.layout.cover, "split");
    assert.equal(design.layout.mirror, true);
    assert.deepEqual(codes(result), ["design_settings.layout.cover:unknown-key"]);
  });

  test("a design patch that supplies nothing writes nothing", () => {
    for (const design_settings of [
      {},
      { intro: undefined },
      { layout: {} },
      { layout: { cover: undefined } },
    ]) {
      const result = applied(patch({ design_settings }));
      assert.deepEqual(result.changes, {}, JSON.stringify(design_settings));
      assert.deepEqual(result.rejected, []);
    }
  });

  test("an extra property does not hide a hole in a list", () => {
    const holed = new Array(2) as unknown[] & { extra?: string };
    holed[1] = "film";
    holed.extra = "x";
    assert.deepEqual(codes(patch({ design_settings: { order: holed } })), [
      "design_settings.order:not-an-array",
    ]);
    const complete = serializeDesignSettings(createDefaultDesignSettings());
    rejects("design_settings", { ...complete, hidden: holed }, "design_settings.hidden:not-an-array");
  });

  test("when nothing in a design patch is usable, design is not among the changes", () => {
    for (const design_settings of [{ accent: "x" }, { nope: 1 }, { "a.b": 1 }, new Date()]) {
      const result = applied(patch({ design_settings, city: "Austin" }));
      assert.deepEqual(result.changes, { city: "Austin" });
      assert.ok(result.rejected.length > 0);
    }
  });

  test("objects and holed arrays inside a design value are refused", () => {
    const holed = new Array(2);
    holed[1] = "film";
    assert.deepEqual(codes(patch({ design_settings: { layout: new Date() } })), [
      "design_settings.layout:not-an-object",
    ]);
    assert.deepEqual(codes(patch({ design_settings: { hidden: holed } })), [
      "design_settings.hidden:not-an-array",
    ]);
    const complete = serializeDesignSettings(createDefaultDesignSettings());
    rejects("design_settings", { ...complete, order: holed }, "design_settings.order:not-an-array");
  });
});

describe("slugs follow the existing profile rules", () => {
  test("valid ones are accepted", () => {
    for (const candidate of ["abc", "test-athlete", "a1-b2", "a".repeat(30)]) {
      assert.equal(value(patch({ slug: candidate })).slug, candidate);
    }
  });

  test("badly formed ones are refused", () => {
    for (const candidate of [
      "",
      "ab",
      "a".repeat(31),
      "1abc",
      "-abc",
      "a--b",
      "Abc",
      "a b",
      "a_b",
      "a/b",
      " abc",
    ]) {
      rejects("slug", candidate, "slug:invalid-slug");
    }
  });

  test("reserved names are refused", () => {
    for (const candidate of ["admin", "guardian", "edit-profile", "privacy", "jordan-bell", "www"]) {
      assert.ok(isReservedSlug(candidate));
      // "www" happens to be long enough to pass the format rule.
      rejects("slug", candidate, "slug:reserved-slug");
    }
  });
});

describe("highlight URLs", () => {
  const link = (url: string) => [{ label: "Film", url }];
  const id = "dQw4w9WgXcQ";

  test("empty slots, https links and embeddable YouTube forms are accepted", () => {
    for (const url of [
      "",
      "   ",
      "https://www.hudl.com/video/1",
      "HTTPS://example.com/a?b=c#d",
      `youtube.com/watch?v=${id}`,
      `www.youtube.com/shorts/${id}`,
      `http://youtu.be/${id}`,
      `https://m.youtube.com/embed/${id}`,
    ]) {
      assert.deepEqual(
        value(patch({ highlight_links: link(url) })).highlight_links,
        link(url.trim())
      );
    }
  });

  test("the stored address is the one that was checked, without surrounding space", () => {
    for (const space of [" ", " ", "\n", "﻿"]) {
      const pasted = `${space}https://example.com/film${space}`;
      assert.deepEqual(
        value(patch({ highlight_links: link(pasted) })).highlight_links,
        link("https://example.com/film")
      );
    }
  });

  test("everything else is refused", () => {
    for (const url of [
      "http://www.hudl.com/video/1",
      "www.hudl.com/video/1",
      "//evil.example",
      "/relative",
      "javascript:alert(1)",
      "  JavaScript:alert(1)",
      "java\nscript:alert(1)",
      `javascript://youtube.com/watch?v=${id}%0aalert(1)`,
      "data:text/html,x",
      "mailto:a@example.com",
      "ftp://example.com",
      "https:example.com",
      "https:/example.com",
      "https://",
      "https://a b.com",
      "https://\\evil.example",
      "http://youtube.com/notavideo",
    ]) {
      rejects("highlight_links", link(url), "highlight_links[0].url:insecure-url");
    }
  });

  test("the error names the link at fault", () => {
    rejects(
      "highlight_links",
      [...link("https://ok.example"), ...link("http://no.example")],
      "highlight_links[1].url:insecure-url"
    );
  });
});

describe("height and weight", () => {
  test("accept unset, zero and both ends of the proposed range", () => {
    const { heightIn, weightLb } = BODY_LIMITS;
    for (const height_in of [null, 0, heightIn.min, heightIn.max]) {
      assert.equal(value(patch({ height_in })).height_in, height_in);
    }
    for (const weight_lb of [null, 0, weightLb.min, weightLb.max]) {
      assert.equal(value(patch({ weight_lb })).weight_lb, weight_lb);
    }
  });

  test("refuse values just outside it", () => {
    const { heightIn, weightLb } = BODY_LIMITS;
    for (const height of [1, heightIn.min - 1, heightIn.max + 1]) {
      rejects("height_in", height, "height_in:out-of-range");
    }
    for (const weight of [1, weightLb.min - 1, weightLb.max + 1]) {
      rejects("weight_lb", weight, "weight_lb:out-of-range");
    }
  });

  test("an out-of-range stored value is caught by the full check, and can be fixed", () => {
    const stored = fields({ weight_lb: 5000 });
    const result = applied(patch({ city: "Austin" }, stored));
    assert.deepEqual(codes(check(result.value)), ["weight_lb:out-of-range"]);
    assert.equal(value(patch({ weight_lb: 185 }, stored)).weight_lb, 185);
  });
});

describe("lists built in process", () => {
  const link = { label: "Film", url: "https://example.com" };

  /** Ways to make a list that JSON could never carry, each from a fresh copy. */
  const tamperings: [string, (list: unknown[]) => unknown[]][] = [
    ["hidden forEach", (list) => Object.defineProperty(list, "forEach", { value: "x" })],
    ["hidden entries", (list) => Object.defineProperty(list, "entries", { value: 1 })],
    ["enumerable entries", (list) => Object.assign(list, { entries: null })],
    ["hidden extra", (list) => Object.defineProperty(list, "extra", { value: 1 })],
    ["symbol key", (list) => Object.assign(list, { [Symbol("s")]: 1 })],
    ["hidden symbol", (list) => Object.defineProperty(list, Symbol("s"), { value: 1 })],
    ["own iterator", (list) => Object.defineProperty(list, Symbol.iterator, { value: null })],
    ["negative index", (list) => Object.assign(list, { "-1": "film" })],
    ["padded index", (list) => Object.assign(list, { "01": "film" })],
    ["fractional index", (list) => Object.assign(list, { "1.5": "film" })],
    ["past the last index", (list) => Object.assign(list, { "4294967295": "film" })],
    [
      "a hole made up by a hidden property",
      (list) => {
        delete list[0];
        return Object.defineProperty(list, "x", { value: 1 });
      },
    ],
    [
      "an element that throws",
      (list) =>
        Object.defineProperty(list, 0, {
          get() {
            throw new Error("no");
          },
        }),
    ],
  ];

  for (const [name, tamper] of tamperings) {
    test(`${name}: refused with a structured error, never thrown`, () => {
      const complete = serializeDesignSettings(createDefaultDesignSettings());
      for (const key of ["order", "hidden"]) {
        const list = tamper(["film"]);
        const result = applied(patch({ design_settings: { [key]: list }, city: "Austin" }));
        assert.deepEqual(result.changes, { city: "Austin" });
        assert.deepEqual(codes(result), [`design_settings.${key}:not-an-array`]);
        rejects(
          "design_settings",
          { ...complete, [key]: list },
          `design_settings.${key}:not-an-array`
        );
      }

      const links = tamper([{ ...link }]);
      const result = applied(patch({ highlight_links: links, city: "Austin" }));
      assert.deepEqual(result.changes, { city: "Austin" });
      assert.deepEqual(codes(result), ["highlight_links:wrong-type"]);
      rejects("highlight_links", links, "highlight_links:wrong-type");
    });
  }

  test("an element is read once", () => {
    let reads = 0;
    const list = Object.defineProperty(["film"], 0, {
      enumerable: true,
      get: () => (reads++ === 0 ? "film" : "not-a-section"),
    });
    const result = applied(patch({ design_settings: { order: list } }));
    assert.deepEqual((result.changes.design_settings as { order: string[] }).order, ["film"]);
    assert.equal(reads, 1);
  });

  test("no hostile value in any field makes either function throw", () => {
    const revoked = (target: object) => {
      const { proxy, revoke } = Proxy.revocable(target, {});
      revoke();
      return proxy;
    };
    const trap = () => {
      throw new Error("no");
    };
    const hostile: [string, unknown][] = [
      ["revoked object", revoked({})],
      ["revoked array", revoked([])],
      ["throwing proxy", new Proxy([], { get: trap, ownKeys: trap, getPrototypeOf: trap })],
      ["symbol", Symbol("s")],
      ["bigint", BigInt(1)],
      ["function", trap],
      ["throwing toJSON", { toJSON: trap }],
      ["list holding a revoked proxy", [revoked({})]],
    ];
    const nested = ["layout", "order", "hidden"];

    for (const [label, input] of hostile) {
      for (const name of DRAFT_FIELD_NAMES) {
        const context = `${name} = ${label}`;
        assert.ok(codes(check({ ...fields(), [name]: input })).length > 0, context);
        assert.ok(codes(patch({ [name]: input })).length > 0, context);
      }
      for (const key of nested) {
        assert.ok(codes(patch({ design_settings: { [key]: input } })).length > 0, `${key} ${label}`);
      }
    }
    for (const input of [revoked({}), new Proxy({}, { ownKeys: trap, getPrototypeOf: trap })]) {
      assert.deepEqual(codes(check(input)), [":wrong-type"]);
      assert.deepEqual(codes(patch(input)), [":wrong-type"]);
    }
  });
});

test("domain model → draft fields → domain model round-trips", () => {
  const profile = {
    ...createEmptyAthleteProfile(),
    slug: "test-athlete",
    heightIn: 70,
    highlightLinks: [{ label: "Film", url: "https://example.com" }],
    social: { ...createEmptyAthleteProfile().social, hudl: "h" },
  };
  const designSettings = { ...createDefaultDesignSettings(), intro: false };
  const media = { heroPhotoPath: HERO, profilePhotoPath: null };

  const draft = value(check(toDraftFields(profile, designSettings, media)));
  assert.deepEqual(fromDraftFields(draft), { profile, designSettings, ...media });
  assert.equal("is_published" in draft, false);
});
