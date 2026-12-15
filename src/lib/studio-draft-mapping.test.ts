import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import { createDefaultDesignSettings } from "@/lib/design-settings";
import { studioProfile } from "@/test-support/studio-fixtures";
import { DRAFT_FIELD_NAMES, toDraftFields } from "@/lib/draft-fields";
import {
  DATA_FIELD_MAP,
  diffFields,
  draftToStudio,
  EDITABLE_DRAFT_FIELDS,
  hasValue,
  sameValue,
  SOCIAL_FIELD_MAP,
  studioNameOf,
  studioToDraft,
  unknownDesignKeys,
  unsupportedList,
} from "@/lib/studio-draft-mapping";

describe("the mapping table", () => {
  test("covers every editable draft field exactly once, and not the photo paths", () => {
    const mapped = [...DATA_FIELD_MAP.map(([, field]) => field), ...SOCIAL_FIELD_MAP.map(([, field]) => field), "design_settings"];
    assert.equal(new Set(mapped).size, mapped.length, "a field is mapped twice");
    assert.deepEqual([...mapped].sort(), [...EDITABLE_DRAFT_FIELDS].sort());
    const missing = DRAFT_FIELD_NAMES.filter((name) => !mapped.includes(name));
    assert.deepEqual([...missing].sort(), ["hero_photo_path", "profile_photo_path"]);
  });
});

describe("studioToDraft", () => {
  test("maps every value as typed, social links and design included", () => {
    const { fields } = studioToDraft(studioProfile());
    assert.equal(fields.first_name, "Test");
    assert.equal(fields.height_in, 73);
    assert.equal(fields.hero_photo_position_y, 0.3);
    assert.equal(fields.social_instagram, "@test");
    assert.equal((fields.design_settings as { look: string }).look, "cinematic");
  });

  test("changes nothing: a value the draft would refuse goes across unrepaired", () => {
    const profile = studioProfile();
    profile.data.bio = "x".repeat(6000);
    profile.data.recruitingStatus = "committed";
    profile.data.heightIn = "tall";
    const { fields } = studioToDraft(profile);
    assert.equal(fields.bio?.length, 6000);
    assert.equal(fields.recruiting_status, "committed");
    assert.equal(fields.height_in, "tall" as unknown);
  });

  test("tracks every Studio field with no draft field, and only those with a value", () => {
    const { unsupported } = studioToDraft(studioProfile());
    assert.deepEqual(unsupported.data, ["heroPhotoUrl", "jerseyNumber", "level", "stats"]);
    assert.deepEqual(unsupported.social, []);
    // Empty ones (tagline, milestones) are not reported: there is nothing to lose.
    assert.ok(!unsupported.data.includes("tagline"));
  });

  test("tracks social links beyond the six we store", () => {
    const profile = studioProfile();
    (profile.data.social as Record<string, string>).threads = "@t";
    (profile.data.social as Record<string, string>).snap = "";
    assert.deepEqual(studioToDraft(profile).unsupported.social, ["threads"]);
  });

  test("design keys the contract does not know are left out of the draft and reported", () => {
    const profile = studioProfile();
    const { fields, unsupported } = studioToDraft(profile, () => ["motion", "layout.shade"]);
    assert.deepEqual(unsupported.design, ["motion", "layout.shade"]);
    const design = fields.design_settings as Record<string, unknown>;
    assert.equal("motion" in design, false);
    assert.equal("shade" in (design.layout as object), false);
    // The Studio's own design is not touched.
    assert.equal(profile.design.motion, "full");
  });

  test("with a contract that knows them, nothing is left out", () => {
    const { fields, unsupported } = studioToDraft(studioProfile(), () => []);
    assert.deepEqual(unsupported.design, []);
    const design = fields.design_settings as Record<string, unknown>;
    assert.equal(design.motion, "full");
    assert.equal((design.layout as { shade: boolean }).shade, true);
  });

  test("the real contract is probed by default", () => {
    // Which of the two v1.2 keys it refuses depends on whether the contract change is on this branch.
    const refused = unknownDesignKeys(studioProfile().design);
    assert.ok(refused.every((path) => path === "motion" || path === "layout.shade"), refused.join());
    assert.deepEqual(unknownDesignKeys({ ...studioProfile().design, mark: { kind: "x" } }).includes("mark"), true);
  });
});

describe("draftToStudio", () => {
  test("lays draft fields over the Studio profile and keeps the Studio-only ones", () => {
    const base = studioProfile();
    const fields = { ...studioToDraft(base).fields, bio: "From the draft", city: "Elsewhere" };
    const next = draftToStudio(fields, base);
    assert.equal(next.data.bio, "From the draft");
    assert.equal(next.data.city, "Elsewhere");
    assert.equal(next.data.jerseyNumber, "14");
    assert.deepEqual(next.data.stats, [{ label: "Yards", value: "842" }]);
    assert.equal(next.design.motion, "full", "a design key the draft cannot hold survives");
    assert.equal((next.design.layout as { shade: boolean }).shade, true);
  });

  test("does not alias the draft's values", () => {
    const base = studioProfile();
    const fields = { highlight_links: [{ label: "A", url: "https://example.com" }] } as never;
    const next = draftToStudio(fields, base);
    (next.data.highlightLinks as { label: string }[])[0].label = "changed";
    assert.equal((fields as { highlight_links: { label: string }[] }).highlight_links[0].label, "A");
  });

  test("round trip: studio -> draft -> studio gives the same mapped fields", () => {
    const base = studioProfile();
    const fields = studioToDraft(base).fields;
    assert.deepEqual(studioToDraft(draftToStudio(fields, base)).fields, fields);
  });

  test("a real draft from the model maps back without losing a field", () => {
    const base = studioProfile();
    const draft = toDraftFields(
      { ...createEmptyAthleteProfile(), slug: "other-athlete", firstName: "Other", bio: "Hello" },
      createDefaultDesignSettings(),
      { heroPhotoPath: null, profilePhotoPath: null }
    );
    const next = draftToStudio(draft, base);
    assert.equal(next.data.slug, "other-athlete");
    assert.equal(next.data.bio, "Hello");
    assert.equal(next.data.jerseyNumber, "14");
  });
});

describe("diffFields", () => {
  test("lists only what changed, independent of key order", () => {
    const base = studioToDraft(studioProfile()).fields;
    assert.deepEqual(diffFields(base, base), {});
    assert.deepEqual(diffFields(base, { ...base, bio: "new" }), { bio: "new" });
    const reordered = { ...base, design_settings: Object.fromEntries(Object.entries(base.design_settings as object).reverse()) };
    assert.deepEqual(diffFields(base, reordered as never), {});
  });

  test("a nested change is a change of its whole field", () => {
    const base = studioToDraft(studioProfile()).fields;
    const design = structuredClone(base.design_settings) as { layout: { mirror: boolean } };
    design.layout.mirror = true;
    assert.deepEqual(Object.keys(diffFields(base, { ...base, design_settings: design as never })), ["design_settings"]);
  });
});

describe("helpers", () => {
  test("hasValue says nothing for empty things", () => {
    for (const empty of ["", null, undefined, 0, false, [], {}, [""], { a: "", b: [] }]) assert.equal(hasValue(empty), false);
    for (const full of ["a", 1, true, ["a"], { a: 1 }, [{ label: "x" }]]) assert.equal(hasValue(full), true);
  });

  test("sameValue is deep and order-free", () => {
    assert.ok(sameValue({ a: [1, { b: 2 }], c: 3 }, { c: 3, a: [1, { b: 2 }] }));
    assert.ok(!sameValue({ a: 1 }, { a: 2 }));
    assert.ok(!sameValue([1], [1, 2]));
    assert.ok(!sameValue(null, {}));
  });

  test("unsupportedList and studioNameOf give names an athlete would recognise", () => {
    assert.deepEqual(
      unsupportedList({ data: ["stats"], social: ["threads"], design: ["motion"] }),
      ["stats", "social.threads", "design.motion"]
    );
    assert.equal(studioNameOf("first_name"), "firstName");
    assert.equal(studioNameOf("social_instagram"), "social.instagram");
    assert.equal(studioNameOf("design_settings.layout.shade"), "design.layout.shade");
  });
});
