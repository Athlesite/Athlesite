import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { DRAFT_BUCKET, startLocalBackend } from "./local-backend.mjs";

/**
 * The dev-only MODEL of the draft photo bucket in the local backend. It states the rules the approved M1b policies are meant
 * to have, so the app can be built against them. It is not Supabase Storage and proves nothing about it: that is gate H1-D.
 */

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const JPEG = Buffer.from("ffd8ffe000104a46494600", "hex");

describe("the local draft photo bucket (a model)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const token = async (role) => {
    const response = await fetch(`${backend.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: backend.identities[role].email, password: backend.identities[role].password }) });
    return (await response.json()).access_token;
  };
  const uid = (role) => backend.identities[role].id;
  const object = (role, name = "a.png") => `${uid(role)}/hero/${name}`;
  const call = (method, route, { as, body, type } = {}) =>
    fetch(`${backend.url}/storage/v1/object/${route}`, { method, headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(type ? { "content-type": type } : {}) }, body });
  const put = (path, as, body = PNG, type = "image/png", bucket = DRAFT_BUCKET.name) => call("POST", `${bucket}/${path}`, { as, body, type });
  const get = (path, as) => call("GET", `authenticated/${DRAFT_BUCKET.name}/${path}`, { as });

  test("an eligible owner uploads to their own hero folder, reads it back byte for byte, and deletes it", async () => {
    const a = await token("A");
    const path = object("A", "one.png");
    const up = await put(path, a);
    assert.equal(up.status, 200);
    assert.equal(backend.objects.has(path), true);
    const down = await get(path, a);
    assert.equal(down.status, 200);
    assert.equal(down.headers.get("content-type"), "image/png");
    assert.match(down.headers.get("cache-control") ?? "", /no-store/);
    assert.deepEqual(Buffer.from(await down.arrayBuffer()), PNG);
    assert.equal((await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a })).status, 200);
    assert.equal(backend.objects.has(path), false);
    assert.equal((await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a })).status, 404, "a second delete finds nothing");
  });

  test("nothing is ever overwritten, with or without the upsert header", async () => {
    const a = await token("A");
    const path = object("A", "keep.png");
    assert.equal((await put(path, a, PNG)).status, 200);
    assert.equal((await put(path, a, JPEG, "image/jpeg")).status, 409);
    const upsert = await fetch(`${backend.url}/storage/v1/object/${DRAFT_BUCKET.name}/${path}`, { method: "POST", headers: { authorization: `Bearer ${a}`, "content-type": "image/png", "x-upsert": "true" }, body: JPEG });
    assert.equal(upsert.status, 409);
    assert.deepEqual(backend.objects.get(path).bytes, PNG, "the first bytes are still there");
    await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a });
  });

  test("only JPEG, PNG and WebP, and at most 5 MB", async () => {
    const a = await token("A");
    for (const type of ["image/gif", "application/pdf", "image/svg+xml", "text/html", ""]) {
      assert.equal((await put(object("A", "t.bin"), a, PNG, type)).status, 415, type || "no type");
    }
    assert.equal((await put(object("A", "w.webp"), a, PNG, "image/webp; charset=binary")).status, 200, "a parameter on a good type is fine");
    assert.equal((await put(object("A", "big.png"), a, Buffer.alloc(DRAFT_BUCKET.maxBytes + 1), "image/png")).status, 413);
    assert.equal(backend.objects.has(object("A", "big.png")), false);
    assert.equal((await put(object("A", "ok.png"), a, Buffer.alloc(DRAFT_BUCKET.maxBytes), "image/png")).status, 200, "exactly 5 MB is allowed");
    for (const name of ["w.webp", "ok.png"]) await call("DELETE", `${DRAFT_BUCKET.name}/${object("A", name)}`, { as: a });
  });

  test("a path must be {your uid}/{hero|profile}/{plain file}: another folder, another slot, dots and extra levels are refused", async () => {
    const a = await token("A");
    for (const path of [object("B"), `${uid("A")}/other/a.png`, `${uid("A")}/hero/a/b.png`, `${uid("A")}/hero/..`, `${uid("A")}/hero/.`, `${uid("A")}/hero/a b.png`, `${uid("A")}/a.png`, "a.png", `${uid("A").toUpperCase()}/hero/a.png`]) {
      const answer = await put(path, a);
      assert.ok([403, 404].includes(answer.status), `${path} -> ${answer.status}`);
    }
    assert.deepEqual([...backend.objects.keys()].filter((key) => !key.startsWith(uid("A") + "/hero/")), []);
  });

  test("another account can neither read nor delete nor see that an object exists: it answers exactly as a missing one", async () => {
    const a = await token("A");
    const b = await token("B");
    const path = object("A", "mine.png");
    assert.equal((await put(path, a)).status, 200);
    const other = await get(path, b);
    const missing = await get(object("A", "nothing.png"), b);
    assert.equal(other.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(await other.json(), await missing.json(), "no difference to learn from");
    assert.equal((await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: b })).status, 404);
    assert.equal(backend.objects.has(path), true, "still there");
    assert.equal((await put(object("A", "forged.png"), b)).status, 403, "and B cannot write into A's folder");
    await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a });
  });

  test("anonymous, and a token that is not a session, are refused for every operation", async () => {
    const a = await token("A");
    const path = object("A", "anon.png");
    assert.equal((await put(path, a)).status, 200);
    for (const bad of [undefined, "not-a-token", "Bearer"]) {
      assert.equal((await put(object("A", "x.png"), bad)).status, 401);
      assert.equal((await get(path, bad)).status, 401);
      assert.equal((await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: bad })).status, 401);
    }
    assert.equal(backend.objects.has(path), true);
    await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a });
  });

  test("listing, signing a download, signing an upload, a public address, file details and the plain read are refused, to the owner too", async () => {
    const a = await token("A");
    const path = object("A", "closed.png");
    assert.equal((await put(path, a)).status, 200);
    const attempts = [
      ["POST", `list/${DRAFT_BUCKET.name}`, JSON.stringify({ prefix: `${uid("A")}/` })],
      ["POST", `sign/${DRAFT_BUCKET.name}/${path}`, JSON.stringify({ expiresIn: 60 })],
      ["POST", `sign/${DRAFT_BUCKET.name}`, JSON.stringify({ expiresIn: 60, paths: [path] })],
      ["POST", `upload/sign/${DRAFT_BUCKET.name}/${path}`, "{}"],
      ["GET", `public/${DRAFT_BUCKET.name}/${path}`],
      ["GET", `info/${DRAFT_BUCKET.name}/${path}`],
      ["GET", `${DRAFT_BUCKET.name}/${path}`],
      ["GET", `sign/${DRAFT_BUCKET.name}/${path}?token=x`],
      ["DELETE", `public/${DRAFT_BUCKET.name}/${path}`],
      ["PUT", `${DRAFT_BUCKET.name}/${path}`, PNG],
    ];
    for (const [method, route, body] of attempts) {
      const answer = await call(method, route, { as: a, body, type: body && body !== "{}" && typeof body !== "string" ? "image/png" : "application/json" });
      assert.ok([400, 403, 404, 405].includes(answer.status), `${method} ${route} -> ${answer.status}`);
      assert.notEqual(answer.status, 200);
    }
    assert.deepEqual(Buffer.from(await (await get(path, a)).arrayBuffer()), PNG, "the object is untouched by any of them");
    await call("DELETE", `${DRAFT_BUCKET.name}/${path}`, { as: a });
  });

  test("there is no other bucket: the published bucket, the legacy bucket and any other name do not exist here (and so no publisher)", async () => {
    const a = await token("A");
    for (const bucket of ["athlete-media-published", "athlete-media", "other"]) {
      assert.equal((await put(object("A", "p.png"), a, PNG, "image/png", bucket)).status, 404, bucket);
      assert.equal((await call("GET", `authenticated/${bucket}/${object("A", "p.png")}`, { as: a })).status, 404, bucket);
    }
  });

  test("an upload needs the restrictive retention rule: C (invited, not yet attested) and D (not invited) are refused; reading and deleting do not", async () => {
    for (const role of ["C", "D"]) {
      const t = await token(role);
      assert.equal((await put(object(role), t)).status, 403, `${role} cannot upload`);
      assert.equal(backend.objects.has(object(role)), false);
    }
    // C attests (the existing contract), and is then eligible.
    const c = await token("C");
    await backend.db.exec(`select set_config('request.jwt.claim.sub', '${uid("C")}', false); set role authenticated`);
    try { await backend.db.query("select public.initialize_adult_participation('2026-10-08', '2026-10-08', '2026-10-08')"); } finally { await backend.db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)"); }
    assert.equal((await put(object("C"), c)).status, 200);
    // Eligibility ends (the founder revokes the invitation): no new upload, but the owner still reads and deletes their own.
    await backend.db.exec("select private.revoke_pilot_invite('" + backend.identities.C.email + "')");
    assert.equal((await put(object("C", "two.png"), c)).status, 403, "no upload once eligibility ends");
    assert.equal((await get(object("C"), c)).status, 200, "the owner can still read their own");
    assert.equal((await call("DELETE", `${DRAFT_BUCKET.name}/${object("C")}`, { as: c })).status, 200, "and delete it");
  });

  test("the bucket's settings are the approved ones, and it is clearly a model", () => {
    assert.deepEqual(DRAFT_BUCKET, { name: "athlete-media-drafts", maxBytes: 5 * 1024 * 1024, types: ["image/jpeg", "image/png", "image/webp"] });
  });
});
