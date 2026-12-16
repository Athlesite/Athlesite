import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { JSDOM } from "jsdom";

import { handleRender } from "@/dev/studio-lab/render-api";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

const ORIGIN = "http://localhost:3000";
const FIXED_NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const render = async (slug: string, view: "edit" | "visitor") => {
  const response = await handleRender(
    new Request(ORIGIN + "/studio-lab/render?view=" + view, { method: "POST", body: JSON.stringify(EXAMPLES[slug]), headers: { host: "localhost:3000" } }),
    ORIGIN,
    () => FIXED_NOW
  );
  assert.equal(response.status, 200);
  return new JSDOM(((await response.json()) as { srcDoc: string }).srcDoc).window.document;
};

describe("design-v1.3 is what the Studio runs", () => {
  const css = readFileSync("src/dev/studio-lab/static/base.css", "utf8");
  const js = readFileSync("src/dev/studio-lab/static/site.js", "utf8");
  const manifest = JSON.parse(readFileSync("src/dev/studio-lab/static-manifest.json", "utf8")) as { source: string; files: Record<string, string> };

  it("the copied site files are v1.3's: a calmer Calm, the slow-phone navigation fix, the coach sheet's print styles", () => {
    assert.match(manifest.source, /design-v1\.3 \(7408451/);
    assert.ok(/html\[data-motion=calm\] main \*[^{]*\{animation:none!important\}/.test(css), "Calm: nothing inside the page animates");
    assert.ok(css.includes("@keyframes calm-in"), "Calm: one soft fade of the whole page");
    assert.ok(css.includes("@media print") && css.includes(".print-sheet") && css.includes("size:letter"), "the coach sheet prints on one US Letter page");
    assert.ok(css.includes(".foot-updated"), "the Updated line");
    assert.ok(js.includes("afterEntrances") && js.includes("getAnimations"), "the navigation is measured again once the entrances have finished");
    assert.equal(Object.keys(manifest.files).length, 8);
  });

  it("the coach sheet is on every page, hidden on screen, with a QR code that names the athlete's link", async () => {
    for (const view of ["edit", "visitor"] as const) {
      const doc = await render("jordan-bell", view);
      const sheet = doc.querySelector("aside.print-sheet")!;
      assert.ok(sheet, view);
      assert.equal(sheet.getAttribute("aria-hidden"), "true");
      assert.match(sheet.textContent ?? "", /Jordan Bell/);
      const qr = sheet.querySelector("svg[role=img]")!;
      assert.ok(qr, "QR code");
      assert.equal(qr.getAttribute("aria-label"), "QR code for athlesite.com/jordanbell");
      assert.ok(!sheet.querySelector("script, iframe, a[href^=javascript]"));
    }
  });

  it("the visitor's coach sheet and page say only what a published page may; the edit view still shows the athlete everything", async () => {
    const visitor = (await render("jordan-bell", "visitor")).querySelector("aside.print-sheet")!.textContent ?? "";
    const edit = (await render("jordan-bell", "edit")).querySelector("aside.print-sheet")!.textContent ?? "";
    assert.match(edit, /GPA/);
    assert.match(edit, /3\.6/);
    assert.ok(!/GPA/.test(visitor), "a private fact is not on the visitor's sheet");
  });

  it("'Updated Month Year' reaches the coach sheet in the visitor preview, from the clock it is given, and never in the edit view", async () => {
    const visitor = await render("jordan-bell", "visitor");
    assert.match(visitor.querySelector(".ps-note")?.textContent ?? "", /Updated December 2026/);
    const edit = await render("jordan-bell", "edit");
    assert.ok(!/Updated/.test(edit.querySelector(".ps-note")?.textContent ?? ""));
    // Observation for Willy, true of the approved v1.3 renderer itself (the ported code is hash-equal to it): the
    // footer line (.foot-updated) is written only by the renderer's default footer, and the five looks all write
    // their own footers, so on the page itself the date does not appear; only the coach sheet carries it.
    assert.equal(visitor.querySelector(".foot-updated"), null);
  });

  it("the link-preview tags are in the page and say only public things", async () => {
    const doc = await render("jordan-bell", "visitor");
    assert.equal(doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content"), "Athlesite");
    assert.equal(doc.querySelector('meta[name="twitter:card"]')?.getAttribute("content"), "summary");
    assert.ok(!doc.querySelector('meta[property="og:image"], meta[property="og:url"]'), "no image or address is invented before there is a route for them");
    const description = doc.querySelector('meta[name="description"]')!.getAttribute("content")!;
    assert.ok(!/3\.6|GPA|@/.test(description), description);
  });
});
