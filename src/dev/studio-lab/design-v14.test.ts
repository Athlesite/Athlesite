import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { JSDOM } from "jsdom";

import { handleRender } from "@/studio/render-api";
import { lookCatalog, normalizeStudioProfile, publicStudioView, renderPublicStudioCard, renderStudioCard } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";
import { normalizeForEditing, publicViewOf } from "@/lib/studio-render/sections";
import { capFilm, publicKeyOf, publishPreview, reviewBase, reviewProbes, type ProbeKey } from "@/studio/shell/publish-preview";
import { setAt, writeHeightFeetForTests } from "@/studio/shell/test-exports";

/**
 * design-v1.4 (Astra's audit, phase 1): the behaviors Willy's own `check-visibility` tool checks, as regression tests of
 * OUR renderer and publish review, over all five looks. Film rows, the printed sheet, names, and what counts as a public change.
 */
const ORIGIN = "http://localhost:3000";
const LOOKS = ["cinematic", "editorial", "highlight", "portrait", "prospect"];
const idOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
type Example = { data: Record<string, unknown>; design: Record<string, unknown> };
const jordan = (): Example => structuredClone(EXAMPLES["jordan-bell"]) as unknown as Example;

async function page(example: Example, view: "edit" | "visitor"): Promise<{ html: string; doc: Document }> {
  const response = await handleRender(
    new Request(ORIGIN + "/studio-lab/render?view=" + view, { method: "POST", body: JSON.stringify(example), headers: { host: "localhost:3000" } }),
    ORIGIN
  );
  assert.equal(response.status, 200);
  const html = ((await response.json()) as { srcDoc: string }).srcDoc;
  return { html, doc: new JSDOM(html).window.document };
}
const withLook = (look: string, mutate: (e: Example) => void = () => undefined): Example => {
  const e = jordan();
  e.design = { ...e.design, look, palette: "", type: "", layout: {} };
  mutate(e);
  return e;
};
const GOOD = "https://www.hudl.com/video/1";

describe("film rows: only a working link ever reaches a visitor (B02)", () => {
  for (const look of LOOKS) {
    it(`${look}: blank and refused links are never links, never a play button, and never a Film section on their own`, async () => {
      const mixed = withLook(look, (e) => { e.data.highlightLinks = [
        { id: idOf(1), label: "Works", url: GOOD }, { id: idOf(2), label: "No link yet", url: "" }, { id: idOf(3), label: "Not secure", url: "http://example.com/v" },
        { id: idOf(4), label: "Spaces only", url: "   " }, { id: idOf(5), label: "Script", url: "javascript:alert(1)" },
      ]; });
      for (const view of ["visitor", "edit"] as const) {
        const { html, doc } = await page(mixed, view);
        const hrefs = [...doc.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
        assert.ok(hrefs.includes(GOOD), `${view}: the working link is there`);
        assert.ok(!hrefs.some((h) => /^http:|^javascript:/i.test(h)), `${view}: no insecure or script link`);
        assert.ok(!html.includes("00000000-0000-4000-8000"), `${view}: no row id`);
      }
      const visitor = (await page(mixed, "visitor")).doc;
      assert.ok(visitor.querySelector("#film"), "one working link is enough for a Film section");
      const none = withLook(look, (e) => { e.data.highlightLinks = [{ label: "No link yet", url: "" }, { label: "Not secure", url: "http://example.com/v" }]; });
      const bare = await page(none, "visitor");
      assert.ok(!bare.doc.querySelector("#film"), "no working link: no Film section");
      assert.ok(!/Watch film/.test(bare.html), "no 'Watch film' button that goes nowhere");
      assert.ok(!bare.doc.querySelector(".print-sheet .ps-film"), "and nothing on the printed sheet");
      const own = await page(none, "edit");
      assert.ok(![...own.doc.querySelectorAll("a")].some((a) => /^http:/i.test(a.getAttribute("href") ?? "")), "even the athlete's own preview makes no link of an insecure address");
    });
  }
});

describe("the printed sheet shows only what the page shows (B01)", () => {
  for (const look of LOOKS) {
    it(`${look}: a hidden Film section and hidden Details stay off the paper`, async () => {
      const shown = (await page(withLook(look), "edit")).doc.querySelector(".print-sheet")!.textContent ?? "";
      assert.match(shown, /GPA/, "sanity: the sheet has these facts when they are shown");
      const hidden = withLook(look, (e) => { e.design.hidden = ["film", "details"]; });
      const sheet = (await page(hidden, "edit")).doc.querySelector(".print-sheet")!;
      assert.ok(!sheet.querySelector(".ps-film"), "no film links on the sheet");
      assert.ok(!/GPA|3\.6|185 lb|Northview/.test(sheet.textContent ?? ""), `hidden details are off the sheet: ${sheet.textContent}`);
    });
  }
  it("film links on the sheet are real links, and more than five say how many more are on the page", async () => {
    const many = withLook("editorial", (e) => { e.data.highlightLinks = Array.from({ length: 8 }, (_, i) => ({ label: `Game ${i + 1}`, url: `https://www.hudl.com/video/${i + 1}` })); });
    const sheet = (await page(many, "visitor")).doc.querySelector(".print-sheet")!;
    assert.equal(sheet.querySelectorAll(".ps-film a").length, 5);
    assert.match(sheet.querySelector(".ps-more")?.textContent ?? "", /\+3 more videos on the page/);
  });
});

describe("hidden Details takes height and weight off everything (design-v1.12)", () => {
  // Attribute-safe: the facts as the pages write them, in text or in any attribute.
  const FACTS = /6′1″|185 ?lb|>185<|6&#8242;1/;
  for (const look of LOOKS) {
    it(`${look}: page, cover, printed sheet and both cards have neither, and all is back when Details shows`, async () => {
      // A visitor's own words are theirs: the bio and film titles stay out of this check.
      const clean = (hidden: string[]) => withLook(look, (e) => { e.design.hidden = hidden; e.data.bio = "A short story."; });
      const shown = clean([]);
      assert.match((await page(shown, "visitor")).html, FACTS, "sanity: the page has them while Details shows");
      const hidden = clean(["details"]);
      for (const view of ["visitor", "edit"] as const) assert.doesNotMatch((await page(hidden, view)).html, FACTS, view);
      const profile = normalizeStudioProfile(hidden);
      for (const html of [renderStudioCard(profile), renderPublicStudioCard(profile)]) assert.doesNotMatch(html, FACTS);
      for (const out of [publicStudioView(profile), publicStudioView(profile, "minor"), publicViewOf(profile)]) {
        assert.deepEqual([out.data.heightIn, out.data.weightLb], [null, null]);
      }
      assert.deepEqual([profile.data.heightIn, profile.data.weightLb], [73, 185], "the athlete's own values are kept");
      assert.deepEqual([publicViewOf(normalizeForEditing(shown)).data.heightIn, publicViewOf(normalizeForEditing(shown)).data.weightLb], [73, 185]);
    });
  }
  it("leaving Details out of an order hides nothing: only `hidden` does", () => {
    const e = withLook("cinematic", (x) => { x.design.order = ["story", "film"]; });
    assert.equal(publicViewOf(normalizeForEditing(e)).data.weightLb, 185);
  });
});

describe("a missing surname is never 'Name' (B03)", () => {
  for (const look of LOOKS) {
    it(`${look}: a one-name athlete gets a clean one-name page; only the editor prompts for a missing name`, async () => {
      const one = withLook(look, (e) => { e.data.firstName = "Kai"; e.data.lastName = ""; });
      for (const view of ["visitor", "edit"] as const) {
        const { doc } = await page(one, view);
        const text = doc.body.textContent ?? "";
        // Only the athlete's own editor may show a prompt for the missing half; a visitor never sees an invented name.
        if (view === "visitor") {
          assert.ok(!/Kai\s+Name\b/.test(text), "a visitor never reads \"Kai Name\"");
          assert.ok(!doc.title.includes("Name"), `nor in the title: ${doc.title}`);
          assert.ok(!doc.querySelector(".hero-name")?.textContent?.includes("Name"), "nor on the cover");
        }
        assert.ok(!/Your Name/.test(text), `${view}: the athlete gave a name`);
        assert.match(doc.querySelector(".print-sheet")!.textContent ?? "", /Kai/);
      }
      const none = withLook(look, (e) => { e.data.firstName = ""; e.data.lastName = ""; });
      assert.ok(!/Your Name/.test((await page(none, "visitor")).doc.body.textContent ?? ""), "a visitor never sees a prompt");
    });
  }
});

describe("what counts as a public change (B10) and what the Publish review says (B11)", () => {
  const catalog = lookCatalog();
  const orderOf = (p: { design: Record<string, unknown> }) => catalog.find((l) => l.id === p.design.look)?.order ?? [];
  // A page whose Film section really shows: the examples' own film rows have no address yet.
  const profile = (look = "editorial") => normalizeForEditing(withLook(look, (e) => { e.data.highlightLinks = [{ label: "Season highlights", url: GOOD }]; }));
  const key = (p: ReturnType<typeof profile>) => publicKeyOf(p, orderOf(p));

  it("hiding, moving or re-laying-out a PRIVATE section changes nothing a visitor sees", () => {
    const base = profile();
    const k = key(base);
    const hideStats = structuredClone(base); hideStats.design.hidden = ["stats", "gallery", "milestones"];
    const moved = structuredClone(base); moved.design.order = ["story", "film", "stats"];
    const layout = structuredClone(base); layout.design.layout = { ...(layout.design.layout as object), stats: "grid", gallery: "mosaic" };
    const stats = structuredClone(base); (stats.data.stats as unknown[]).push({ label: "Fiction", value: "1" });
    for (const [name, p] of [["hide", hideStats], ["move", moved], ["layout", layout], ["stats edit", stats]] as const) assert.equal(key(p), k, name);
  });

  it("hiding a PUBLIC section, or changing a public field, is a public change", () => {
    const base = profile();
    const k = key(base);
    const film = structuredClone(base); film.design.hidden = ["film"];
    const bio = structuredClone(base); bio.data.bio = "A different story";
    const name = structuredClone(base); name.data.firstName = "Someone";
    const link = structuredClone(base); (link.data.highlightLinks as { url: string }[]).push({ url: GOOD, label: "New" } as never);
    for (const [label, p] of [["film hidden", film], ["bio", bio], ["name", name], ["new working film link", link]] as const) assert.notEqual(key(p), k, label);
  });

  it("a film row that does not work is not a public change", () => {
    const base = profile();
    const k = key(base);
    const broken = structuredClone(base); (broken.data.highlightLinks as unknown[]).push({ label: "Draft video", url: "http://example.com/x" });
    assert.equal(key(broken), k);
  });

  /** The review of an example, read from the visitor pages the preview really builds: the page, and one per fact without it. */
  const reviewOf = async (mutate: (e: Example) => void, look = "editorial") => {
    const profile = normalizeForEditing(withLook(look, mutate));
    const base = (await page(reviewBase(profile) as unknown as Example, "visitor")).doc;
    const variants: Partial<Record<ProbeKey, Document>> = {};
    for (const probe of reviewProbes(profile)) variants[probe.key] = (await page(probe.variant as unknown as Example, "visitor")).doc;
    return { review: publishPreview(profile, base, variants), base, profile };
  };

  it("lists real values, what the athlete hid, film rows that do not work, and what stays private", async () => {
    const { review } = await reviewOf((e) => {
      e.data.highlightLinks = [
        { id: idOf(1), label: "Same title", url: GOOD }, { id: idOf(2), label: "Same title", url: "" }, { id: idOf(3), label: "Same title", url: "http://example.com/x" }, { id: idOf(4), label: "", url: "" },
      ];
      e.design.hidden = ["details"];
    });
    assert.equal(review.checked, true);
    assert.ok(review.shown.includes("Jordan Bell"));
    assert.ok(review.shown.some((x) => /Football/.test(x)));
    assert.ok(review.shown.includes("1 film link"), `shown: ${review.shown.join("|")}`);
    assert.equal(review.notWorking, 2, "two rows have a title or a link but no working link; the fully empty row is not counted; duplicates by title are counted one by one");
    assert.deepEqual(review.byYou, ["Details (with your height and weight)"]);
    assert.ok(review.hidden.includes("stats") && review.hidden.includes("GPA and major"), review.hidden.join(","));
    assert.equal(review.needsName, false);
    assert.ok(!JSON.stringify(review).includes("00000000-0000-4000-8000"), "no row id");
  });

  for (const look of LOOKS) {
    it(`${look}: it promises only what that look's visitor page really shows (hidden Details)`, async () => {
      const { review, base } = await reviewOf((e) => { e.design.hidden = ["details"]; }, look);
      const copy = base.cloneNode(true) as Document;
      copy.querySelectorAll(".print-sheet,script,style").forEach((n) => n.remove());
      const text = copy.body.textContent ?? "";
      const line = review.shown.find((x) => /lb|6′|ft/.test(x)) ?? "";
      assert.equal(/6′1″/.test(text), /6′1″/.test(line), `height: page says ${/6′1″/.test(text)}, review says "${line}"`);
      assert.equal(/185/.test(text), /185 lb/.test(line), "weight");
      assert.equal(/Columbus/.test(text), review.shown.some((x) => /Columbus/.test(x)), "place");
    });
  }

  it("a number in a film title is not a weight, and a path in a film title is not a cover photo", async () => {
    const weight = await reviewOf((e) => { e.design.hidden = ["details"]; e.data.highlightLinks = [{ label: "185-yard reel", url: GOOD }]; });
    assert.ok(!weight.review.shown.some((x) => /185 lb/.test(x)), weight.review.shown.join("|"));
    const photo = await reviewOf((e) => { e.data.heroPhotoUrl = "https://evil.example/p.jpg"; e.data.highlightLinks = [{ label: "https://evil.example/p.jpg", url: GOOD }]; });
    assert.ok(!photo.review.shown.includes("Your cover photo"), photo.review.shown.join("|"));
  });

  it("an accepted cover photo IS listed, in every look, and a rejected one never is", async () => {
    for (const look of LOOKS) {
      const { review } = await reviewOf(() => undefined, look);
      assert.ok(review.shown.includes("Your cover photo"), `${look}: ${review.shown.join("|")}`);
    }
    const { review: rejected } = await reviewOf((e) => { e.data.heroPhotoUrl = "https://evil.example/p.jpg"; });
    assert.ok(!rejected.shown.includes("Your cover photo"));
  });

  it("a fact the athlete has not filled in is never listed, and one that is really on the page is", async () => {
    const { review } = await reviewOf((e) => { e.data.heightIn = null; e.data.weightLb = null; });
    assert.ok(!review.shown.some((x) => /lb|ft|6′/.test(x)));
    const full = await reviewOf(() => undefined, "cinematic");
    assert.ok(full.review.shown.some((x) => /6′1″/.test(x)) && full.review.shown.some((x) => /185 lb/.test(x)), full.review.shown.join("|"));
  });

  it("an address the renderer's input checks change is not promised as a film link", async () => {
    const { review } = await reviewOf((e) => { e.data.highlightLinks = [{ label: "Hidden character", url: "https://www.hudl.com/vi\u200bdeo/1" }, { label: "Plain", url: GOOD }]; });
    assert.ok(review.shown.some((x) => /film link/.test(x)));
    const { review: none } = await reviewOf((e) => { e.data.highlightLinks = [{ label: "Hidden character", url: "https://www.hudl.com/\u2060video/1" }]; });
    const claimed = Number(/(\d+) film link/.exec(none.shown.join("|"))?.[1] ?? 0);
    const real = (await page(withLook("editorial", (e) => { e.data.highlightLinks = [{ label: "Hidden character", url: "https://www.hudl.com/\u2060video/1" }]; }), "visitor")).doc.querySelectorAll("#film a[href]").length;
    assert.equal(claimed > 0, real > 0, "what the review claims is what the page has");
  });

  it("a number in the bio is not a fact the page shows: Editorial with Details hidden lists no weight", async () => {
    const { review } = await reviewOf((e) => { e.design.hidden = ["details"]; e.data.bio = "I weigh 185 lb and was born in Columbus. 6′1″ and growing."; });
    assert.ok(!review.shown.some((x) => /185 lb|6′1″/.test(x)), `shown: ${review.shown.join("|")}`);
  });

  const fakePage = (html: string): Document => new JSDOM(html).window.document;

  it("each film link on the page answers one row: eight rows sharing one address and one anchor are ONE link", () => {
    const e = withLook("editorial", (x) => { x.data.highlightLinks = Array.from({ length: 8 }, (_, i) => ({ label: `Same ${i}`, url: GOOD })); });
    const review = publishPreview(normalizeForEditing(e), fakePage(`<body><div id="film"><a href="${GOOD}">Watch</a></div></body>`));
    assert.ok(review.shown.includes("1 film link"), review.shown.join("|"));
    assert.equal(review.notWorking, 7);
    const two = publishPreview(normalizeForEditing(e), fakePage(`<body><div id="film"><a href="${GOOD}">a</a><a href="${GOOD}">b</a></div></body>`));
    assert.ok(two.shown.includes("2 film links"));
  });

  it("only the first eight rows count, before any are dropped: eight titles without links and a ninth valid one show nothing", async () => {
    const rowsIn = [...Array.from({ length: 8 }, (_, i) => ({ label: `Draft ${i}`, url: "" })), { label: "Ninth", url: GOOD }];
    const { review } = await reviewOf((e) => { e.data.highlightLinks = rowsIn; });
    assert.ok(!review.shown.some((x) => /film link/.test(x)), review.shown.join("|"));
    const real = (await page(withLook("editorial", (e) => { e.data.highlightLinks = rowsIn; }), "visitor")).doc.querySelectorAll("#film a[href]").length;
    assert.equal(real, 0, "and the real visitor page has none either");
    // the cap inside the review itself (the server would also cap): a page that DOES carry the ninth link is not believed
    const ninth = publishPreview(normalizeForEditing(withLook("editorial", (e) => { e.data.highlightLinks = rowsIn; })), fakePage(`<body><div id="film"><a href="${GOOD}">Ninth</a></div></body>`));
    assert.ok(!ninth.shown.some((x) => /film link/.test(x)), ninth.shown.join("|"));
    assert.equal(ninth.notWorking, 8, "the eight rows that count have titles and no link");
    assert.equal((capFilm(normalizeForEditing(withLook("editorial", (e) => { e.data.highlightLinks = rowsIn; }))).data.highlightLinks as unknown[]).length, 8);
  });

  it("a bio can not make a fact: a trailing invisible character, or a bio that is just the first name", async () => {
    const { review: zero } = await reviewOf((e) => { e.design.hidden = ["details"]; e.data.bio = "I weigh 185 lb.\u200b"; });
    assert.ok(!zero.shown.some((x) => /185 lb/.test(x)), zero.shown.join("|"));
    const { review: name } = await reviewOf((e) => { e.data.bio = "Jordan"; });
    assert.ok(name.shown.includes("Jordan Bell"), "the real name is still listed");
    assert.ok(name.shown.some((x) => /Your bio \(1 word\)/.test(x)), name.shown.join("|"));
  });

  it("with no visitor page to read, nothing is claimed as seen", () => {
    const review = publishPreview(normalizeForEditing(withLook("editorial")), null);
    assert.equal(review.checked, false);
    assert.deepEqual(review.shown, []);
    assert.equal(review.notWorking, 0);
  });

  it("a hidden section is never promised, and a page cannot go live without a first name (B04)", async () => {
    const { review } = await reviewOf((e) => { e.design.hidden = ["film", "story"]; e.data.firstName = "  "; });
    assert.ok(!review.shown.some((x) => /film link|bio \(/i.test(x)));
    assert.deepEqual(review.byYou, ["Your bio", "Film"]);
    assert.equal(review.needsName, true);
  });

  it("the review never changes the profile", () => {
    const p = normalizeForEditing(withLook("editorial"));
    const before = JSON.stringify(p);
    publishPreview(p, null);
    publicKeyOf(p, orderOf(p));
    assert.equal(JSON.stringify(p), before);
  });
});

describe("height is only ever what the athlete chose (B07)", () => {
  const p = (heightIn: unknown) => normalizeForEditing({ data: { firstName: "A", lastName: "B", slug: "ab", heightIn }, design: {} });
  it("feet first; inches wait for feet; clearing feet clears the height; nothing is guessed", () => {
    const { feet, inches } = writeHeightFeetForTests;
    assert.equal(inches(p(null), "7"), null, "inches first: nothing is stored, no 5 ft is invented");
    assert.equal(feet(p(null), "6"), 72, "6 ft, 0 in");
    assert.equal(inches(p(72), "1"), 73);
    assert.equal(feet(p(73), "5"), 61, "changing feet keeps the inches");
    assert.equal(feet(p(73), ""), null, "clearing feet clears the height");
    assert.equal(feet(p(73), "7"), 85);
  });
  it("is a pure function of the profile: it never edits it", () => {
    const profile = p(73);
    writeHeightFeetForTests.feet(profile, "5");
    assert.equal(profile.data.heightIn, 73);
    assert.ok(typeof setAt === "function");
  });
});
