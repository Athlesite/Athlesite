import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { readDeletionFence } from "./deletion-fence.mjs";

/** The API's answers, by the end of the path. A MODEL: the hosted API was not asked. */
const api = (answers, calls = []) => async (path) => {
  const name = /\/rest\/v1\/(?:rpc\/)?(\w+)/.exec(path)[1];
  calls.push(name);
  return { reachable: true, parsed: true, json: null, ...answers[name] };
};
const read = (answers, token = "t") => readDeletionFence({ api: api(answers), token }).then((r) => r.state);

const noFunction = { status: 404, json: { code: "PGRST202" } };
const noTable = { status: 404, json: { code: "PGRST205" } };

describe("asking whether a deletion is open", () => {
  test("believes only a plain true or false", async () => {
    assert.equal(await read({ own_deletion_is_open: { status: 200, json: true } }), "open");
    assert.equal(await read({ own_deletion_is_open: { status: 200, json: false } }), "closed");
    for (const answer of [
      { status: 200, json: null }, { status: 200, json: "true" }, { status: 200, json: [true] },
      { status: 200, json: true, parsed: false }, { status: 401, json: true }, { status: 403, json: { code: "42501" } },
      { status: 500 }, { status: null, reachable: false, parsed: false }, { status: 404 }, { status: 404, json: { code: "PGRST205" } },
    ]) {
      assert.equal(await read({ own_deletion_is_open: answer, athlete_profile_drafts: noTable }), "unknown", JSON.stringify(answer));
    }
  });

  test("a project counts as older only when the drafts table is missing too", async () => {
    const drafts = (athlete_profile_drafts) => read({ own_deletion_is_open: noFunction, athlete_profile_drafts });
    assert.equal(await drafts(noTable), "not-installed");
    assert.equal(await drafts({ status: 404, json: { code: "42P01" } }), "not-installed");
    for (const answer of [{ status: 200, json: [] }, { status: 403 }, { status: 404 }, { status: null, parsed: false }]) {
      assert.equal(await drafts(answer), "unknown", JSON.stringify(answer));
    }
  });

  test("without the athlete's token, only what does not exist is believed", async () => {
    for (const token of [null, ""]) {
      for (const json of [true, false]) {
        assert.equal(await read({ own_deletion_is_open: { status: 200, json } }, token), "unknown");
      }
      // What M1 answers someone who is signed out.
      assert.equal(await read({ own_deletion_is_open: { status: 401, json: { code: "42501" } } }, token), "unknown");
      assert.equal(await read({ own_deletion_is_open: noFunction, athlete_profile_drafts: { status: 401, json: { code: "42501" } } }, token), "unknown");
      assert.equal(await read({ own_deletion_is_open: noFunction, athlete_profile_drafts: noTable }, token), "not-installed");
    }
  });
});
