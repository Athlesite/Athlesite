import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDefaultDesignSettings } from "@/lib/design-settings";
import { loadPublishedPage, readPublishedPageAnswer } from "@/lib/published-page";

const answer = (revision = 3, photo: string | null = "u/hero/a.jpg") => ({
  contract: 1, version: `v${revision}`, design: { ...createDefaultDesignSettings() } as Record<string, unknown>,
  profile: {
    owner_user_id: "u", slug: "sam", first_name: "Sam", last_name: "", sport: "", position: "", class_year: "", city: "", state: "",
    height_in: null, weight_lb: null, bio: `v${revision}`, hero_photo_position_x: 0.5, hero_photo_position_y: 0, hero_photo_zoom: 1,
    hero_photo_path: photo, highlight_links: [{ label: "Film", url: "https://example.com" }], is_published: true,
  } as Record<string, unknown>,
});

describe("the public answer", () => {
  it("is read whole: profile, design and photo of one version", () => {
    const page = readPublishedPageAnswer(answer(), "sam")!;
    assert.deepEqual([page.version, page.data.firstName, page.data.bio, page.design.look, page.photoPath], ["v3", "Sam", "v3", "cinematic", "u/hero/a.jpg"]);
    assert.equal("ownerUserId" in page.data || "owner_user_id" in page.data, false);
  });

  it("is no page at all when anything in it is not as agreed", () => {
    const without = (name: string) => { const a = answer(); delete a.profile[name]; return a; };
    const profile = (changes: object) => { const a = answer(); return { ...a, profile: { ...a.profile, ...changes } }; };
    const design = (changes: object) => { const a = answer(); return { ...a, design: { ...a.design, ...changes } }; };
    const bad: unknown[] = [
      null, undefined, [], "x", {}, { ...answer(), contract: 2 }, { ...answer(), extra: 1 }, { ...answer(), version: "" }, { ...answer(), version: 3 }, { ...answer(), revision: 3 }, { ...answer(), design: null },
      without("bio"), without("is_published"), profile({ school_or_team: "Private" }), profile({ is_published: false }), profile({ slug: "other" }), profile({ bio: null }),
      profile({ highlight_links: [{ label: "x", url: "y", poster: "z" }] }), profile({ hero_photo_zoom: null }),
      design({ look: "x" }), design({ secret: 1 }), design({ order: ["film"] }), design({ accent: "red;}" }),
    ];
    for (const value of bad) assert.equal(readPublishedPageAnswer(value, "sam"), null, JSON.stringify(value));
  });
});

describe("the page and its photo", () => {
  const reader = (answers: unknown[], sign: (path: string) => string | null) => {
    const signed: string[] = [];
    return { signed, read: async () => (answers.length > 1 ? answers.shift() : answers[0]), signPhoto: async (path: string) => { signed.push(path); return sign(path); } };
  };

  it("published again between the two calls: the page is read again, and never gets the other version's photo", async () => {
    const r = reader([answer(3, "u/hero/old.jpg"), answer(4, "u/hero/new.jpg")], (path) => (path.endsWith("new.jpg") ? "link:new" : null));
    const found = await loadPublishedPage(r, "sam");
    assert.deepEqual([found?.page.version, found?.photoUrl, r.signed], ["v4", "link:new", ["u/hero/old.jpg", "u/hero/new.jpg"]]);
  });

  it("taken down between the two calls: nothing is shown", async () => {
    assert.equal(await loadPublishedPage(reader([answer(), null], () => null), "sam"), null);
  });

  it("a photo that stays refused leaves the page without one; no photo asks for no link; and it never goes on for ever", async () => {
    assert.deepEqual([(await loadPublishedPage(reader([answer()], () => null), "sam"))?.photoUrl], [null]);
    const none = reader([answer(3, null)], () => "x");
    assert.equal((await loadPublishedPage(none, "sam"))?.photoUrl, null);
    assert.deepEqual(none.signed, []);
    let n = 1;
    assert.equal(await loadPublishedPage({ read: async () => answer((n += 1)), signPhoto: async () => null }, "sam"), null);
    await assert.rejects(loadPublishedPage({ read: async () => { throw new Error("down"); }, signPhoto: async () => null }, "sam"));
  });
});
