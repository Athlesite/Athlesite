import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { normalizeStudioProfile, publicStudioView, renderPublicStudioCard, renderStudioCard, renderStudioPage } from "./index.ts";
import { EXAMPLES } from "./ported/mock-athletes.ts";

/** design-v1.11/v1.12 rendering corrections, over all five looks: jersey numbers, Highlight's cover fallback, long names. */
const LOOKS = ["cinematic", "editorial", "highlight", "portrait", "prospect"];
const NO_NUMBER = ["track", "swimming", "golf", "tennis"];
type Example = { data: Record<string, unknown>; design: Record<string, unknown> };
const make = (look: string, data: Record<string, unknown> = {}, layout: Record<string, unknown> = {}) => {
  const e = structuredClone(EXAMPLES["jordan-bell"]) as unknown as Example;
  Object.assign(e.data, data);
  e.design = { ...e.design, look, palette: "", type: "", layout };
  return normalizeStudioProfile(e);
};
// The test number is one nothing else on a page can contain by chance, and it is searched for in the words only.
const words = (html: string) => html.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ");
const everyRender = (p: ReturnType<typeof make>) => ({
  visitor: renderStudioPage(p, {}),
  editor: renderStudioPage(p, { prompts: true }),
  card: renderStudioCard(p),
  publicCard: renderPublicStudioCard(p),
});

describe("a sport without jersey numbers never shows one", () => {
  for (const look of LOOKS) {
    it(look, () => {
      const worn = everyRender(make(look, { sport: "football", jerseyNumber: "937" }));
      assert.ok(Object.values(worn).some((html) => words(html).includes("937")), "sanity: a football page shows the number somewhere");
      for (const sport of NO_NUMBER) {
        const profile = make(look, { sport, jerseyNumber: "937" });
        for (const [where, html] of Object.entries(everyRender(profile))) assert.doesNotMatch(words(html), /937/, `${sport} ${where}`);
        assert.equal(profile.data.jerseyNumber, "937", "the value is kept for if they switch back");
        assert.doesNotMatch(JSON.stringify(publicStudioView(profile).data), /937/);
      }
    });
  }
});

describe("Highlight draws Sideline for a cover that is not one of its own", () => {
  it("for every other look's cover id, and for nonsense, in the page and on the card", () => {
    const sideline = make("highlight", {}, { cover: "sideline" });
    const want = { page: renderStudioPage(sideline, {}), card: renderStudioCard(sideline) };
    assert.match(want.page, /sl-letters/);
    assert.match(want.card, /ac-cv-sideline/);
    for (const cover of ["stacked", "split", "nonsense"]) {
      const profile = make("highlight", {}, { cover });
      // The attribute that records the choice may differ; what is drawn may not.
      assert.match(renderStudioPage(profile, {}), /sl-letters/, cover);
      assert.match(renderStudioCard(profile), /ac-cv-sideline/, cover);
    }
  });
  it("and a Highlight cover that was chosen is kept", () => {
    assert.doesNotMatch(renderStudioCard(make("highlight", {}, { cover: "block" })), /ac-cv-sideline/);
  });
});

describe("long names", () => {
  const first = "Alexandrianne-Christina";
  const last = "Montgomery-Worthingtonsson";
  for (const look of LOOKS) {
    it(`${look}: the whole name is on the page and the cards`, () => {
      const profile = make(look, { firstName: first, lastName: last });
      for (const [where, html] of Object.entries(everyRender(profile))) {
        const text = words(html).replace(/\s+/g, " ").toLowerCase();
        assert.ok(text.includes(first.toLowerCase()) && text.includes(last.toLowerCase()), where);
      }
      const page = renderStudioPage(profile, {});
      // Cinematic and Highlight set the two names in their own boxes, which site.js can stack; the others wrap as text.
      if (look === "cinematic" || look === "highlight") assert.match(page, /class="hero-name[^"]*"[^>]*>\s*<span/);
      else assert.match(page, /class="hero-name/);
    });
  }
  it("the page ships the script and rule that fit them (measured in a browser, not here)", () => {
    const page = renderStudioPage(make("highlight", { firstName: first, lastName: last }), {});
    assert.match(page, /site\.js/);
    assert.match(page, /base\.css/);
  });
});
