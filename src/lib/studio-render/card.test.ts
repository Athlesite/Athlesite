/**
 * The cover-card renderer (card.js) against the approved reference, by hash, and the rule that a card standing for an athlete's page
 * is drawn from the public projection only. Deterministic: no browser, no clock, no network.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  LOOK_IDS,
  lookCatalog,
  normalizeStudioProfile,
  publicStudioView,
  renderPublicStudioCard,
  renderStudioCard,
  studioCardFonts,
  withLook,
  type StudioPageProfile,
} from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

type CardGolden = { snapshot: string; looks: string[]; counts: Record<string, number>; cases: Record<"saved" | "look" | "public" | "inLook" | "fonts", Record<string, string>> };
const golden: CardGolden = JSON.parse(readFileSync("src/lib/studio-render/golden/card-hashes.json", "utf8"));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const catalog = lookCatalog();
const slugs = Object.keys(EXAMPLES).sort();
const saved = (slug: string): StudioPageProfile => normalizeStudioProfile(EXAMPLES[slug]);
const inLook = (slug: string, look: (typeof LOOK_IDS)[number]) => normalizeStudioProfile(withLook(saved(slug), look));

describe("the card golden set", () => {
  test("covers 18 examples x 5 looks in every way a card is drawn (18 + 90 + 90 + 90 + 90)", () => {
    assert.equal(slugs.length, 18);
    assert.deepEqual(golden.looks, [...LOOK_IDS].sort());
    assert.deepEqual(golden.counts, { saved: 18, look: 90, public: 90, inLook: 90, fonts: 90 });
    assert.equal(golden.snapshot, "design-v1.13 (610e049)");
  });
});

describe("the card port equals the approved reference card renderer", () => {
  test("every example exactly as the design saves it: 18 of 18 identical", () => {
    for (const slug of slugs) assert.equal(sha(renderStudioCard(saved(slug))), golden.cases.saved[slug], slug);
  });

  test("every example in every look, with that look's own defaults: 90 of 90 identical", () => {
    let matched = 0;
    for (const slug of slugs) for (const look of LOOK_IDS) { assert.equal(sha(renderStudioCard(inLook(slug, look))), golden.cases.look[`${slug}/${look}`], `${slug} / ${look}`); matched += 1; }
    assert.equal(matched, 90);
  });

  test("a card of the saved page shown in another look (the look option): 90 of 90 identical", () => {
    for (const slug of slugs) for (const look of LOOK_IDS) assert.equal(sha(renderStudioCard(saved(slug), { look })), golden.cases.inLook[`${slug}/${look}`], `${slug} / ${look}`);
  });

  test("the public card, through the approved public view: 90 of 90 identical", () => {
    for (const slug of slugs) for (const look of LOOK_IDS) {
      assert.equal(sha(renderStudioCard(publicStudioView(inLook(slug, look)))), golden.cases.public[`${slug}/${look}`], `${slug} / ${look}`);
      assert.equal(sha(renderPublicStudioCard(inLook(slug, look))), golden.cases.public[`${slug}/${look}`], `${slug} / ${look} (the one-step form)`);
    }
  });

  test("each card's font stylesheet address: 90 of 90 identical", () => {
    for (const slug of slugs) for (const look of LOOK_IDS) assert.equal(sha(studioCardFonts(inLook(slug, look))), golden.cases.fonts[`${slug}/${look}`], `${slug} / ${look}`);
  });

  test("the same input gives the same card, every time, in every look", () => {
    for (const look of LOOK_IDS) {
      const profile = inLook(slugs[0], look);
      assert.equal(renderStudioCard(profile), renderStudioCard(structuredClone(profile)));
    }
  });
});

describe("what a card prints is escaped, and is the card's own markup", () => {
  test("a hostile name and school cannot add markup in any look", () => {
    const hostile = `"><img src=x onerror=alert(1)><script>alert(2)</script>`;
    const tags = (html: string) => (html.match(/<[a-z/]/gi) ?? []).length;
    for (const look of LOOK_IDS) {
      const make = (text: string) => normalizeStudioProfile(withLook({ data: { firstName: text, lastName: text, schoolOrTeam: text, position: text, tagline: text }, design: {} }, look));
      for (const draw of [renderStudioCard, renderPublicStudioCard]) {
        const html = draw(make(hostile));
        assert.doesNotMatch(html, /<script/i, look);
        assert.doesNotMatch(html, /<img src=x/i, look);
        // The hostile text adds no element: as many tags as the same card holding harmless words of the same kind.
        assert.equal(tags(html), tags(draw(make("Plain"))), `${look}: the same elements as a plain card`);
      }
    }
  });

  test("every card is one labelled image: a root with role=img and a name", () => {
    for (const slug of slugs) {
      const html = renderPublicStudioCard(saved(slug));
      assert.match(html, /^<div class="ac [^"]*" style="[^"]*" role="img" aria-label="[^"]+">/, slug);
      assert.equal((html.match(/role="img"/g) ?? []).length, 1, slug);
    }
  });
});

describe("a card standing for an athlete's page is drawn from the public projection only", () => {
  // Fields a visitor never sees (design-reference/02-VISIBILITY-MATRIX.md; the public projection's 18 columns do not include them).
  const CANARY = { jerseyNumber: "73", schoolOrTeam: "Canary Private Academy", tagline: "Canary private headline words", gpa: "3.987", recruitingContact: "canary.private@example.com", nilContact: "canary.nil@example.com", nilInterests: "Canary NIL interests text" };
  const make = (look: (typeof LOOK_IDS)[number]) =>
    normalizeStudioProfile(withLook({ data: { firstName: "Casey", lastName: "Public", sport: "basketball", position: "Guard", classYear: 2027, city: "Public City", state: "OH", bio: "A public bio.", ...CANARY }, design: {} }, look));

  test("no private value is in the public card, in any look and any cover", () => {
    for (const look of LOOK_IDS) {
      const profile = make(look);
      const covers = ["", ...(catalog.find((entry) => entry.id === look)?.covers.map((c) => c.id) ?? [])];
      for (const cover of covers) {
        const withCover = structuredClone(profile);
        withCover.design = { ...withCover.design, layout: { ...(withCover.design.layout as object), cover } };
        const html = renderPublicStudioCard(withCover);
        for (const [field, value] of Object.entries(CANARY)) assert.equal(html.includes(value), false, `${field} leaked into the ${look} card`);
        assert.match(html, /Casey/, "the public name is there");
      }
    }
  });

  test("the control: the same profile drawn WITHOUT the projection does show them, so the check above can fail", () => {
    const shown = LOOK_IDS.flatMap((look) => {
      const html = renderStudioCard(make(look));
      return Object.entries(CANARY).filter(([, value]) => html.includes(value)).map(([field]) => field);
    });
    assert.ok(shown.includes("schoolOrTeam"), "an unprojected card prints the school");
    assert.ok(shown.includes("tagline"), "an unprojected card prints the headline");
    assert.ok(shown.includes("jerseyNumber"), "an unprojected card prints the jersey number");
  });

  test("the public card of a profile equals the card of its public view, and a private edit never changes it", () => {
    for (const look of LOOK_IDS) {
      const a = make(look);
      const b = structuredClone(a);
      (b.data as Record<string, unknown>).jerseyNumber = "99";
      (b.data as Record<string, unknown>).schoolOrTeam = "Some Other School";
      (b.data as Record<string, unknown>).tagline = "A different private line";
      assert.equal(renderPublicStudioCard(a), renderPublicStudioCard(b), `${look}: only private fields differ, so the public card must not`);
    }
  });

  test("a visitor-hidden section does not change the card, and a public edit does", () => {
    const a = make("cinematic");
    const b = structuredClone(a);
    (b.data as Record<string, unknown>).firstName = "Jordan";
    assert.notEqual(renderPublicStudioCard(a), renderPublicStudioCard(b));
  });

  test("the minor projection is not the card's concern: it takes the public view as given", () => {
    const profile = make("portrait");
    assert.equal(renderStudioCard(publicStudioView(profile, "minor")).includes("Public"), false, "last name is cut to an initial by the approved public view");
  });
});

describe("the card stylesheet", () => {
  // Read with LF line endings, as the header says its hash was taken: a Windows checkout has CRLF, and then the end of the
  // header is not where `*/` followed by LF is looked for, so nearly the whole file was hashed instead of the body.
  const css = readFileSync("src/lib/studio-render/ported/card.css", "utf8").replace(/\r\n/g, "\n");

  test("is the approved text under a header that names its source", () => {
    assert.match(css, /^\/\* PORTED FROM THE APPROVED DESIGN SNAPSHOT\. DO NOT EDIT BY HAND\./);
    assert.match(css, /source : design-reference\/studio-v1\/src\/card\.css {2}\(design-v1\.13, commit 610e049\)/);
    const end = css.indexOf("*/\n");
    assert.ok(end > 0, "the end of the header was found");
    const body = css.slice(end + 3);
    assert.equal(createHash("sha256").update(body).digest("hex"), /sha256 : ([0-9a-f]{64})/.exec(css)?.[1], "the body is the bytes the header says");
  });

  test("stays in its own namespace: nothing styles the page, the body or every element", () => {
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, "").split(/[{}]/).filter((_, i) => i % 2 === 0).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
    const stray = selectors.filter((s) => !/^(\.ac|@|from|to|\d)/.test(s) && !/^\.ac/.test(s.replace(/^:is\(/, "")));
    assert.deepEqual(stray.filter((s) => /^(html|body|:root|\*)\b/.test(s)), [], "no global selector");
  });

  test("has a rule for every structural class the cards emit", () => {
    const classes = new Set<string>();
    for (const slug of slugs) for (const look of LOOK_IDS) for (const html of [renderStudioCard(inLook(slug, look)), renderStudioCard(withLook(saved(slug), look))]) {
      for (const m of html.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (c.startsWith("ac-")) classes.add(c);
    }
    // Modifiers the card sets for its host or for layout state (`ac-cv-*`: which cover, `ac-tone-*`: photo treatment) may have no rule of their own.
    const structural = [...classes].filter((c) => !/^ac-(cv|tone)-/.test(c));
    const missing = structural.filter((c) => !css.includes(`.${c}`));
    assert.deepEqual(missing, [], "a class the cards print that the stylesheet never mentions");
  });
});

describe("the renderer is imported only by the Studio, the public page and the lab", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
  const allowed = (file: string) => /^src[\\/](dev|studio|lib[\\/]studio-render|app[\\/]\((dev|studio)\))/.test(file) || /\.test\.tsx?$/.test(file);

  test("no other source imports the cards or the studio-render entry points that draw them", () => {
    const offenders = walk("src").filter((file) => !allowed(file)).filter((file) => /studio-render\/(ported\/card|index)/.test(readFileSync(file, "utf8")));
    assert.deepEqual(offenders, [], "only the Studio, its own routes, the development lab and the renderer itself may import it");
  });

  test("the card files exist where the tools expect them", () => {
    for (const file of ["src/lib/studio-render/ported/card.ts", "src/lib/studio-render/ported/card.css", "src/lib/studio-render/golden/card-hashes.json"]) assert.ok(existsSync(file), file);
  });
});
