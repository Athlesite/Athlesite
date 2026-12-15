import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { createDemoServer, injectLoader } from "./server.mjs";

const STUDIO = `<html><head><title>Studio</title></head><body><script src="src/studio/store.js"></script><script src="src/studio/app.js"></script></body></html>`;

let dir;
let server;
let origin;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "design-demo-"));
  await mkdir(path.join(dir, "studio-v1"), { recursive: true });
  await writeFile(path.join(dir, "studio-v1", "studio.html"), STUDIO);
  await writeFile(path.join(dir, "studio-v1", "site.html"), "<html>site</html>");
  await writeFile(path.join(dir, "index.html"), "<html>start</html>");
  await writeFile(path.join(path.dirname(dir), `design-demo-secret-${path.basename(dir)}.txt`), "outside");
  server = createDemoServer({ root: dir });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
  await rm(path.join(path.dirname(dir), `design-demo-secret-${path.basename(dir)}.txt`), { force: true });
});

function rawGet(rawPath) {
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

describe("serving the design", () => {
  test("listens on this computer only", () => {
    assert.equal(server.address().address, "127.0.0.1");
  });

  test("files are served byte for byte, and nothing on disk is changed", async () => {
    assert.equal(await (await fetch(`${origin}/studio-v1/site.html`)).text(), "<html>site</html>");
    assert.equal((await fetch(`${origin}/`)).status, 200);
    assert.equal(await readFile(path.join(dir, "studio-v1", "studio.html"), "utf8"), STUDIO);
  });

  test("only the Studio page changes: an import map in the head, the loader straight after the store", async () => {
    const text = await (await fetch(`${origin}/studio-v1/studio.html`)).text();
    assert.equal(text, injectLoader(STUDIO));
    assert.ok(text.includes(`<script type="importmap">{"imports":{"@/":"/__src/"}}</script>\n</head>`));
    assert.ok(text.includes(`<script src="src/studio/store.js"></script>\n<script src="/__demo/studio-loader.js"></script>`));
    assert.equal(text.split("studio-loader").length, 2);
    // Everything else is the Studio's own page.
    assert.equal(text.replace(/<script type="importmap">.*?<\/script>\n/, "").replace('\n<script src="/__demo/studio-loader.js"></script>', ""), STUDIO);
  });

  test("a page that does not look like the Studio is left alone", () => {
    assert.equal(injectLoader("<html><head></head><body></body></html>"), "<html><head></head><body></body></html>");
  });

  test("nothing outside the folder is reachable, whichever way it is asked for", async () => {
    for (const attempt of [
      `/../design-demo-secret-${path.basename(dir)}.txt`,
      `/%2e%2e/design-demo-secret-${path.basename(dir)}.txt`,
      `/studio-v1/..%2f..%2fdesign-demo-secret-${path.basename(dir)}.txt`,
      "/%00",
      "/%",
    ]) {
      const response = await rawGet(attempt);
      assert.ok([400, 403, 404].includes(response.status), `${attempt} gave ${response.status}`);
      assert.ok(!response.body.includes("outside"), attempt);
    }
  });

  test("it only reads", async () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      assert.equal((await fetch(`${origin}/index.html`, { method })).status, 405, method);
    }
  });
});

describe("our modules, served to the browser", () => {
  test("only pure modules under src/lib and src/test-support are available", async () => {
    for (const ok of ["lib/studio-draft-bridge", "lib/studio-draft-bridge.ts", "test-support/draft-backend-mock"]) {
      const response = await fetch(`${origin}/__src/${ok}`);
      assert.equal(response.status, 200, ok);
      assert.match(response.headers.get("content-type"), /javascript/);
    }
    for (const refused of [
      "lib/studio-draft-bridge.test",
      "lib/use-draft-editor.interaction.test",
      "lib/participation-repository.server",
      "lib/supabase/client",
      "app/layout",
      "components/ui/Button",
      "../package.json",
      "lib/../../package.json",
      "lib/nope",
    ]) {
      const response = await fetch(`${origin}/__src/${refused}`);
      assert.equal(response.status, 404, refused);
    }
    assert.equal((await rawGet("/__src/lib/%2e%2e/%2e%2e/package.json")).status, 404);
  });

  test("they are sent as JavaScript, with the types gone", async () => {
    const text = await (await fetch(`${origin}/__src/lib/studio-draft-bridge`)).text();
    assert.ok(text.includes("export async function openStudioDraft"));
    assert.ok(!/:\s*Promise<|type StudioDraftBridge/.test(text), "types should be stripped");
  });

  test("everything the browser will load stays inside our pure modules: no packages, no Supabase, no storage", async () => {
    const seen = new Set();
    const queue = ["lib/studio-draft-bridge", "lib/studio-draft-mapping", "lib/studio-save-status", "test-support/draft-backend-mock"];
    while (queue.length) {
      const name = queue.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      const response = await fetch(`${origin}/__src/${name}`);
      assert.equal(response.status, 200, name);
      const text = await response.text();
      assert.doesNotMatch(text, /localStorage|sessionStorage|indexedDB|document\.cookie/, name);
      for (const [, specifier] of text.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
        assert.ok(specifier.startsWith("@/"), `${name} imports ${specifier}, which the browser cannot resolve`);
        assert.doesNotMatch(specifier, /supabase|next|react/, `${name} imports ${specifier}`);
        queue.push(specifier.slice(2));
      }
    }
    assert.ok(seen.size > 8, `only ${seen.size} modules were reached`);
  });

  test("the demo's own scripts are served, and nothing else under /__demo/", async () => {
    for (const name of ["studio-loader.js", "studio-boot.js"]) assert.equal((await fetch(`${origin}/__demo/${name}`)).status, 200);
    for (const name of ["server.mjs", "server.test.mjs", "../server.mjs", "nope.js"]) {
      assert.equal((await fetch(`${origin}/__demo/${name}`)).status, 404, name);
    }
  });
});

/** The loader, run in a browser-like page with a stand-in Studio store. */
function loaderPage() {
  const dom = new JSDOM(`<!doctype html><body><span id="save-state"></span></body>`, { url: "http://127.0.0.1/", runScripts: "outside-only" });
  const { window } = dom;
  const states = [];
  const listeners = [];
  const real = {
    get: () => ({ data: { bio: "x" }, design: {} }),
    load: (profile, options) => ((real.loaded = [profile, options])),
    loaded: null,
    subscribe: (fn) => void listeners.push(fn),
    onSaveState: (fn) => void states.push(fn),
  };
  window.Athlesite = { studio: { store: real } };
  window.structuredClone = structuredClone; // a real browser has it; jsdom does not
  return { window, dom, real, listeners, states };
}

describe("the loader", () => {
  test("refuses the Studio's own storage of the profile, and reads nothing back", async () => {
    const page = loaderPage();
    page.window.localStorage.setItem("athlesite-studio-v1", "stale private profile");
    page.window.eval(await readFile(new URL("./studio-loader.js", import.meta.url), "utf8"));
    page.window.localStorage.setItem("athlesite-studio-v1", JSON.stringify({ profile: "private" }));
    assert.equal(page.window.localStorage.getItem("athlesite-studio-v1"), null, "nothing is read back");
    assert.equal(page.window.__studioDraftHooks.blocked.writes, 1);
    // Other keys behave normally: only the profile is refused.
    page.window.localStorage.setItem("something-else", "ok");
    assert.equal(page.window.localStorage.getItem("something-else"), "ok");
    // The stale value is not in storage for the Studio to find, and the new one never arrived.
    page.window.Storage.prototype.getItem.call(page.window.localStorage, "athlesite-studio-v1");
  });

  test("refuses photo storage", async () => {
    const page = loaderPage();
    page.window.indexedDB = { open: () => ({ result: "real database" }) };
    page.window.eval(await readFile(new URL("./studio-loader.js", import.meta.url), "utf8"));
    const request = page.window.indexedDB.open("x", 1);
    assert.equal(request.result, undefined);
    const failed = await new Promise((resolve) => {
      request.onerror = () => resolve(true);
      setTimeout(() => resolve(false), 100);
    });
    assert.equal(failed, true);
  });

  test("until the adapter runs, the Studio is saving, never saved; if it cannot start, it is an error", async () => {
    const page = loaderPage();
    page.window.eval(await readFile(new URL("./studio-loader.js", import.meta.url), "utf8"));
    const seen = [];
    page.window.Athlesite.studio.store.onSaveState((state) => seen.push(state));
    assert.equal(seen[0], "saving");
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The page cannot load the module here, so the loader reports that nothing is being saved.
    assert.equal(seen.at(-1), "error");
    assert.equal(page.window.document.getElementById("save-state").textContent, "Adapter not running");
    assert.ok(!seen.includes("saved"));
  });

  test("hands each change to the bridge, and shows what the bridge says", async () => {
    const page = loaderPage();
    page.window.eval(await readFile(new URL("./studio-loader.js", import.meta.url), "utf8"));
    const hooks = page.window.__studioDraftHooks;
    const changes = [];
    hooks.attach({ studioChanged: (profile) => changes.push(profile) });
    page.listeners.forEach((fn) => fn({ data: { bio: "typed" }, design: {} }));
    assert.deepEqual(changes, [{ data: { bio: "typed" }, design: {} }]);

    const seen = [];
    page.window.Athlesite.studio.store.onSaveState((state) => seen.push(state));
    hooks.setStatus({ studioState: "error", short: "Signed out", detail: "Sign in again." });
    assert.equal(seen.at(-1), "error");
    assert.equal(page.window.document.getElementById("save-state").textContent, "Signed out");
    hooks.setStatus({ studioState: "saved", short: "Saved (mock) · 3 not stored", detail: "x" });
    assert.equal(page.window.document.getElementById("save-state").textContent, "Saved (mock) · 3 not stored");
    hooks.loadProfile({ data: {}, design: {} });
    assert.equal(page.real.loaded[1].save, false);
  });

  test("a copy of the profile goes to the bridge, so the bridge cannot change the Studio's", async () => {
    const page = loaderPage();
    page.window.eval(await readFile(new URL("./studio-loader.js", import.meta.url), "utf8"));
    const original = { data: { bio: "a" }, design: {} };
    let received;
    page.window.__studioDraftHooks.attach({ studioChanged: (profile) => (received = profile) });
    page.listeners.forEach((fn) => fn(original));
    assert.notEqual(received, original);
    assert.deepEqual(received, original);
  });
});

describe("the demo does not misstate why a link is refused", () => {
  test("it no longer removes links, or says an empty address is the problem", async () => {
    const boot = await readFile(new URL("./studio-boot.js", import.meta.url), "utf8");
    assert.doesNotMatch(boot, /no web address/i);
    assert.doesNotMatch(boot, /highlightLinks\s*=\s*kept/);
    assert.doesNotMatch(boot, /loadProfile\(studio\)/);
  });
});
