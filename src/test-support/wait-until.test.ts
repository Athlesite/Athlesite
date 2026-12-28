import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { waitUntil } from "@/test-support/wait-until";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("waitUntil", () => {
  it("fails clearly, with what it waited for and what it saw, instead of carrying on", async () => {
    let carriedOn = false;
    await assert.rejects(
      async () => {
        await waitUntil(() => false, { what: "the conflict banner", tick, ms: 30, observe: () => "saved" });
        carriedOn = true;
      },
      { message: "timed out after 30 ms waiting for the conflict banner; observed: saved" }
    );
    assert.equal(carriedOn, false);
  });

  it("returns as soon as the condition holds, ticking no further", async () => {
    let ticks = 0;
    await waitUntil(() => ticks === 3, { what: "three ticks", tick: async () => { ticks += 1; } });
    assert.equal(ticks, 3);
  });

  it("passes on an error from the condition itself", async () => {
    await assert.rejects(waitUntil(() => { throw new Error("broken condition"); }, { what: "x", tick }), /broken condition/);
  });
});
