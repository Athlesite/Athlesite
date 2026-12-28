import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localOrigin, resolveLabConfig } from "@/dev/studio-lab/local/config";

const GOOD = { mode: "local", url: "http://127.0.0.1:54329", publishableKey: "local-lab-publishable-0123456789abcdef" };
const resolve = (settings: unknown, env: Record<string, string | undefined> = {}) => resolveLabConfig({ settings, env });
const refused = (settings: unknown, env: Record<string, string | undefined> = {}) => {
  const result = resolve(settings, env);
  assert.equal(result.ok, false, JSON.stringify(settings));
  return result.ok ? "" : result.reason;
};

describe("the lab configuration accepts one local setup, and nothing else", () => {
  it("accepts this machine on a port, with a plain key", () => {
    assert.deepEqual(resolve(GOOD), { ok: true, mode: "local", url: GOOD.url, key: GOOD.publishableKey });
    assert.equal(resolve({ ...GOOD, url: "http://localhost:3500" }).ok, true);
  });

  it("refuses a missing, unreadable or malformed file", () => {
    for (const settings of [null, undefined, "x", 4, [], {}, { mode: "local" }]) refused(settings);
  });

  it("refuses anything but exactly a mode, an address and a key", () => {
    refused({ ...GOOD, extra: "x" });
    refused({ mode: GOOD.mode, url: GOOD.url });
    refused({ ...GOOD, serviceKey: "x" });
  });

  it("refuses hosted mode by name, and every mode it does not know", () => {
    assert.match(refused({ ...GOOD, mode: "hosted" }), /Hosted mode is not available/);
    for (const mode of ["", "production", "LOCAL", 1, null, "local "]) refused({ ...GOOD, mode });
  });

  it("refuses every address that is not this machine on a port", () => {
    for (const url of [
      "https://abcdefghijklmnopqrst.supabase.co", "https://127.0.0.1:54329", "http://127.0.0.1", "http://127.0.0.1:80",
      "http://127.0.0.1:99999", "http://example.com:54329", "http://localhost.evil.com:54329", "http://127.0.0.1.evil.com:54329",
      "http://[::1]:54329", "http://0.0.0.0:54329", "http://192.168.1.5:54329", "http://127.0.0.1:54329/rest/v1",
      "http://127.0.0.1:54329/?x=1", "http://user:pw@127.0.0.1:54329", "http://127.0.0.1:54329#x", "ftp://127.0.0.1:54329",
      "127.0.0.1:54329", "", 5, null, "http://localhost:3000@evil.com:54329",
    ]) refused({ ...GOOD, url });
  });

  it("refuses a hosted Supabase address even when it is dressed as local", () => {
    for (const url of ["http://localhost.supabase.co:54329", "http://127.0.0.1.supabase.com:54329"]) refused({ ...GOOD, url });
  });

  it("refuses a key that is empty, spaced, secret or a signed token", () => {
    for (const publishableKey of ["", "short", "has a space in it", "sb_secret_abcdefghijklmnop", "aaaa.bbbb.cccc", 7, null, "x".repeat(300)]) refused({ ...GOOD, publishableKey });
  });

  it("refuses when any second source of lab configuration is set (ambiguity)", () => {
    for (const name of ["STUDIO_LAB_MODE", "STUDIO_LAB_URL", "STUDIO_LAB_HOSTED_URL", "STUDIO_LAB_SUPABASE_URL", "STUDIO_LAB_PROJECT_REF"]) {
      assert.match(refused(GOOD, { [name]: "x" }), /second source/);
    }
    assert.equal(resolve(GOOD, { STUDIO_LAB_MODE: "" }).ok, true, "an empty variable says nothing");
  });

  it("the asset folder setting is not a backend setting: it does not refuse a valid local configuration, and weakens nothing", () => {
    const withAssets = { STUDIO_LAB_ASSET_ROOT: "C:/somewhere/design-ref/studio-v1/assets" };
    assert.deepEqual(resolve(GOOD, withAssets), { ok: true, mode: "local", url: GOOD.url, key: GOOD.publishableKey });
    // It does not open a door: any other lab variable, alongside it, is still ambiguity, and the address rules are unchanged.
    assert.match(refused(GOOD, { ...withAssets, STUDIO_LAB_URL: "https://x.supabase.co" }), /second source/);
    assert.match(refused({ ...GOOD, url: "https://abcdefghijklmnopqrst.supabase.co" }, withAssets), /machine/);
    assert.match(refused({ ...GOOD, mode: "hosted" }, withAssets), /Hosted mode is not available/);
  });

  it("never connects to the app's own project, and otherwise ignores the app's environment", () => {
    assert.match(refused(GOOD, { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54329" }), /app's own project/);
    const decoy = { NEXT_PUBLIC_SUPABASE_URL: "https://decoyproject.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_decoy" };
    assert.deepEqual(resolve(GOOD, decoy), { ok: true, mode: "local", url: GOOD.url, key: GOOD.publishableKey }, "the app's values are never the lab's");
  });

  it("a refusal never repeats what it was given", () => {
    const secret = "SECRET-VALUE-123456";
    for (const settings of [{ ...GOOD, publishableKey: "sb_secret_" + secret }, { ...GOOD, url: "http://" + secret + ".example.com:5000" }, { ...GOOD, mode: secret }, { ...GOOD, [secret]: 1 }]) {
      assert.equal(refused(settings).includes(secret), false);
    }
  });

  it("spells an address one way", () => {
    assert.equal(localOrigin("http://127.0.0.1:54329/"), "http://127.0.0.1:54329");
    assert.equal(localOrigin("http://LOCALHOST:3000/"), "http://localhost:3000");
  });
});
