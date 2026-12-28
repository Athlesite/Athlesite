import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handleRender } from "@/studio/render-api";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

const ORIGIN = "http://localhost:3000";
const idOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** The page, as text, for a profile whose film rows carry ids. */
async function page(view: "edit" | "visitor", look?: string): Promise<{ html: string; ids: string[] }> {
  const example = structuredClone(EXAMPLES["jordan-bell"]) as { data: { highlightLinks: Record<string, unknown>[] }; design: Record<string, unknown> };
  example.data.highlightLinks = [
    { id: idOf(1), label: "Season highlights", url: "https://www.hudl.com/video/1" },
    { id: idOf(2), label: "Camp reel", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    { id: idOf(3), label: "No link yet", url: "" },
  ];
  if (look) example.design.look = look;
  const response = await handleRender(
    new Request(ORIGIN + "/studio-lab/render?view=" + view, { method: "POST", body: JSON.stringify(example), headers: { host: "localhost:3000" } }),
    ORIGIN
  );
  assert.equal(response.status, 200, view);
  return { html: ((await response.json()) as { srcDoc: string }).srcDoc, ids: [idOf(1), idOf(2), idOf(3)] };
}

describe("a film row's id is the Studio's own bookkeeping: it never reaches a page", () => {
  for (const look of ["cinematic", "editorial", "highlight", "portrait", "prospect"]) {
    for (const view of ["edit", "visitor"] as const) {
      it(`${look}, ${view}: not in the page, its print sheet or its share tags, and the titles and links still show`, async () => {
        const { html, ids } = await page(view, look);
        for (const id of ids) assert.ok(!html.includes(id), `${id} leaked`);
        assert.ok(!html.includes("00000000-0000-4000-8000"), "no part of an id");
        assert.ok(html.includes("Season highlights"), "the rows themselves still render");
        assert.ok(html.includes("https://www.hudl.com/video/1"));
      });
    }
  }
});
