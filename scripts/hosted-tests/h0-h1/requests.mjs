/**
 * One function per kind of request the gates send, and how to read its answer.
 * Paths and methods follow the installed @supabase/storage-js.
 */
import { createHash, createHmac } from "node:crypto";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hmac = (key, text) => createHmac("sha256", key).update(text).digest();

/** AWS Signature Version 4, which Storage's S3 endpoint requires. */
export function signatureV4({
  method, path, query = "", headers, payloadHash, region, service, date, accessKey, secretKey,
}) {
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  const canonical = [
    method, path, query, ...names.map((name) => `${name}:${headers[name]}`), "", signed, payloadHash,
  ].join("\n");
  const day = date.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = [day, region, service, "aws4_request"].reduce(hmac, `AWS4${secretKey}`);
  const signature = hmac(key, ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n")).toString("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
}

/** A valid 1x1 PNG, made different by text after its end. */
export const photo = (text) =>
  Buffer.concat([
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    ),
    Buffer.from(text),
  ]);

const PNG = { "content-type": "image/png" };
export const json = (body) => ({
  headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const pair = (from, to) =>
  json({
    bucketId: from.bucket, sourceKey: from.path, destinationBucket: to.bucket, destinationKey: to.path,
  });
const base64 = (text) => Buffer.from(text).toString("base64");

const upload = ({ bucket, path }, bytes, upsert) => ({
  method: "POST", url: `/object/${bucket}/${path}`,
  headers: { ...PNG, "x-upsert": String(upsert) }, body: bytes,
});

/** The first argument is { bucket, path }. For the two lists, `path` is the folder. */
export const REQUESTS = {
  upload: (at, { bytes = photo("new") } = {}) => upload(at, bytes, false),
  upsert: (at, { bytes = photo("new") } = {}) => upload(at, bytes, true),
  replace: (at) => ({
    method: "PUT", url: `/object/${at.bucket}/${at.path}`, headers: PNG, body: photo("replaced"),
  }),
  download: (at) => ({ method: "GET", url: `/object/authenticated/${at.bucket}/${at.path}` }),
  // The address the app's own library uses to download.
  libraryDownload: (at) => ({ method: "GET", url: `/object/${at.bucket}/${at.path}` }),
  head: (at) => ({ method: "HEAD", url: `/object/${at.bucket}/${at.path}` }),
  info: (at) => ({ method: "GET", url: `/object/info/${at.bucket}/${at.path}` }),
  transform: (at) => ({
    method: "GET", url: `/render/image/authenticated/${at.bucket}/${at.path}?width=10`,
  }),
  sign: (at) => ({
    method: "POST", url: `/object/sign/${at.bucket}/${at.path}`, ...json({ expiresIn: 60 }),
  }),
  signMany: (at) => ({
    method: "POST", url: `/object/sign/${at.bucket}`, ...json({ expiresIn: 60, paths: [at.path] }),
  }),
  list: (at, { search = "" } = {}) => ({
    method: "POST", url: `/object/list/${at.bucket}`,
    ...json({ prefix: at.path, search, limit: 100, offset: 0 }),
  }),
  listV2: (at) => ({
    method: "POST", url: `/object/list-v2/${at.bucket}`, ...json({ prefix: at.path, limit: 100 }),
  }),
  remove: (at) => ({ method: "DELETE", url: `/object/${at.bucket}`, ...json({ prefixes: [at.path] }) }),
  removeOne: (at) => ({ method: "DELETE", url: `/object/${at.bucket}/${at.path}` }),
  signUpload: (at) => ({ method: "POST", url: `/object/upload/sign/${at.bucket}/${at.path}`, ...json({}) }),
  copy: (at, { to }) => ({ method: "POST", url: "/object/copy", ...pair(at, to) }),
  move: (at, { to }) => ({ method: "POST", url: "/object/move", ...pair(at, to) }),
  resumable: (at) => ({
    method: "POST", url: "/upload/resumable",
    headers: {
      "tus-resumable": "1.0.0", "upload-length": "100", "x-upsert": "false",
      "upload-metadata":
        `bucketName ${base64(at.bucket)},objectName ${base64(at.path)},contentType ${base64("image/png")}`,
    },
  }),
  s3: (at) => ({ method: "PUT", url: `/s3/${at.bucket}/${at.path}`, headers: PNG, body: photo("s3"), s3: true }),

  publicDownload: (at) => ({ method: "GET", url: `/object/public/${at.bucket}/${at.path}` }),
  publicTransform: (at) => ({ method: "GET", url: `/render/image/public/${at.bucket}/${at.path}?width=10` }),

  listBuckets: () => ({ method: "GET", url: "/bucket" }),
  createBucket: (at) => ({
    method: "POST", url: "/bucket", ...json({ id: at.bucket, name: at.bucket, public: true }),
  }),
  publishBucket: (at) => ({
    method: "PUT", url: `/bucket/${at.bucket}`, ...json({ id: at.bucket, name: at.bucket, public: true }),
  }),
  hideBucket: (at) => ({
    method: "PUT", url: `/bucket/${at.bucket}`, ...json({ id: at.bucket, name: at.bucket, public: false }),
  }),
  emptyBucket: (at) => ({ method: "POST", url: `/bucket/${at.bucket}/empty`, ...json({}) }),
  deleteBucket: (at) => ({ method: "DELETE", url: `/bucket/${at.bucket}`, ...json({}) }),
};

const noVerdict = (status) =>
  status < 200 || (status >= 300 && status < 400) || status === 408 || status === 429 || status >= 500;

/**
 * Storage's answer: `access`, `refused`, `duplicate` or `unclear`.
 *
 * Only an answer that is about permission counts as refused. Storage often sends
 * HTTP 400 with the real status in the body, and answers 200 to a list, bulk sign or
 * delete that policy reduced to nothing. A bad request, an unknown address, a timeout,
 * a rate limit or a server error says nothing about permissions.
 */
export function readAnswer(kind, { status, json: body }) {
  if (noVerdict(status)) return "unclear";
  if (status >= 400) {
    // HEAD has no body to explain itself.
    if (kind === "head") return [400, 401, 403, 404].includes(status) ? "refused" : "unclear";
    const inner = Number(body?.statusCode) || status;
    const text = [body?.error, body?.code, body?.message].join(" ");
    if (/\bRoute \w+:/.test(text) || noVerdict(inner)) return "unclear";
    // Says a file is in the way, not that the caller may not write.
    if (inner === 409 || /duplicate|already ?exists/i.test(text)) return "duplicate";
    if ([401, 403, 404].includes(inner) || /\bjw[st]\b|"exp"/i.test(text)) return "refused";
    return "unclear";
  }
  const some = (list) => (Array.isArray(list) ? (list.length > 0 ? "access" : "refused") : "unclear");
  if (["list", "listBuckets", "remove"].includes(kind)) return some(body);
  if (kind === "listV2") {
    return Array.isArray(body?.objects) && Array.isArray(body?.folders)
      ? some([...body.objects, ...body.folders]) : "unclear";
  }
  if (kind === "signMany") {
    return Array.isArray(body) ? some(body.filter((item) => item.signedURL)) : "unclear";
  }
  return "access";
}

/**
 * Storage said that no key of the project matches the token's signature. Only these exact
 * messages count, and only with a status that fits. A failure to fetch keys, an expired
 * token or any other wording is not proof that a key was revoked.
 */
const KEY_REFUSED = [
  "signature verification failed",
  "no applicable key found in the JSON Web Key Set",
];
export function keyRefused({ status, json: body }) {
  const inner = body?.statusCode === undefined ? status : Number(body.statusCode);
  return [400, 401, 403].includes(status) && [401, 403].includes(inner) && KEY_REFUSED.includes(body?.message);
}

/** Storage's ordinary answer for a file that is missing or closed to the caller. */
export const fileNotFound = ({ status, json: body }) =>
  [400, 404].includes(status) && Number(body?.statusCode) === 404 && body?.message === "Object not found";

/** The Data API's answer. It names its own errors, so anything else is unclear. */
export function readDataAnswer({ status, json: body }) {
  if (noVerdict(status)) return "unclear";
  if (status < 400) return Array.isArray(body) && body.length === 0 ? "refused" : "access";
  return status === 401 || /^(PGRST\w+|42501)$/.test(body?.code) ? "refused" : "unclear";
}

/** Sends requests to the configured project only, and follows no redirect. */
export function createClient(config, { timeout = 15_000 } = {}) {
  async function send(prefix, { method, url, headers = {}, body, s3 }, token) {
    const address = new URL(`${config.baseUrl}${prefix}${url}`);
    const sent = { apikey: config.publishableKey, ...headers };
    if (token) sent.authorization = `Bearer ${token}`;
    if (s3) {
      const date = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
      const payloadHash = sha256(body);
      const amz = {
        "x-amz-content-sha256": payloadHash, "x-amz-date": date,
        "x-amz-security-token": token ?? config.legacyAnonKey,
      };
      const authorization = signatureV4({
        method, path: address.pathname, headers: { host: address.host, ...amz }, payloadHash, date,
        region: config.region, service: "s3", accessKey: config.projectRef, secretKey: config.legacyAnonKey,
      });
      Object.assign(sent, amz, { authorization });
    }
    try {
      const response = await fetch(address, {
        method, headers: sent, body, redirect: "manual", signal: AbortSignal.timeout(timeout),
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      let parsed;
      try {
        parsed = JSON.parse(bytes.toString("utf8"));
      } catch {
        parsed = undefined;
      }
      return { status: response.status, bytes, json: parsed };
    } catch {
      return { status: 0, bytes: Buffer.alloc(0), json: undefined };
    }
  }
  return {
    storage: (request, token) => send("/storage/v1", request, token),
    data: (request, token) => send("/rest/v1", request, token),
    project: (request, token) => send("", request, token),
  };
}
