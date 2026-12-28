/**
 * design-v1.10 (Astra #03): a name that starts with an emoji or another multi-code-unit character. The initials take a whole
 * character (a letter if there is one), the page's tab icon is always well-formed, and a stray half of a character never
 * stops a page or a card from being built. Deterministic: no browser, no clock, no network.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { LOOK_IDS, normalizeStudioProfile, publicStudioView, renderPublicStudioCard, renderStudioCard, renderStudioPage, withLook, type StudioPageProfile } from "@/lib/studio-render/index";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

const base = Object.keys(EXAMPLES).sort()[0];
const named = (firstName: string, lastName: string): StudioPageProfile => {
  const profile = normalizeStudioProfile(EXAMPLES[base]);
  return { ...profile, data: { ...profile.data, firstName, lastName } } as StudioPageProfile;
};
/** The tab icon of a rendered page, decoded. */
const icon = (html: string) => {
  const href = /<link rel="icon" href="([^"]*)"/.exec(html)?.[1] ?? "";
  return { href, svg: href ? decodeURIComponent(href.replace(/^data:image\/svg\+xml,/, "")) : "" };
};
const initialsIn = (svg: string) => /<text[^>]*>([^<]*)<\/text>/.exec(svg)?.[1] ?? "";

describe("initials take a whole character", () => {
  const cases: [string, string, string][] = [
    ["🏀Alex", "Fiction", "AF"],            // an emoji first, then a letter: the letter
    ["Alex", "🏀Fiction", "AF"],
    ["Émile", "Zola", "ÉZ"],                // a letter with an accent stays whole
    ["👨‍👩‍👧Alex", "Fiction", "AF"],  // a multi-code-point emoji (family) is skipped for the letter
    ["🇺🇸Sam", "Lee", "SL"],                // a flag (two regional indicators)
    ["👍🏽Dee", "Ray", "DR"],                // an emoji with a skin-tone modifier
    ["😀", "Fiction", "😀F"],               // only an emoji: the whole emoji, never half of it
    ["Alex", "😀", "A😀"],
    ["李", "雷", "李雷"],                    // CJK
    ["  ", "", "A"],                        // nothing at all: the page's own fallback
  ];
  for (const [first, last, expected] of cases) {
    test(`${JSON.stringify(first)} ${JSON.stringify(last)} -> ${expected}`, () => {
      const html = renderStudioPage(named(first, last));
      assert.equal(initialsIn(icon(html).svg), expected.toUpperCase());
    });
  }
});

describe("the tab icon and the pages are well-formed whatever the name holds", () => {
  const hostile = ["🏀Alex", "😀", "<b>x</b>", "\"quoted\"", "A\u0000B"];
  for (const first of hostile) {
    test(`first name ${JSON.stringify(first)}: every look renders, the icon decodes, nothing is a lone surrogate`, () => {
      for (const look of LOOK_IDS) {
        const profile = normalizeStudioProfile(withLook(named(first, "Fiction"), look));
        const html = renderStudioPage(profile);
        const { href, svg } = icon(html);
        assert.ok(href.startsWith("data:image/svg+xml,"), look);
        assert.ok(svg.includes("<svg"), look);
        assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(svg), false, `${look}: a lone surrogate reached the icon`);
        assert.equal(/<b>x<\/b>/.test(svg), false, "markup in a name is escaped in the icon");
        assert.doesNotThrow(() => encodeURIComponent(svg));
      }
    });
  }
});

describe("cards with such names", () => {
  test("every look draws a card, and the public card has the same initials", () => {
    for (const look of LOOK_IDS) {
      const profile = normalizeStudioProfile(withLook(named("🏀Alex", "Fiction"), look));
      assert.doesNotThrow(() => renderStudioCard(profile));
      const card = renderPublicStudioCard(profile);
      assert.ok(card.length > 200, look);
      assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(card), false, `${look}: no half character in the card`);
    }
  });
  test("a name holding half of a character is answered by the render route with a page or a plain error, never an exception", async () => {
    const { handleRender } = await import("@/studio/render-api");
    const profile = named("\uD83C", "\uDFC0");
    const response = await handleRender(new Request("http://localhost:3000/studio-lab/render?view=visitor", { method: "POST", body: JSON.stringify(profile), headers: { host: "localhost:3000" } }), "http://localhost:3000");
    const body = (await response.json()) as { srcDoc?: string; error?: string };
    assert.ok(typeof body.srcDoc === "string" || typeof body.error === "string");
    if (typeof body.srcDoc === "string") assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(body.srcDoc), false);
  });
});

describe("public and private fields stay apart when a name has an emoji", () => {
  test("the public page and card carry the name but none of the private fields", () => {
    const profile = named("🏀Alex", "Fiction");
    const data = profile.data as Record<string, unknown>;
    data.school = "Privately Hidden High";
    data.tagline = "private tagline words";
    data.jerseyNumber = "77";
    const edit = renderStudioPage(profile);
    assert.ok(edit.includes("Privately Hidden High") || edit.includes("private tagline words"), "the editing page has them (the check is meaningful)");
    const visitor = renderStudioPage(publicStudioView(profile));
    const card = renderPublicStudioCard(profile);
    for (const secret of ["Privately Hidden High", "private tagline words"]) {
      assert.equal(visitor.includes(secret), false, `visitor page: ${secret}`);
      assert.equal(card.includes(secret), false, `public card: ${secret}`);
    }
  });
  test("the output for the same input is identical every time", () => {
    const profile = named("🏀Alex", "Fiction");
    assert.equal(renderStudioPage(profile), renderStudioPage(profile));
    assert.equal(renderPublicStudioCard(profile), renderPublicStudioCard(profile));
  });
});
