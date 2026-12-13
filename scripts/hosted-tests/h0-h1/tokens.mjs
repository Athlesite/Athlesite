/**
 * Short-lived tokens for the H0/H1 test project, made in memory and never stored.
 *
 * Whoever holds a project's signing key can make a token for ANY role, including
 * service_role. A key used with real data must never be given to this code, or to the
 * publisher.
 */
import { createPrivateKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A new ES256 key in the form Supabase imports. */
export function newSigningKey() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    ...privateKey.export({ format: "jwk" }),
    kid: randomUUID(), alg: "ES256", use: "sig", key_ops: ["sign", "verify"], ext: true,
  };
}

export function mintToken({ key, kid, role, sub, seconds = 900 }) {
  if (!["h0_publisher", "authenticated"].includes(role)) throw new Error("role not allowed");
  // A negative lifetime makes the already-expired token that test H0-11 needs.
  if (!Number.isInteger(seconds) || Math.abs(seconds) > 3600) throw new Error("one hour at most");
  if (!kid || (role === "authenticated") !== Boolean(sub)) throw new Error("wrong arguments");
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    role, aud: role, iat: now + Math.min(seconds, 0), exp: now + seconds, ...(sub && { sub }),
  };
  const body = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode(claims)}`;
  const { kty, crv, x, y, d } = key;
  const signature = sign("sha256", Buffer.from(body), {
    key: createPrivateKey({ key: { kty, crv, x, y, d }, format: "jwk" }), dsaEncoding: "ieee-p1363",
  });
  return `${body}.${signature.toString("base64url")}`;
}

/** Tokens that must never be accepted. */
export function forgedTokens({ key, kid }) {
  const good = mintToken({ key, kid, role: "h0_publisher" }).split(".");
  const claims = JSON.parse(Buffer.from(good[1], "base64url").toString("utf8"));
  return {
    "signed with an unknown key": mintToken({ key: newSigningKey(), kid, role: "h0_publisher" }),
    "role edited after signing": [good[0], encode({ ...claims, role: "service_role" }), good[2]].join("."),
    "alg none": `${encode({ alg: "none", typ: "JWT" })}.${good[1]}.`,
  };
}
