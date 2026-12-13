import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { unpublishOwnProfile } from "./unpublish.mjs";

/**
 * A MODEL of the database, not the database: it encodes the two facts from the migrations that
 * matter here. Direct UPDATE is filtered by the Phase 1b retention policy (no rows, no error), and
 * `unpublish_own_profile()` is not. Nothing here proves either on a live project.
 */
function fakeProject({ approved, published = true, rowPresent = true, tokenUid = "owner-1" }) {
  const rows = new Map();
  if (rowPresent) rows.set("owner-1", { owner_user_id: "owner-1", is_published: published });
  rows.set("owner-2", { owner_user_id: "owner-2", is_published: true });

  const calls = [];
  const reply = (status, json) => ({ reachable: true, status, ok: status < 300, parsed: true, json });

  const api = async (path, { method = "GET" } = {}) => {
    calls.push(`${method} ${path.split("?")[0]}`);

    if (path === "/auth/v1/user") return reply(200, { id: tokenUid });

    if (path === "/rest/v1/rpc/unpublish_own_profile") {
      const row = rows.get(tokenUid);
      if (row) row.is_published = false;
      return reply(200, Boolean(row));
    }

    const uid = new URL(path, "http://x").searchParams.get("owner_user_id")?.replace("eq.", "");
    const visible = uid === tokenUid && rows.has(uid) ? [rows.get(uid)] : [];
    if (method === "PATCH") {
      if (!approved) return reply(200, []);
      visible.forEach((row) => (row.is_published = false));
    }
    return reply(200, visible.map((row) => ({ ...row })));
  };

  return { api, rows, calls };
}

const run = (project, uid = "owner-1", token = "t") => unpublishOwnProfile({ api: project.api, token, uid });

describe("unpublishing before deletion", () => {
  for (const approved of [true, false]) {
    const who = approved ? "with approved participation" : "without approved participation";

    test(`unpublishes an owner ${who}`, async () => {
      const project = fakeProject({ approved });
      assert.deepEqual(await run(project), { ok: true, status: 200 });
      assert.equal(project.rows.get("owner-1").is_published, false);
      assert.equal(project.rows.get("owner-2").is_published, true);
    });
  }

  test("never PATCHes the table", async () => {
    const project = fakeProject({ approved: false });
    await run(project);
    assert.deepEqual(project.calls, [
      "GET /auth/v1/user",
      "POST /rest/v1/rpc/unpublish_own_profile",
      "GET /rest/v1/athlete_profiles",
    ]);
  });

  test("running it again succeeds", async () => {
    const project = fakeProject({ approved: false });
    await run(project);
    assert.equal((await run(project)).ok, true);
  });

  test("a token for another account changes nothing", async () => {
    const project = fakeProject({ approved: true, tokenUid: "owner-2" });
    assert.equal((await run(project)).ok, false);
    assert.equal(project.rows.get("owner-2").is_published, true);
    assert.deepEqual(project.calls, ["GET /auth/v1/user"]);
  });

  test("no token or no uid makes no request at all", async () => {
    for (const [uid, token] of [["owner-1", null], ["", "t"]]) {
      const project = fakeProject({ approved: true });
      assert.equal((await run(project, uid, token)).ok, false);
      assert.deepEqual(project.calls, []);
    }
  });

  test("a missing row is not reported as unpublished", async () => {
    assert.equal((await run(fakeProject({ approved: true, rowPresent: false }))).ok, false);
  });

  test("success needs the read-back, not just the RPC's answer", async () => {
    const project = fakeProject({ approved: true });
    const bad = [
      { reachable: false, status: null, parsed: false, json: null },
      { reachable: true, status: 200, parsed: true, json: [] },
      { reachable: true, status: 200, parsed: true, json: [{ owner_user_id: "owner-1", is_published: true }] },
    ];
    for (const response of bad) {
      const api = async (path, options) =>
        path.startsWith("/rest/v1/athlete_profiles") ? response : project.api(path, options);
      assert.equal((await unpublishOwnProfile({ api, token: "t", uid: "owner-1" })).ok, false);
    }
  });

  test("a failed or unexpected RPC response stops before the read-back", async () => {
    for (const response of [
      { status: 401, parsed: true, json: { message: "no" } },
      { status: 200, parsed: true, json: false },
      { status: null, parsed: false, json: null },
    ]) {
      const calls = [];
      const api = async (path) => {
        calls.push(path);
        return path === "/auth/v1/user" ? { status: 200, parsed: true, json: { id: "owner-1" } } : response;
      };
      assert.equal((await unpublishOwnProfile({ api, token: "t", uid: "owner-1" })).ok, false);
      assert.equal(calls.length, 2);
    }
  });
});

test("unpublish_own_profile() itself consults no participation state", () => {
  const sql = readFileSync(
    new URL("../../supabase/migrations/20261008000003_create_participation_functions.sql", import.meta.url),
    "utf8"
  );
  const start = sql.indexOf("function public.unpublish_own_profile()");
  const body = sql.slice(start, sql.indexOf("$$;", start));
  assert.ok(start >= 0 && body.includes("set is_published = false"));
  assert.equal(/participation/i.test(body), false);
});
