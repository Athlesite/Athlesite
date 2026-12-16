import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import StudioPage from "@/app/(dev)/studio-lab/studio/page";

const original = process.env.NODE_ENV;
const setEnv = (v: string | undefined) => {
  if (v === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
  else (process.env as Record<string, string | undefined>).NODE_ENV = v;
};
afterEach(() => setEnv(original));

describe("the Studio page is development only", () => {
  it("answers 404 before reading the request or loading any athlete, outside development", async () => {
    for (const env of ["production", "test", undefined, "Development"]) {
      setEnv(env);
      // `headers()` would throw outside a request, so reaching it would show up as a different error.
      await assert.rejects(() => StudioPage({ searchParams: Promise.resolve({}) }), /notFound/, String(env));
    }
  });
});
