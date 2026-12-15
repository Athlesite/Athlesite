import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDemoServer, checkSave, NOT_IN_CONTRACT } from "./server.mjs";
import { createDefaultDesignSettings } from "@/lib/design-settings";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";

const STUDIO = `<html><body><script src="src/studio/store.js"></script><script src="src/studio/app.js"></script></body></html>`;

/** What the Studio saves: our design object plus the two v1.2 settings. */
const studioProfile = () => {
  const design = createDefaultDesignSettings();
  return {
    data: { ...createEmptyAthleteProfile(), jerseyNumber: "14" },
    design: { ...design, motion: "full", layout: { ...design.layout, shade: true } },
  };
};

let dir;
let server;
let origin;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "design-demo-"));
  await mkdir(path.join(dir, "studio-v1"), { recursive: true });
  await writeFile(path.join(dir, "studio-v1", "studio.html"), STUDIO);
  await writeFile(path.join(dir, "studio-v1", "site.html"), "<html>site</html>");
  await writeFile(path.join(dir, "index.html"), "<html>start</html>");
  await writeFile(path.join(dirname(dir), `design-demo-secret-${path.basename(dir)}.txt`), "outside");
  server = createDemoServer({ root: dir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
  await rm(path.join(dirname(dir), `design-demo-secret-${path.basename(dir)}.txt`), { force: true });
});

function dirname(p) {
  return path.dirname(p);
}

const save = (body) =>
  fetch(`${origin}/__demo/save`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("serving the design", () => {
  test("listens on this computer only", () => {
    assert.equal(server.address().address, "127.0.0.1");
  });

  test("files are served byte for byte, and nothing on disk is changed", async () => {
    const site = await fetch(`${origin}/studio-v1/site.html`);
    assert.equal(await site.text(), "<html>site</html>");
    assert.equal((await fetch(`${origin}/`)).status, 200);
    assert.equal(await readFile(path.join(dir, "studio-v1", "studio.html"), "utf8"), STUDIO);
  });

  test("only the Studio page gains the mock script, straight after the store", async () => {
    const text = await (await fetch(`${origin}/studio-v1/studio.html`)).text();
    assert.ok(
      text.includes(`<script src="src/studio/store.js"></script>\n<script src="/__demo/mock-adapter.js"></script>`)
    );
    assert.equal(text.split("mock-adapter").length, 2);
    const adapter = await fetch(`${origin}/__demo/mock-adapter.js`);
    assert.equal(adapter.status, 200);
    assert.match(await adapter.text(), /MOCK DEMO/);
  });

  test("nothing outside the folder is reachable", async () => {
    for (const attempt of [
      `/../design-demo-secret-${path.basename(dir)}.txt`,
      `/%2e%2e/design-demo-secret-${path.basename(dir)}.txt`,
      `/studio-v1/..%2f..%2fdesign-demo-secret-${path.basename(dir)}.txt`,
      "/%00",
      "/%",
    ]) {
      // fetch tidies dot segments, so the raw request is sent as is.
      const response = await rawGet(attempt);
      assert.ok([400, 403, 404].includes(response.status), `${attempt} gave ${response.status}`);
      assert.ok(!response.body.includes("outside"), attempt);
    }
  });

  test("it only reads: other methods are refused", async () => {
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      assert.equal((await fetch(`${origin}/index.html`, { method })).status, 405, method);
    }
    assert.equal((await fetch(`${origin}/__demo/save`)).status, 405);
  });
});

async function rawGet(rawPath) {
  const { default: net } = await import("node:net");
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, "127.0.0.1", () => {
      socket.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let data = "";
    socket.on("data", (chunk) => (data += chunk));
    socket.on("end", () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)?.[1]), body: data }));
    socket.on("error", reject);
  });
}

describe("the mock save", () => {
  test("a Studio save is accepted, and says what our contract does not have yet", async () => {
    const result = await (await save({ profile: studioProfile() })).json();
    assert.equal(result.ok, true);
    assert.deepEqual(result.heldBack.sort(), [...NOT_IN_CONTRACT].sort());
    assert.deepEqual(result.unstored, ["jerseyNumber"]);
    assert.equal(result.revision >= 1, true);
  });

  test("a design our real contract refuses is refused here", async () => {
    const profile = studioProfile();
    profile.design.look = "not-a-look";
    profile.design.extra = true;
    const result = await (await save({ profile })).json();
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes("unknown-look")));
    assert.ok(result.problems.some((problem) => problem.includes("unknown-key")));
  });

  test("a recruiting status our product does not allow is flagged", () => {
    const profile = studioProfile();
    profile.data.recruitingStatus = "committed";
    const result = checkSave(profile);
    assert.equal(result.ok, false);
    assert.match(result.problems.join(" "), /committed/);
  });

  test("a save that is not a Studio profile, or is too large, is turned away", async () => {
    assert.equal((await (await save({ profile: "nope" })).json()).ok, false);
    const bad = await fetch(`${origin}/__demo/save`, { method: "POST", body: "{not json" });
    assert.equal(bad.status, 400);
    const huge = await fetch(`${origin}/__demo/save`, { method: "POST", body: "x".repeat(9 * 1024 * 1024) });
    assert.equal(huge.status, 413);
  });

  test("the saved profile is not kept: only a revision is", async () => {
    const result = await (await save({ profile: studioProfile() })).json();
    assert.deepEqual(Object.keys(result).sort(), ["heldBack", "ok", "problems", "revision", "savedAt", "unstored"]);
  });
});
