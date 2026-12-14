/**
 * Gate H0-14: after the test signing key is revoked, is a token it signed refused?
 *
 * Two read-only steps. `rotationBaseline` runs BEFORE any key change and records that the
 * local key is the one the project accepts. `checkRotation` runs after the revocation.
 *
 * Three answers, never two. PASS needs both APIs to refuse the key by their own words for an
 * unknown key, with the services shown to be working. FAIL means a request with the old token
 * still succeeds. An answer that a caller without any token would also get, such as "not
 * found" or "permission denied", does not show that. Everything else, such as no answer, a server error, a bad request or wording not
 * seen before, is INCONCLUSIVE and proves nothing either way.
 */
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { CONTROL_FILE, proveTestProject } from "./gates.mjs";
import { REQUESTS } from "./requests.mjs";
import { mintToken } from "./tokens.mjs";

/** Exact messages seen on the hosted service for a token no key of the project matches. */
const STORAGE_KEY_REFUSED = [
  "signature verification failed",
  "no applicable key found in the JSON Web Key Set",
];
const DATA_KEY_REFUSED = "No suitable key or wrong key type";

/** Says nothing about tokens or permissions. Undefined if the status might. */
function noVerdict(status) {
  if (status === 0) return "no-response";
  if (status === 408 || status === 429) return "timeout-or-rate-limit";
  if (status >= 500) return "service-error";
  if (status < 200 || (status >= 300 && status < 400)) return "redirect-or-odd-status";
  return undefined;
}

export function classifyStorage({ status, json: body }) {
  const outer = noVerdict(status);
  if (outer) return outer;
  // Storage often sends HTTP 400 and puts the real status in the body.
  const inner = body?.statusCode === undefined ? status : Number(body.statusCode);
  if (status < 300) return "accepted";
  const message = String(body?.message ?? "");
  if (/\bRoute \w+:/.test(message)) return "wrong-address";
  const within = Number.isFinite(inner) ? noVerdict(inner) : "unrecognised";
  if (within) return within;
  // Both statuses must fit: a 404 or 422 carrying these words is something else.
  if ([400, 401, 403].includes(status) && [401, 403].includes(inner) && STORAGE_KEY_REFUSED.includes(message)) {
    return "key-refused";
  }
  if (inner === 404 && message === "Object not found") return "file-not-found";
  if (/"exp"|expired/i.test(message)) return "expired";
  if (inner === 401 || inner === 403) return "other-refusal";
  if (inner === 400 || inner === 422) return "bad-request";
  return "unrecognised";
}

export function classifyData({ status, json: body }) {
  const outer = noVerdict(status);
  if (outer) return outer;
  if (status < 300) return Array.isArray(body) ? "accepted" : "unrecognised";
  const code = String(body?.code ?? "");
  // The API reached the database, so it had accepted the token.
  if (code === "42501") return "permission-denied";
  if (code === "PGRST300") return "service-error";
  if (status === 401 && code === "PGRST301" && body?.message === DATA_KEY_REFUSED) return "key-refused";
  if (code === "PGRST303") return "expired";
  if (status === 401 || status === 403) return "other-refusal";
  if (status === 400 || status === 404) return "bad-request";
  return "unrecognised";
}

/** Enough to diagnose an unexpected answer, and nothing that could be a secret. */
function seen(name, answer, response) {
  const body = response.json ?? {};
  const code = String(body.code ?? body.error_code ?? "");
  const message = String(body.message ?? "")
    .replace(/https?:\/\/\S+/g, "<address>")
    .replace(/\S{20,}/g, "<long>")
    .slice(0, 80);
  const inner = Number(body.statusCode);
  return {
    name, answer, status: response.status,
    ...(Number.isFinite(inner) && { inner }),
    ...(/^[A-Za-z0-9_]{1,40}$/.test(code) && { code }),
    ...(message && { message }),
  };
}

function localKey(config) {
  const { kty, crv, x, y, d } = config.signingKey;
  const open = createPublicKey(createPrivateKey({ key: { kty, crv, x, y, d }, format: "jwk" })).export({ format: "jwk" });
  return {
    kid: config.signingKeyId, x: open.x, y: open.y,
    fingerprint: createHash("sha256").update(`${open.x}.${open.y}`).digest("hex"),
  };
}

/** `published`, `absent` or `unavailable`, from the project's public key list. */
async function keyList(client, key) {
  const response = await client.project({ method: "GET", url: "/auth/v1/.well-known/jwks.json" });
  const keys = response.status === 200 && Array.isArray(response.json?.keys) ? response.json.keys : null;
  // A list without any key cannot show that one key in particular was removed.
  if (!keys || keys.length === 0) return { state: "unavailable", status: response.status };
  const there = keys.some((k) => k.kid === key.kid || (k.x === key.x && k.y === key.y));
  return { state: there ? "published" : "absent", status: response.status };
}

/** The same requests before and after, so that only the key's standing differs. */
async function observe({ config, db, client }) {
  const [live] = await db.query(
    `select c.path from h0h1.copies c join storage.objects o on o.name = c.path and o.bucket_id = 'h1-published'
     where c.published and c.state = 'live' order by c.path limit 1`
  );
  const control = await db.query(
    "select 1 as found from storage.objects where bucket_id = $1 and name = $2", [CONTROL_FILE.bucket, CONTROL_FILE.path]
  );
  if (!live || control.length === 0) throw new Error("the photos of a finished run are missing; run the gates first");

  const key = localKey(config);
  const token = mintToken({
    key: config.signingKey, kid: config.signingKeyId, role: "authenticated",
    sub: "00000000-0000-4000-8000-000000000014",
  });
  const canary = { method: "GET", url: "/h0_canary?select=note" };
  const answers = {
    storageWithKey: [classifyStorage, await client.storage(REQUESTS.download(CONTROL_FILE), token)],
    storageWithoutToken: [classifyStorage, await client.storage(REQUESTS.download(CONTROL_FILE))],
    signingWithoutToken: [
      classifyStorage, await client.storage(REQUESTS.sign({ bucket: "h1-published", path: live.path })),
    ],
    dataWithKey: [classifyData, await client.data(canary, token)],
    dataWithoutToken: [classifyData, await client.data(canary)],
  };
  const is = {};
  const requests = Object.entries(answers).map(([name, [classify, response]]) => {
    is[name] = classify(response);
    return seen(name, is[name], response);
  });
  return { key, is, list: await keyList(client, key), requests };
}

/** Both APIs answer as they should to a caller with no token. */
const controls = (is) => [
  ["Storage did not answer the request without a token as expected", is.storageWithoutToken === "file-not-found"],
  ["signing without a token did not work", is.signingWithoutToken === "accepted"],
  ["the Data API did not answer the request without a token as expected", is.dataWithoutToken === "permission-denied"],
];
const unmet = (checks) => checks.filter(([, ok]) => !ok).map(([why]) => why);

/** Run before any key change. Records nothing unless the local key is shown to be accepted. */
export async function rotationBaseline({ config, db, client, mark }) {
  await proveTestProject(db, mark);
  const { key, is, list, requests } = await observe({ config, db, client });
  const why = unmet([
    ["the local key is not in the project's key list", list.state === "published"],
    ["Storage did not accept a token from the local key", is.storageWithKey === "accepted"],
    ["the Data API did not accept a token from the local key", is.dataWithKey === "accepted"],
    ...controls(is),
  ]);
  return {
    "H0-14-baseline": why.length === 0 ? "recorded" : "refused",
    why, keyList: list, requests,
    ...(why.length === 0 && {
      baseline: { mark, kid: key.kid, fingerprint: key.fingerprint, at: new Date().toISOString() },
    }),
  };
}

/** Run after a founder has revoked the old key; the settings must still hold it. */
export async function checkRotation({ config, db, client, mark, baseline }) {
  await proveTestProject(db, mark);
  const current = localKey(config);
  if (!baseline || baseline.mark !== mark || baseline.kid !== current.kid || baseline.fingerprint !== current.fingerprint) {
    throw new Error("no baseline for this key and this run; a result would prove nothing");
  }
  const { is, list, requests } = await observe({ config, db, client });
  const through = [
    ["Storage still accepts the old key", is.storageWithKey === "accepted"],
    ["the Data API still accepts the old key", is.dataWithKey === "accepted"],
  ].filter(([, open]) => open).map(([why]) => why);
  const unproven = unmet([
    [`Storage did not say the key is unknown (${is.storageWithKey})`, is.storageWithKey === "key-refused"],
    [`the Data API did not say the key is unknown (${is.dataWithKey})`, is.dataWithKey === "key-refused"],
    [`the key list is ${list.state}; a cached list can lag by 20 minutes`, list.state === "absent"],
    ...controls(is),
  ]);
  const verdict = through.length > 0 ? "fail" : unproven.length > 0 ? "inconclusive" : "pass";
  return {
    "H0-14": verdict,
    why: verdict === "fail" ? through : unproven,
    baselineRecordedAt: baseline.at, keyList: list, requests,
  };
}
