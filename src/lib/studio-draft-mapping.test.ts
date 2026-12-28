import { test, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";
import { createDefaultDesignSettings, parseDesignSettings } from "@/lib/design-settings";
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
  type StudioProfile,
} from "@/lib/studio-draft-mapping";

describe("the mapping table", () => {
  test("covers every editable draft field exactly once, the hero photo path included and the profile photo path not", () => {
    const mapped = [...DATA_FIELD_MAP.map(([, field]) => field), ...SOCIAL_FIELD_MAP.map(([, field]) => field), "design_settings"];
    assert.equal(new Set(mapped).size, mapped.length, "a field is mapped twice");
    assert.deepEqual([...mapped].sort(), [...EDITABLE_DRAFT_FIELDS].sort());
    const missing = DRAFT_FIELD_NAMES.filter((name) => !mapped.includes(name));
    assert.deepEqual([...missing].sort(), ["profile_photo_path"]);
  });
});

describe("the hero photo path", () => {
  test("crosses to the draft as typed, and comes back, while the preview copy is never sent or counted", () => {
    const profile = studioProfile();
    profile.data.heroPhotoPath = "u/hero/a.png";
    profile.data.heroPhotoUrl = "data:image/jpeg;base64,AAAA";
    const { fields, unsupported } = studioToDraft(profile);
    assert.equal(fields.hero_photo_path, "u/hero/a.png");
    assert.equal(JSON.stringify(fields).includes("data:image"), false, "the preview copy is not sent");
    assert.equal(unsupported.data.includes("heroPhotoUrl"), false);
    assert.equal(draftToStudio({ hero_photo_path: null }, profile).data.heroPhotoPath, null);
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
    profile.data.heightIn = "tall";
    const { fields } = studioToDraft(profile);
    assert.equal(fields.bio?.length, 6000);
    assert.equal(fields.height_in, "tall" as unknown);
  });

  test("tracks every Studio field with no draft field, and only those with a value", () => {
    const { unsupported } = studioToDraft(studioProfile());
    // `heroPhotoUrl` is only a preview copy for looking at (never information to lose); the photo itself is the path, which is mapped.
    assert.deepEqual(unsupported.data, ["jerseyNumber", "level", "stats"]);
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
    assert.deepEqual(unknownDesignKeys(studioProfile().design), [], "every setting the Studio has");
    assert.deepEqual(unknownDesignKeys({ ...studioProfile().design, mark: { kind: "x" } }), ["mark"]);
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
    assert.equal(next.design.motion, "full", "a design key the stored value leaves out survives");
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

describe("film links are sent as label and url only", () => {
  const withLinks = (links: unknown): StudioProfile => {
    const profile = studioProfile();
    profile.data.highlightLinks = links;
    return profile;
  };

  test("presentation-only keys never reach the payload", () => {
    const link = { label: "Season", url: "https://www.hudl.com/video/1", poster: "idb:abc", x: 0.3, y: 0.7 };
    const { fields } = studioToDraft(withLinks([link]));
    assert.deepEqual(fields.highlight_links, [{ label: "Season", url: "https://www.hudl.com/video/1" }]);
    for (const item of fields.highlight_links as object[]) assert.deepEqual(Object.keys(item).sort(), ["label", "url"]);
    assert.equal(JSON.stringify(fields).includes("idb:abc"), false);
  });

  test("the Studio's own links keep that metadata: the profile given is not changed", () => {
    const profile = withLinks([{ label: "A", url: "  https://a.com/x  ", poster: "idb:abc", x: 0.3, y: 0.7 }]);
    const before = structuredClone(profile);
    studioToDraft(profile);
    assert.deepEqual(profile, before);
  });

  test("spaces around an address are trimmed in the payload, and only there", () => {
    const profile = withLinks([{ label: "A", url: "  https://a.com/x \t" }]);
    assert.deepEqual(studioToDraft(profile).fields.highlight_links, [{ label: "A", url: "https://a.com/x" }]);
    assert.equal((profile.data.highlightLinks as { url: string }[])[0].url, "  https://a.com/x \t");
  });

  test("an empty address is sent as an empty address: it is not a reason to drop or refuse a link", () => {
    const { fields } = studioToDraft(withLinks([{ label: "Junior season", url: "" }, { label: "", url: "" }]));
    assert.deepEqual(fields.highlight_links, [{ label: "Junior season", url: "" }, { label: "", url: "" }]);
  });

  test("a missing label or address becomes empty text, so a half-made row is still a valid row", () => {
    assert.deepEqual(studioToDraft(withLinks([{ url: "https://a.com/x" }, { label: "B" }])).fields.highlight_links, [
      { label: "", url: "https://a.com/x" },
      { label: "B", url: "" },
    ]);
  });

  test("anything that is not a link passes through untouched, so the draft refuses it and the athlete is told", () => {
    assert.deepEqual(studioToDraft(withLinks([5, null, "x"])).fields.highlight_links, [5, null, "x"]);
    assert.equal(studioToDraft(withLinks("not a list")).fields.highlight_links, "not a list" as unknown);
    assert.deepEqual(studioToDraft(withLinks([{ label: "A", url: 5 }])).fields.highlight_links, [{ label: "A", url: 5 }]);
  });

  test("a bad address is sent as typed, never repaired", () => {
    for (const url of ["http://a.com/x", "www.a.com", "javascript:alert(1)", "https://a.com/my video"]) {
      assert.equal((studioToDraft(withLinks([{ label: "A", url }])).fields.highlight_links as { url: string }[])[0].url, url);
    }
  });

  test("the metadata that is not stored is reported, once each, and only when it holds something", () => {
    const some = studioToDraft(withLinks([
      { label: "A", url: "", poster: "idb:1", x: 0.2 },
      { label: "B", url: "", poster: "idb:2", y: 0 },
      { label: "C", url: "", poster: "" },
    ])).unsupported.data;
    assert.deepEqual(some.filter((name) => name.startsWith("highlightLinks.")), ["highlightLinks.poster", "highlightLinks.x", "highlightLinks.y"]);
    const none = studioToDraft(withLinks([{ label: "A", url: "", poster: "", x: undefined, y: null }])).unsupported.data;
    assert.deepEqual(none.filter((name) => name.startsWith("highlightLinks.")), []);
  });

  test("coming back from the draft, a link gets its own metadata back, and only its own", () => {
    const base = withLinks([
      { label: "A", url: "https://a.com/1", poster: "idb:a", x: 0.1, y: 0.2 },
      { label: "B", url: "https://b.com/2", poster: "idb:b" },
      { label: "Padded", url: " https://c.com/3 ", poster: "idb:c" },
    ]);
    const fields = {
      highlight_links: [
        { label: "B", url: "https://b.com/2" },
        { label: "New", url: "https://d.com/4" },
        { label: "A", url: "https://a.com/1" },
        { label: "Padded", url: "https://c.com/3" },
      ],
    } as never;
    const links = draftToStudio(fields, base).data.highlightLinks as Record<string, unknown>[];
    assert.deepEqual(links[0], { label: "B", url: "https://b.com/2", poster: "idb:b" });
    assert.deepEqual(links[1], { label: "New", url: "https://d.com/4" }, "a different video never inherits a poster");
    assert.deepEqual(links[2], { label: "A", url: "https://a.com/1", poster: "idb:a", x: 0.1, y: 0.2 });
    assert.deepEqual(links[3], { label: "Padded", url: "https://c.com/3", poster: "idb:c" });
  });

  test("two links with the same label and address each take one poster, not the same one twice", () => {
    const base = withLinks([
      { label: "Same", url: "https://a.com/1", poster: "idb:first" },
      { label: "Same", url: "https://a.com/1", poster: "idb:second" },
    ]);
    const fields = { highlight_links: [{ label: "Same", url: "https://a.com/1" }, { label: "Same", url: "https://a.com/1" }] } as never;
    const links = draftToStudio(fields, base).data.highlightLinks as { poster: string }[];
    assert.deepEqual(links.map((link) => link.poster), ["idb:first", "idb:second"]);
  });

  test("the draft's copy is not aliased into the Studio", () => {
    const fields = { highlight_links: [{ label: "A", url: "https://a.com/1" }] } as never;
    const first = draftToStudio(fields, withLinks([]));
    (first.data.highlightLinks as { label: string }[])[0].label = "changed";
    assert.equal((fields as { highlight_links: { label: string }[] }).highlight_links[0].label, "A");
  });
});

describe("a recruiting status the draft cannot hold", () => {
  const committed = (): StudioProfile => {
    const profile = studioProfile();
    profile.data.recruitingStatus = "committed";
    profile.data.committedTo = "Ohio State";
    return profile;
  };

  test("is not sent, and is reported by name", () => {
    const { fields, unsupported } = studioToDraft(committed());
    assert.equal("recruiting_status" in fields, false);
    assert.ok(unsupported.data.includes("recruitingStatus (committed)"));
    assert.ok(unsupported.data.includes("committedTo"));
  });

  test("the other statuses still cross, and are not reported", () => {
    for (const status of ["undecided", "open", "not_open"]) {
      const profile = studioProfile();
      profile.data.recruitingStatus = status;
      const { fields, unsupported } = studioToDraft(profile);
      assert.equal(fields.recruiting_status, status);
      assert.ok(!unsupported.data.some((name) => name.startsWith("recruitingStatus")));
    }
  });

  test("a reload of the draft does not overwrite it: it stays as the Studio has it", () => {
    const base = committed();
    const next = draftToStudio({ recruiting_status: "undecided", bio: "From the draft" } as never, base);
    assert.equal(next.data.recruitingStatus, "committed");
    assert.equal(next.data.bio, "From the draft", "everything else still loads");
  });

  test("any other status is overwritten by the draft, as before", () => {
    const base = studioProfile();
    assert.equal(draftToStudio({ recruiting_status: "open" } as never, base).data.recruitingStatus, "open");
  });

  test("changing to committed is no edit; changing back is one", () => {
    const base = studioToDraft(studioProfile()).fields;
    assert.deepEqual(diffFields(base, studioToDraft(committed()).fields), {});
    const after = studioToDraft(committed()).fields;
    const open = studioProfile();
    open.data.recruitingStatus = "open";
    assert.deepEqual(diffFields(after, studioToDraft(open).fields), { recruiting_status: "open" });
  });
});

// ——— Film rows and their stable ids (U3-1a): the adapter keeps ids on the Studio's rows and never sends them ———
const idOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const GOOD = (n: number) => `https://www.hudl.com/video/${n}`;
type Row = { id?: unknown; label?: string; url?: unknown; [key: string]: unknown };
const withArt = (): Row[] => [
  { id: idOf(1), label: "Same", url: GOOD(1), poster: "assets/img/one.jpg", x: 0.1, y: 0.2 },
  { id: idOf(2), label: "Same", url: GOOD(1), poster: "assets/img/two.jpg", x: 0.8, y: 0.9 },
];
describe("film rows and the draft adapter", () => {
  const base = (rows: Row[]): StudioProfile => ({ data: { highlightLinks: rows }, design: {} }) as unknown as StudioProfile;

  it("reading a draft back re-attaches art by id when the stored link has one, even if the rows are in a new order", () => {
    const studio = base(withArt());
    const stored = [{ id: idOf(2), label: "Same", url: GOOD(1) }, { id: idOf(1), label: "Same", url: GOOD(1) }];
    const back = draftToStudio({ highlight_links: stored } as never, studio);
    assert.deepEqual((back.data.highlightLinks as Row[]).map((r) => [r.id, r.poster]), [[idOf(2), "assets/img/two.jpg"], [idOf(1), "assets/img/one.jpg"]]);
  });

  it("the very same stored link listed twice still gives each row its own poster and id", () => {
    const studio = base(withArt());
    const link = { label: "Same", url: GOOD(1) };
    const back = draftToStudio({ highlight_links: [link, link] } as never, studio);
    assert.deepEqual((back.data.highlightLinks as Row[]).map((r) => [r.id, r.poster]), [[idOf(1), "assets/img/one.jpg"], [idOf(2), "assets/img/two.jpg"]]);
  });

  it("alike rows are paired in order only when both sides have the same number of them: otherwise nothing is attached", () => {
    const studio = base(withArt());
    const onlySecond = draftToStudio({ highlight_links: [{ label: "Same", url: GOOD(1) }] } as never, studio);
    assert.deepEqual((onlySecond.data.highlightLinks as Row[]).map((r) => [r.id, r.poster]), [[undefined, undefined]], "which of two alike rows is this? Nobody knows");
    const threeStored = draftToStudio({ highlight_links: [{ label: "Same", url: GOOD(1) }, { label: "Same", url: GOOD(1) }, { label: "Same", url: GOOD(1) }] } as never, studio);
    assert.ok((threeStored.data.highlightLinks as Row[]).every((r) => r.poster === undefined));
    const idTwice = draftToStudio({ highlight_links: [{ id: idOf(1), label: "x", url: GOOD(1) }, { id: idOf(1), label: "y", url: GOOD(2) }] } as never, studio);
    assert.ok((idTwice.data.highlightLinks as Row[]).every((r) => r.poster === undefined), "a repeated id names nobody");
  });

  it("a stored link without an id (a draft does not keep ids yet) is matched by what it says, one row at a time, and the Studio's id comes along", () => {
    const studio = base(withArt());
    const stored = [{ label: "Same", url: GOOD(1) }, { label: "Same", url: GOOD(1) }];
    const back = draftToStudio({ highlight_links: stored } as never, studio);
    assert.deepEqual((back.data.highlightLinks as Row[]).map((r) => [r.id, r.poster]), [[idOf(1), "assets/img/one.jpg"], [idOf(2), "assets/img/two.jpg"]]);
    const different = draftToStudio({ highlight_links: [{ label: "Other", url: GOOD(7) }] } as never, studio);
    assert.equal((different.data.highlightLinks as Row[])[0].poster, undefined, "a different video inherits nothing");
  });

  it("a draft never receives an id, and an id is not 'information that cannot be saved'", () => {
    const mapped = studioToDraft(base(withArt()));
    assert.deepEqual(mapped.fields.highlight_links, [{ label: "Same", url: GOOD(1) }, { label: "Same", url: GOOD(1) }]);
    assert.ok(!mapped.unsupported.data.some((name) => name.includes("id")), JSON.stringify(mapped.unsupported));
    assert.ok(mapped.unsupported.data.includes("highlightLinks.poster"), "the poster is still reported as not stored");
  });
});

describe("every design setting the Studio has is stored as it is", () => {
  const highlight = (cover: string): StudioProfile => {
    const profile = studioProfile();
    profile.design = { ...profile.design, look: "highlight", palette: "", type: "", layout: { ...(profile.design.layout as object), cover } };
    return profile;
  };
  const coverOf = (design: unknown) => ((design as { layout: { cover: string } }).layout.cover);

  it("motion, shade and every Highlight cover cross as they are, and come back the same", () => {
    for (const cover of ["", "sideline", "number", "block", "center"]) {
      for (const motion of ["full", "calm", "off"]) {
        for (const shade of [true, false]) {
          const profile = highlight(cover);
          profile.design.motion = motion;
          (profile.design.layout as Record<string, unknown>).shade = shade;
          const { fields, unsupported } = studioToDraft(profile);
          assert.deepEqual(unsupported.design, []);
          assert.deepEqual(fields.design_settings, profile.design);
          assert.deepEqual(draftToStudio(fields, studioProfile()).design, profile.design, "over a Studio that held something else");
        }
      }
    }
  });

  it("each one alone is an edit of the design, and only of it", () => {
    const before = studioToDraft(highlight("")).fields;
    const calm = highlight(""); calm.design.motion = "calm";
    const bare = highlight(""); (bare.design.layout as Record<string, unknown>).shade = false;
    for (const changed of [calm, bare, highlight("sideline")]) {
      assert.deepEqual(Object.keys(diffFields(before, studioToDraft(changed).fields)), ["design_settings"]);
    }
  });

  it("a draft stored before motion and shade existed reads as their defaults and makes no edit of its own", () => {
    const { motion: _m, ...old } = studioProfile().design;
    const { shade: _s, ...layout } = old.layout as Record<string, unknown>;
    void _m; void _s;
    const back = draftToStudio({ design_settings: { ...old, layout } } as never, studioProfile());
    assert.equal(back.design.motion, "full");
    assert.equal((back.design.layout as { shade: boolean }).shade, true);
  });

  it("Sideline on another look is sent as it is, to be refused", () => {
    const profile = studioProfile();
    (profile.design.layout as Record<string, unknown>).cover = "sideline";
    assert.equal(coverOf(studioToDraft(profile).fields.design_settings), "sideline");
    assert.equal(parseDesignSettings(profile.design).ok, false);
  });
});
