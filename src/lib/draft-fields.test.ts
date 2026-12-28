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

const check = (input: unknown) => validateDraftFields(JSON.stringify(input), OWNER);
const patch = (change: unknown, current = fields()) =>
  applyDraftPatch(current, JSON.stringify(change), OWNER);

/** Hands the boundary something other than the string it asks for. */
const checkRaw = (input: unknown) => validateDraftFields(input as string, OWNER);
const patchRaw = (input: unknown, current = fields()) =>
  applyDraftPatch(current, input as string, OWNER);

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
      for (const supplied of ["x", null]) {
        assert.deepEqual(codes(patch({ [key]: supplied })), [`${key}:forbidden-field`]);
      }
    }
  });

  test("unknown keys are refused, including __proto__ and camelCase names", () => {
    assert.deepEqual(codes(patch({ firstName: "x" })), ["firstName:unknown-field"]);
    assert.deepEqual(codes(patchRaw('{"__proto__":{"is_published":true}}')), [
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

describe("the JSON text boundary", () => {
  test("text that is not JSON is refused", () => {
    for (const text of ["", " ", "{", "{'a':1}", "{a:1}", "undefined", "NaN", '{"bio":1,}']) {
      assert.deepEqual(codes(checkRaw(text)), [":invalid-json"], text);
      assert.deepEqual(codes(patchRaw(text)), [":invalid-json"], text);
    }
  });

  test("JSON that is not an object is refused", () => {
    for (const text of ["null", "1", '"x"', "true", "[]", '[{"bio":"x"}]']) {
      assert.deepEqual(codes(checkRaw(text)), [":wrong-type"], text);
      assert.deepEqual(codes(patchRaw(text)), [":wrong-type"], text);
    }
  });

  test("oversized text is refused before it is parsed", () => {
    const text = "{".repeat(DRAFT_LIMITS.inputCharacters + 1);
    assert.deepEqual(codes(checkRaw(text)), [":too-large"]);
    assert.deepEqual(codes(patchRaw(text)), [":too-large"]);
  });

  test("very deeply nested JSON gives a structured error", () => {
    const deep = `${"[".repeat(200_000)}${"]".repeat(200_000)}`;
    for (const name of ["bio", "highlight_links", "design_settings"]) {
      assert.ok(codes(patchRaw(`{"${name}":${deep}}`)).length > 0, name);
    }
    const nested = `{"design_settings":{"order":${deep}}}`;
    assert.deepEqual(codes(patchRaw(nested)), ["design_settings:too-large"]);
  });

  test("anything that is not a string is refused without being touched", () => {
    let touched = 0;
    const note = () => {
      touched += 1;
      throw new Error("must not run");
    };
    const { proxy: revoked, revoke } = Proxy.revocable({}, {});
    revoke();
    const inputs: unknown[] = [
      null,
      undefined,
      1,
      true,
      fields(),
      [],
      Symbol("s"),
      BigInt(1),
      new String("{}"),
      revoked,
      new Proxy({}, { get: note, ownKeys: note, getPrototypeOf: note }),
      // The reviewed cases: a serialization hook and throwing getters.
      { toJSON: note },
      { design_settings: { toJSON: note } },
      Object.defineProperty({}, "bio", { enumerable: true, get: note }),
      { design_settings: Object.defineProperty({}, "layout", { enumerable: true, get: note }) },
      { toString: note, valueOf: note, [Symbol.toPrimitive]: note },
    ];
    for (const input of inputs) {
      assert.deepEqual(codes(checkRaw(input)), [":wrong-type"]);
      assert.deepEqual(codes(patchRaw(input)), [":wrong-type"]);
    }
    assert.equal(touched, 0);
  });

  test("a toJSON key in the text is only an unknown name", () => {
    assert.deepEqual(codes(patchRaw('{"toJSON":"x"}')), ["toJSON:unknown-field"]);
    assert.deepEqual(codes(patchRaw('{"design_settings":{"toJSON":"x"}}')), [
      "design_settings.toJSON:unknown-key",
    ]);
  });

  test("a stored draft that cannot be read gives a structured error", () => {
    const unreadable = Object.defineProperty({ ...fields() }, "city", {
      enumerable: true,
      get() {
        throw new Error("no");
      },
    });
    assert.deepEqual(codes(patch({ bio: "x" }, unreadable)), [":wrong-type"]);
  });

  test("a layout that cannot be read does not let the look switch", () => {
    for (const layout of [null, "x", [], 1]) {
      const result = applied(
        patch({ design_settings: { look: "editorial", layout, intro: false } })
      );
      const design = result.changes.design_settings as Record<string, unknown>;
      assert.equal(design.look, "cinematic", JSON.stringify(layout));
      assert.equal(design.intro, false);
      assert.deepEqual(codes(result).sort(), [
        "design_settings.layout:not-an-object",
        "design_settings.look:depends-on-rejected",
      ]);
    }
  });
});

describe("malformed payloads", () => {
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
    rejects("recruiting_notes", "a".repeat(100_000), "recruiting_notes:too-long");
  });

  test("highlight links are measured as PostgreSQL prints them", () => {
    const link = (length: number) => [{ label: "", url: "https://".padEnd(length, "a") }];
    const printedEmpty = '[{"url": "", "label": ""}]';
    const largest = DRAFT_LIMITS.highlightLinksBytes - printedEmpty.length;
    value(check(fields({ highlight_links: link(largest) })));
    rejects("highlight_links", link(largest + 1), "highlight_links:too-large");
  });

  test("oversized link arrays are refused", () => {
    const many = Array.from({ length: 20_000 }, () => ({ label: "", url: "" }));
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
    const huge = { hidden: Array.from({ length: 10_000 }, () => "film") };
    rejects("design_settings", huge, "design_settings:too-large");
    assert.deepEqual(codes(patch({ design_settings: huge })), ["design_settings:too-large"]);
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
    const result = validateDraftFields(JSON.stringify(fields()), { ownerUserId: "" });
    assert.deepEqual(codes(result), ["hero_photo_path:invalid-path"]);
  });
});

describe("partial updates", () => {
  const current = fields({ bio: "Kept", height_in: 70 });

  test("omitted fields, including ones serialization drops, are kept", () => {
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

  test("when nothing in a design patch is usable, design is not among the changes", () => {
    for (const design_settings of [{ accent: "x" }, { nope: 1 }, { "a.b": 1 }, "x"]) {
      const result = applied(patch({ design_settings, city: "Austin" }));
      assert.deepEqual(result.changes, { city: "Austin" });
      assert.ok(result.rejected.length > 0);
    }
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
    for (const candidate of ["admin", "guardian", "edit-profile", "privacy", "jordan-bell", "www", "studio-lab"]) {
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
