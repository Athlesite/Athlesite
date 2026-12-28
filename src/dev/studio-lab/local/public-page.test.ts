import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { publicPage } from "@/studio/public-page";
import { createDefaultDesignSettings, LOOK_OPTIONS, type LookId } from "@/lib/design-settings";
import type { PageReader } from "@/lib/published-page";

/** The page a visitor of the local lab gets, for every approved look. Layout is checked in a real browser, not here. */

const ORIGIN = "http://localhost:3000";
const PHOTO = "http://127.0.0.1:54329/storage/v1/object/sign/athlete-media-published/u/hero/a.jpg?token=abc";
const row = (changes: object = {}) => ({
  owner_user_id: "OWNER-ID", slug: "sam-test", first_name: "Sam", last_name: "Test", sport: "basketball", position: "Guard", class_year: "2027", city: "Austin", state: "TX",
  height_in: 71, weight_lb: 183, bio: "A public bio.", hero_photo_position_x: 0.5, hero_photo_position_y: 0, hero_photo_zoom: 1, hero_photo_path: "u/hero/a.jpg",
  highlight_links: [{ label: "Season film", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }], is_published: true, ...changes,
});
const reader = (design: object, profile: object = {}, photo: string | null = PHOTO): PageReader => ({
  read: async () => ({ contract: 1, version: "v5", profile: row(profile), design: { ...createDefaultDesignSettings(), ...design } }),
  signPhoto: async () => photo,
});
const get = async (r: PageReader, slug = "sam-test") => { const response = await publicPage(slug, ORIGIN, r); return { response, html: await response.text() }; };
const looks = Object.keys(LOOK_OPTIONS) as LookId[];
const layout = createDefaultDesignSettings().layout;

describe("the published page, in every approved look", () => {
  for (const look of looks) {
    it(`${look}: every cover draws, with the athlete's own words and the published photo, and without hidden Details`, async () => {
      const covers = new Set<string>();
      for (const cover of LOOK_OPTIONS[look].covers) {
        const { response, html } = await get(reader({ look, layout: { ...layout, cover } }));
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("x-published-version"), "v5");
        for (const part of [`look-${look}`, "Sam", "A public bio.", "Season film", "183", PHOTO.split("?")[0]]) assert.ok(html.includes(part), `${cover}: ${part}`);
        assert.ok(!html.includes("OWNER-ID") && !html.includes("data-prompt"), "nothing for the editor or about the account");
        covers.add(html);
      }
      assert.equal(covers.size, 3 + (look === "highlight" ? 1 : 0), "each cover is a different page");
      const hidden = (await get(reader({ look, hidden: ["details"] }, { height_in: null, weight_lb: null }))).html;
      assert.ok(!hidden.includes("183") && !/id="details"/.test(hidden));
    });
  }

  it("a jersey number has no public field, so no look shows one, and none leaves a gap where it would be", async () => {
    for (const look of looks) for (const cover of LOOK_OPTIONS[look].covers) {
      const { html } = await get(reader({ look, layout: { ...layout, cover } }));
      assert.doesNotMatch(html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ""), /#(?:undefined|null|NaN|<)|>\s*(?:undefined|null|NaN)\s*</, `${look} ${cover}`);
    }
  });

  it("its policy names one photo and its own two scripts; its links work; it is not indexed or stored", async () => {
    const { response, html } = await get(reader({ look: "editorial" }));
    const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)![1];
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, new RegExp(`img-src ${ORIGIN}/studio-lab/ data: ${PHOTO.split("?")[0].replace(/[.]/g, "\\.")};`));
    assert.match(policy, /connect-src 'none'/);
    assert.ok(!/script-src[^;]*unsafe/.test(policy));
    assert.ok(!html.includes("e.preventDefault();var") && html.includes('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"'));
    assert.ok(html.includes(".look-editorial .foot-name{white-space:normal}"), "the footer fix the preview has");
    assert.deepEqual([response.headers.get("cache-control"), response.headers.get("x-robots-tag")], ["no-store", "noindex, nofollow"]);
  });

  it("words are words: markup in a name or bio does not become part of the page", async () => {
    const { html } = await get(reader({}, { first_name: "<script>alert(1)</script>", bio: "</style><img src=x onerror=alert(2)>" }));
    assert.ok(!html.includes("<script>alert(1)") && !html.includes("<img src=x"));
  });

  it("an odd photo address is left out of the page and its policy", async () => {
    for (const odd of ["http://127.0.0.1:1/x;script-src *", "javascript:alert(1)", "http://u:p@127.0.0.1/a.jpg", "http://127.0.0.1/a b.jpg", "not-an-address"]) {
      const { response, html } = await get(reader({}, {}, odd));
      assert.equal(response.status, 200);
      assert.ok(!html.includes(odd), odd);
    }
  });

  it("nothing to show is one same answer, a read that failed is another, and an odd name is never asked about", async () => {
    let asked = 0;
    const none: PageReader = { read: async () => { asked += 1; return null; }, signPhoto: async () => null };
    const a = await get(none, "taken-down");
    const b = await get(none, "nobody-here");
    assert.deepEqual([a.response.status, a.html], [404, b.html]);
    assert.equal(asked, 2);
    for (const slug of ["../x", "A", "", "x%20y", "a".repeat(31)]) assert.equal((await get(none, slug)).response.status, 404);
    assert.equal(asked, 2);
    assert.equal((await get({ read: async () => { throw new Error("secret detail"); }, signPhoto: async () => null })).response.status, 503);
    assert.equal((await get(reader({ look: "nope" }))).response.status, 404, "a design that cannot be read is no page");
  });
});
