/**
 * Makes one short-lived token for the H0/H1 test project. Prints the token only.
 *
 *   node mint-test-token.mjs <key.jwk.json> <kid> <role> <seconds> [sub]
 *
 * The key file must be the throwaway test project's. Whoever holds a project's signing
 * key can make a token for ANY role, including service_role, so a key used with real
 * data must never be given to this script, or to the publisher.
 */
import { readFileSync } from "node:fs";
import { createPrivateKey, sign } from "node:crypto";

const [file, kid, role, seconds, sub] = process.argv.slice(2);
const lifetime = Number(seconds);
// Negative lifetimes make the already-expired token that test H0-11 needs.
if (!["h0_publisher", "authenticated"].includes(role)) throw new Error("role not allowed");
if (!Number.isInteger(lifetime) || lifetime < -3600 || lifetime > 3600) throw new Error("one hour at most");
if (!kid || (role === "authenticated") !== Boolean(sub)) throw new Error("wrong arguments");

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const body = [
  encode({ alg: "ES256", kid, typ: "JWT" }),
  encode({ role, aud: role, iat: now + Math.min(lifetime, 0), exp: now + lifetime, ...(sub && { sub }) }),
].join(".");
const key = createPrivateKey({ key: JSON.parse(readFileSync(file, "utf8")), format: "jwk" });
const signature = sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" });
process.stdout.write(`${body}.${signature.toString("base64url")}\n`);
