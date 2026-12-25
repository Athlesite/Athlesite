import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalBackend, LOCAL_EMAIL } from "./local-backend.mjs";

/** The Studio lab's local backend: real SQL behind a stand-in Auth, on this machine only. */
describe("the local backend", () => {
  let backend;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const call = (path, { method = "GET", token, body, origin, headers = {} } = {}) =>
    fetch(backend.url + path, { method, headers: { apikey: backend.key, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(origin ? { origin } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const signIn = async (role, password = backend.identities[role].password) => {
    const response = await call("/auth/v1/token?grant_type=password", { method: "POST", body: { email: backend.identities[role].email, password } });
    return { response, session: response.ok ? await response.json() : null };
  };

  test("listens on 127.0.0.1 only, and its two athletes are fictional and shaped as the lab expects", () => {
    assert.match(backend.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    for (const role of ["A", "B"]) assert.match(backend.identities[role].email, LOCAL_EMAIL);
    assert.notEqual(backend.identities.A.password, backend.identities.B.password);
    assert.ok(backend.identities.A.password.length >= 32);
  });

  test("a password sign-in returns a session the client library can use, and a wrong password is refused", async () => {
    const { session } = await signIn("A");
    assert.ok(session.access_token && session.refresh_token && session.expires_in > 0 && session.user.id);
    const wrong = await signIn("A", "not the password");
    assert.equal(wrong.response.status, 400);
    assert.equal((await wrong.response.json()).error_code, "invalid_credentials");
  });

  test("the signed-in athlete reads all of their own draft, and only theirs", async () => {
    const a = (await signIn("A")).session;
    const cols = "draft_id,revision,slug,bio,first_name,design_settings,highlight_links";
    const mine = await (await call(`/rest/v1/athlete_profile_drafts?select=${cols}&owner_user_id=eq.${a.user.id}&limit=2`, { token: a.access_token })).json();
    assert.equal(mine.length, 1);
    assert.equal(mine[0].slug, "lab-avery");
    assert.equal(typeof mine[0].design_settings, "object");
    const all = await (await call(`/rest/v1/athlete_profile_drafts?select=slug`, { token: a.access_token })).json();
    assert.deepEqual(all.map((r) => r.slug), ["lab-avery"], "row-level security shows nobody else's");
    const unknown = await call(`/rest/v1/athlete_profile_drafts?select=password`, { token: a.access_token });
    assert.equal(unknown.status, 400);
  });

  test("a save is the real function's: it moves the revision, and a stale one is a 409 PT409", async () => {
    const a = (await signIn("A")).session;
    const row = (await (await call(`/rest/v1/athlete_profile_drafts?select=draft_id,revision&owner_user_id=eq.${a.user.id}`, { token: a.access_token })).json())[0];
    const ok = await call("/rest/v1/rpc/save_profile_draft", { method: "POST", token: a.access_token, body: { p_draft_id: row.draft_id, p_expected_revision: row.revision, p_changes: { bio: "saved from the test" } } });
    assert.equal(ok.status, 200);
    const stale = await call("/rest/v1/rpc/save_profile_draft", { method: "POST", token: a.access_token, body: { p_draft_id: row.draft_id, p_expected_revision: row.revision, p_changes: { bio: "late" } } });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, "PT409");
  });

  test("another tab's edit moves the revision under the first, and revoking ends the session and its refresh", async () => {
    const b = (await signIn("B")).session;
    const state = async () => (await (await call(`/__lab/state?email=${encodeURIComponent(backend.identities.B.email)}`)).json());
    const before = (await state()).revision;
    await call(`/__lab/other-tab?email=${encodeURIComponent(backend.identities.B.email)}`, { method: "POST", body: { bio: "from another tab" } });
    assert.equal((await state()).revision, before + 1);
    assert.equal((await call("/auth/v1/user", { token: b.access_token })).status, 200);
    await call(`/__lab/revoke?email=${encodeURIComponent(backend.identities.B.email)}`);
    assert.equal((await call("/auth/v1/user", { token: b.access_token })).status, 403);
    const refresh = await call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: b.refresh_token } });
    assert.equal(refresh.status, 400);
    assert.equal((await call("/rest/v1/rpc/participation_status", { method: "POST", token: b.access_token, body: {} })).status, 401);
  });

  test("answers a page on this machine, and no page from anywhere else", async () => {
    const preflight = await call("/rest/v1/rpc/save_profile_draft", { method: "OPTIONS", origin: "http://localhost:3219", headers: { "access-control-request-method": "POST", "access-control-request-headers": "apikey, authorization, content-type, content-profile" } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:3219");
    assert.equal(preflight.headers.get("access-control-allow-credentials"), null, "no cookies are ever invited");
    for (const origin of ["https://example.com", "http://evil.localhost.example.com:3000", "https://localhost:3000"]) {
      assert.equal((await call("/auth/v1/user", { origin })).status, 403, origin);
    }
  });

  test("records what was asked of it by method and path only: never a token, a password or a body", async () => {
    await signIn("A");
    const text = JSON.stringify(backend.seen);
    assert.equal(text.includes(backend.identities.A.password), false);
    assert.equal(text.includes("Bearer"), false);
    assert.ok(backend.seen.every((entry) => Object.keys(entry).sort().join() === "method,path"));
  });
});
