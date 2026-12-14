/**
 * Tests gate H0-14 against the local stand-in: what counts as proof that a revoked signing
 * key is refused, and what must never count. Says nothing about Supabase.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { startFakeSupabase } from "./fake-supabase.mjs";
import { runGates } from "./gates.mjs";
import { createClient } from "./requests.mjs";
import { checkRotation, classifyData, classifyStorage, rotationBaseline } from "./rotation.mjs";
import { loadSql } from "./run.mjs";
import { newSigningKey } from "./tokens.mjs";

const KEY = newSigningKey();

const storage = (status, statusCode, message, code) => ({ status, json: { statusCode, message, code } });
const data = (status, code, message) => ({ status, json: { code, message } });

const STORAGE_REFUSAL = storage(400, "403", "signature verification failed", "AccessDenied");
const STORAGE_NOT_FOUND = storage(400, "404", "Object not found", "NoSuchKey");
const DATA_REFUSAL = data(401, "PGRST301", "No suitable key or wrong key type");

describe("what an answer means", () => {
  const storageCases = [
    ["no-response", { status: 0 }],
    ["timeout-or-rate-limit", { status: 408 }],
    ["timeout-or-rate-limit", { status: 429 }],
    ["timeout-or-rate-limit", storage(400, "429", "slow down")],
    ["service-error", { status: 503 }],
    ["service-error", storage(503, "403", "signature verification failed")],
    ["service-error", storage(400, "500", "signature verification failed")],
    ["redirect-or-odd-status", { status: 302 }],
    ["wrong-address", { status: 404, json: { statusCode: 404, message: "Route GET:/x not found" } }],
    ["unrecognised", storage(400, "abc", "signature verification failed")],
    ["key-refused", STORAGE_REFUSAL],
    ["key-refused", storage(400, "403", "no applicable key found in the JSON Web Key Set")],
    ["file-not-found", STORAGE_NOT_FOUND],
    ["expired", storage(400, "403", '"exp" claim timestamp check failed')],
    ["other-refusal", storage(400, "403", "closed for now")],
    ["other-refusal", storage(400, "403", "JWT key set temporarily unavailable")],
    ["other-refusal", { status: 403 }],
    ["bad-request", storage(400, "400", "headers must have required property")],
    ["bad-request", { status: 400, json: {} }],
    ["unrecognised", storage(400, "409", "Duplicate")],
    ["accepted", { status: 200 }],
  ];
  test("Storage", () => {
    for (const [expected, response] of storageCases) {
      assert.equal(classifyStorage(response), expected, JSON.stringify(response));
    }
  });

  const dataCases = [
    ["no-response", { status: 0 }],
    ["timeout-or-rate-limit", { status: 429 }],
    ["service-error", { status: 503 }],
    ["service-error", data(500, "PGRST300", "Server lacks JWT secret")],
    ["service-error", data(401, "PGRST300", "Server lacks JWT secret")],
    ["key-refused", DATA_REFUSAL],
    ["other-refusal", data(401, "PGRST301", "Wrong or unsupported encoding algorithm")],
    ["other-refusal", data(401, "PGRST302", "Anonymous access is disabled")],
    ["expired", data(401, "PGRST303", "JWT expired")],
    ["other-refusal", { status: 401, json: { message: "Invalid API key" } }],
    ["permission-denied", data(401, "42501", "permission denied")],
    ["bad-request", data(404, "PGRST205", "no table")],
    ["bad-request", data(400, "PGRST100", "parse")],
    ["unrecognised", { status: 200, json: { message: "maintenance" } }],
    ["accepted", { status: 200, json: [] }],
  ];
  test("the Data API", () => {
    for (const [expected, response] of dataCases) {
      assert.equal(classifyData(response), expected, JSON.stringify(response));
    }
  });
});

/**
 * A project after a finished run. `answer` replaces the response to one of the check's
 * requests, so that each can be broken on its own.
 */
async function afterRun(work) {
  const broken = {};
  const project = await startFakeSupabase({ signingKey: KEY });
  try {
    const config = {
      baseUrl: project.baseUrl, projectRef: "a".repeat(20), region: "us-east-1",
      publishableKey: "sb_publishable_test", legacyAnonKey: "sb_publishable_test",
      imageResizing: true, signingKey: KEY, signingKeyId: KEY.kid,
    };
    const real = createClient(config, { timeout: 2_000 });
    const wrap = (api) => async (request, token) => {
      const name = request.url.includes("jwks") ? "keyList"
        : request.url.startsWith("/object/sign/") ? "signingWithoutToken"
        : `${api}${token ? "WithKey" : "WithoutToken"}`;
      const forced = broken[name];
      return forced ? { bytes: Buffer.alloc(0), ...forced } : real[api](request, token);
    };
    const client = { storage: wrap("storage"), data: wrap("data"), project: wrap("project") };
    let mark;
    const context = { config, db: project.db, client: real, sql: loadSql(), stopWithin: 300, pollEvery: 50 };
    const result = await runGates({ ...context, saveMark: (made) => { mark = made; } });
    assert.equal(result.H1, "PASS");
    return await work({ config, db: project.db, client, mark }, project, broken);
  } finally {
    await project.close();
  }
}

const record = async (context) => {
  const result = await rotationBaseline(context);
  assert.equal(result["H0-14-baseline"], "recorded", result.why.join("; "));
  return { ...context, baseline: result.baseline };
};

describe("the check against a project", () => {
  test("pass only after revocation, and fail while the key still works", async () => {
    await afterRun(async (context, project) => {
      const ready = await record(context);
      const before = await checkRotation(ready);
      assert.equal(before["H0-14"], "fail");
      assert.deepEqual(before.why, ["Storage still accepts the old key", "the Data API still accepts the old key"]);

      project.revokeKey();
      const after = await checkRotation(ready);
      assert.deepEqual([after["H0-14"], after.why], ["pass", []]);
      assert.equal(after.keyList.state, "absent");
      assert.doesNotMatch(JSON.stringify([before, after]), /eyJ|sb_publishable|127\.0\.0\.1|token=/);
    });
  });

  test("nothing but a clear refusal of the key passes", async () => {
    await afterRun(async (context, project, broken) => {
      const ready = await record(context);
      project.revokeKey();
      assert.equal((await checkRotation(ready))["H0-14"], "pass");

      const cases = [
        ["storageWithKey", { status: 0 }],
        ["storageWithKey", { status: 429 }],
        ["storageWithKey", storage(503, "403", "signature verification failed")],
        ["storageWithKey", storage(400, "403", "JWT key set temporarily unavailable")],
        ["storageWithKey", storage(400, "403", '"exp" claim timestamp check failed')],
        ["storageWithKey", { status: 400, json: {} }],
        ["dataWithKey", { status: 0 }],
        ["dataWithKey", data(503, "PGRST000", "could not connect")],
        ["dataWithKey", data(500, "PGRST300", "Server lacks JWT secret")],
        ["dataWithKey", data(401, "PGRST303", "JWT expired")],
        ["dataWithKey", data(401, "PGRST301", "something new")],
        ["storageWithoutToken", { status: 503 }],
        ["storageWithoutToken", storage(400, "403", "closed for now")],
        ["signingWithoutToken", { status: 0 }],
        ["dataWithoutToken", { status: 503 }],
        ["dataWithoutToken", data(401, "PGRST301", "No suitable key or wrong key type")],
        ["keyList", { status: 0 }],
        ["keyList", { status: 500 }],
        ["keyList", { status: 200, json: { keys: [] } }],
        ["keyList", { status: 200, json: { message: "?" } }],
        ["keyList", { status: 200, json: { keys: [{ kid: KEY.kid }] } }],
        ["keyList", { status: 200, json: { keys: [{ kid: "renamed", x: KEY.x, y: KEY.y }] } }],
      ];
      for (const [request, response] of cases) {
        broken[request] = response;
        const result = await checkRotation(ready);
        assert.equal(result["H0-14"], "inconclusive", `${request} ${JSON.stringify(response)}`);
        assert.ok(result.why.length > 0);
        delete broken[request];
      }
      // Missing only the file means the token got through: that is a failure, not a doubt.
      broken.storageWithKey = STORAGE_NOT_FOUND;
      assert.equal((await checkRotation(ready))["H0-14"], "fail");
    });
  });

  test("the baseline is recorded only when the key is shown to work", async () => {
    await afterRun(async (context, project, broken) => {
      const cases = [
        ["storageWithKey", STORAGE_REFUSAL],
        ["dataWithKey", DATA_REFUSAL],
        ["storageWithoutToken", { status: 503 }],
        ["signingWithoutToken", { status: 0 }],
        ["dataWithoutToken", { status: 500 }],
        ["keyList", { status: 200, json: { keys: [{ kid: "another" }] } }],
      ];
      for (const [request, response] of cases) {
        broken[request] = response;
        const result = await rotationBaseline(context);
        assert.equal(result["H0-14-baseline"], "refused", request);
        assert.equal(result.baseline, undefined);
        delete broken[request];
      }
      project.revokeKey();
      assert.equal((await rotationBaseline(context))["H0-14-baseline"], "refused", "a key already revoked");
    });
  });

  test("a swapped key, a swapped run or a missing baseline proves nothing", async () => {
    await afterRun(async (context, project) => {
      const ready = await record(context);
      project.revokeKey();
      const other = newSigningKey();
      for (const changed of [
        { ...ready, baseline: undefined },
        { ...ready, config: { ...ready.config, signingKey: other } },
        { ...ready, config: { ...ready.config, signingKeyId: "another" } },
        { ...ready, baseline: { ...ready.baseline, mark: "0".repeat(36) } },
      ]) {
        await assert.rejects(checkRotation(changed), /no baseline for this key/);
      }
      await assert.rejects(checkRotation({ ...ready, mark: "1".repeat(36) }), /nothing was changed/);
    });
  });

  test("an unexpected wording is shown, with anything long removed", async () => {
    await afterRun(async (context, project, broken) => {
      const ready = await record(context);
      project.revokeKey();
      const secret = "eyJhbGciOiJFUzI1NiJ9.abcdefghijklmnop";
      broken.storageWithKey = storage(400, "403", `key unknown ${secret} see https://example.com/x`, "AccessDenied");
      const result = await checkRotation(ready);
      const shown = result.requests.find((r) => r.name === "storageWithKey");
      assert.deepEqual(shown, {
        name: "storageWithKey", answer: "other-refusal", status: 400, inner: 403, code: "AccessDenied",
        message: "key unknown <long> see <address>",
      });
    });
  });
});
