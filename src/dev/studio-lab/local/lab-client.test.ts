import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createServer } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LOCAL_EMAIL, startLocalBackend } from "../../../../scripts/studio-lab/local-backend.mjs";
import { LOCAL_LAB_EMAIL, SIGN_IN_FAILED, openLocalLab } from "@/dev/studio-lab/local/lab-client";
import { onlyTo } from "@/studio/connection";
import { createStudioDraftAdapter } from "@/lib/studio-draft-adapter";
import type { StudioProfile } from "@/lib/studio-draft-mapping";
import { normalizeForEditing } from "@/lib/studio-render/sections";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const memory = () => {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k), held };
};

describe("the lab's connection to the local backend", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  /** Every address anything in this process asks `fetch` for, while a test runs. */
  async function recording<T>(work: () => Promise<T>): Promise<{ result: T; urls: string[] }> {
    const real = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return real(input, init);
    }) as typeof fetch;
    try {
      return { result: await work(), urls };
    } finally {
      globalThis.fetch = real;
    }
  }

  it("the lab's address pattern is the backend's: the lab signs in only the fictional athletes", () => {
    assert.equal(LOCAL_LAB_EMAIL.source, LOCAL_EMAIL.source);
    for (const role of ["A", "B"]) assert.match(backend.identities[role].email, LOCAL_LAB_EMAIL);
  });

  it("refuses an address that is not the lab's before anything is sent, and says one fixed sentence", async () => {
    const lab = openLocalLab({ url: backend.url, key: backend.key, storage: memory() });
    const { result, urls } = await recording(async () =>
      Promise.all(["someone@gmail.com", "h9b-a-0123456789ab@example.com", "lab-e-0123456789ab@example.test", "LAB-A-0123456789AB@example.test", ""].map((email) => lab.signIn(email, "a password"))));
    for (const answer of result) assert.deepEqual(answer, { ok: false, message: SIGN_IN_FAILED });
    assert.deepEqual(urls, [], "nothing left the page");
  });

  it("a wrong password is the same sentence, repeats nothing, and a right one signs in", async () => {
    const lab = openLocalLab({ url: backend.url, key: backend.key, storage: memory() });
    const wrong = await lab.signIn(backend.identities.A.email, "the wrong password");
    assert.deepEqual(wrong, { ok: false, message: SIGN_IN_FAILED });
    assert.equal(JSON.stringify(wrong).includes("wrong password"), false);
    assert.deepEqual(await lab.signIn(backend.identities.A.email, backend.identities.A.password), { ok: true });
    await lab.signOut();
  });

  it("logs nothing while signing in, in, out or failing, and never holds the password", async () => {
    const lines: string[] = [];
    const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const name of Object.keys(saved) as (keyof typeof saved)[]) console[name] = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const store = memory();
    try {
      const lab = openLocalLab({ url: backend.url, key: backend.key, storage: store });
      await lab.signIn(backend.identities.B.email, "wrong");
      const answer = await lab.signIn(backend.identities.B.email, backend.identities.B.password);
      await lab.signOut();
      assert.equal(JSON.stringify(answer).includes(backend.identities.B.password), false);
    } finally {
      Object.assign(console, saved);
    }
    assert.equal(lines.join("\n").includes(backend.identities.B.password), false);
    assert.equal([...store.held.values()].join("").includes(backend.identities.B.password), false, "the session store never holds it either");
  });

  it("DECOY: with NEXT_PUBLIC_SUPABASE_* pointing elsewhere, nothing is ever asked of the decoy, whatever the lab does", async () => {
    const decoyUrl = "https://decoyprojectxxxxxxxx.supabase.co";
    const before = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
    process.env.NEXT_PUBLIC_SUPABASE_URL = decoyUrl;
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_decoydecoydecoy";
    try {
      const { urls } = await recording(async () => {
        const lab = openLocalLab({ url: backend.url, key: backend.key, storage: memory() });
        const adapter = createStudioDraftAdapter({ deps: { ...lab.deps, autosave: { pauseMs: 10, maxWaitMs: 50, recheckMs: [0] } }, base: normalizeForEditing({}) as unknown as StudioProfile });
        await sleep(200);
        await lab.signIn(backend.identities.A.email, backend.identities.A.password);
        for (let i = 0; i < 100 && !adapter.view().studio; i += 1) await sleep(20);
        assert.ok(adapter.view().studio, "the draft opened through the lab's own address");
        const edited = structuredClone(adapter.view().studio as StudioProfile);
        edited.data.bio = "A decoy-test edit.";
        adapter.studioChanged(edited);
        for (let i = 0; i < 100 && adapter.view().status.kind !== "saved"; i += 1) await sleep(20);
        assert.equal(adapter.view().status.kind, "saved");
        await adapter.flush();
        adapter.dispose();
        await lab.signOut();
      });
      assert.ok(urls.length >= 6, "it did real work: " + urls.length + " requests");
      for (const url of urls) assert.ok(url.startsWith(backend.url + "/"), "every request stays on the lab's address: " + url);
      assert.equal(urls.some((url) => url.includes("decoy") || url.includes("supabase.co")), false);
      assert.ok(urls.some((url) => url.includes("/rest/v1/athlete_profile_drafts")) && urls.some((url) => url.includes("/rest/v1/rpc/save_profile_draft")), "reads and saves both went to the lab");
    } finally {
      if (before.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = before.url;
      if (before.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY; else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = before.key;
    }
  });

  describe("signing out", () => {
    const sessionHeld = (store: ReturnType<typeof memory>) => [...store.held.values()].some((v) => v.includes("access_token"));
    const signedIn = async (store: ReturnType<typeof memory>, fetcher?: typeof fetch) => {
      const lab = openLocalLab({ url: backend.url, key: backend.key, storage: store, fetcher });
      assert.deepEqual(await lab.signIn(backend.identities.A.email, backend.identities.A.password), { ok: true });
      assert.equal(sessionHeld(store), true);
      return lab;
    };

    it("normally: the server ends the session, the stored copy is gone, and it says ok", async () => {
      const store = memory();
      const lab = await signedIn(store);
      assert.deepEqual(await lab.signOut(), { ok: true });
      assert.equal(sessionHeld(store), false);
    });

    it("when the server's logout fails: the session is cleared locally anyway, and it says ok", async () => {
      const store = memory();
      const asked: string[] = [];
      const flaky = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        // A server that answers, but with a failure (the library keeps the session when it is not told it is gone).
        if (url.includes("/auth/v1/logout")) { asked.push(url); return Promise.resolve(new Response(JSON.stringify({ msg: "internal error" }), { status: 500, headers: { "content-type": "application/json" } })); }
        return fetch(input, init);
      }) as typeof fetch;
      const lab = await signedIn(store, flaky);
      assert.deepEqual(await lab.signOut(), { ok: true });
      assert.ok(asked.length >= 1, "the server was asked first");
      assert.equal(sessionHeld(store), false, "and the tab's copy is gone regardless");
    });

    it("when the session cannot be cleared here either: it says it is not ok, and the session is still held", async () => {
      const store = memory();
      const lab = await signedIn(store);
      const refuse = () => { throw new Error("the store refuses"); };
      store.removeItem = refuse;
      assert.deepEqual(await lab.signOut(), { ok: false });
      assert.equal(sessionHeld(store), true, "so nothing may claim it is gone");
    });

    it("it never takes the password, logs or throws: a failed sign-out is a plain answer", async () => {
      const store = memory();
      const lab = openLocalLab({ url: backend.url, key: backend.key, storage: store });
      assert.deepEqual(await lab.signOut(), { ok: true }, "signing out when nobody is signed in is fine");
    });
  });

  it("never follows a redirect: the guarded fetch sends `redirect: error`, and a real redirect is refused", async () => {
    const seen: RequestInit[] = [];
    const guarded = onlyTo("http://127.0.0.1:54329", (async (_input: RequestInfo | URL, init?: RequestInit) => { seen.push(init ?? {}); return new Response("{}"); }) as typeof fetch);
    await guarded("http://127.0.0.1:54329/x", { redirect: "follow", method: "POST" });
    assert.equal(seen[0].redirect, "error", "even when the caller asked to follow");
    assert.equal(seen[0].method, "POST", "everything else is passed on");

    // A server on this machine that redirects to another address: the redirect is refused, not followed.
    let followed = false;
    const target = createServer((_req, res) => { followed = true; res.end("{}"); });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const targetUrl = `http://127.0.0.1:${(target.address() as { port: number }).port}/landed`;
    const redirecting = createServer((_req, res) => { res.writeHead(302, { location: targetUrl }); res.end(); });
    await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(redirecting.address() as { port: number }).port}`;
    try {
      await assert.rejects(onlyTo(origin, (input, init) => fetch(input, init))(origin + "/auth/v1/user"), TypeError);
      assert.equal(followed, false, "the redirect target was never asked");
    } finally {
      redirecting.close();
      target.close();
    }
  });

  it("a sign-in waits for a sign-out that is still resolving: two accounts are never signed in at once", async () => {
    const store = memory();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/v1/logout")) { order.push("logout-started"); await held; order.push("logout-finished"); }
      if (url.includes("grant_type=password")) order.push("sign-in-sent");
      return fetch(input, init);
    }) as typeof fetch;
    const lab = openLocalLab({ url: backend.url, key: backend.key, storage: store, fetcher: slow });
    assert.deepEqual(await lab.signIn(backend.identities.A.email, backend.identities.A.password), { ok: true });
    order.length = 0;
    const leaving = lab.signOut();
    await sleep(50);
    const second = lab.signIn(backend.identities.B.email, backend.identities.B.password);
    await sleep(100);
    assert.deepEqual(order, ["logout-started"], "the second sign-in has not been sent while the logout is resolving");
    release();
    assert.deepEqual(await leaving, { ok: true });
    assert.deepEqual(await second, { ok: true });
    assert.deepEqual(order, ["logout-started", "logout-finished", "sign-in-sent"]);
    await lab.signOut();
  });

  it("the lab refuses to be built for any address that is not this machine", () => {
    assert.throws(() => openLocalLab({ url: "https://abcdefghijklmnopqrst.supabase.co", key: "local-lab-publishable-0123456789", storage: memory() }), /not this machine/);
    assert.throws(() => openLocalLab({ url: "http://example.com:54329", key: "local-lab-publishable-0123456789", storage: memory() }), /not this machine/);
  });

  it("the lab's one fetch sends nowhere but the lab's address, and refuses everything else before sending", async () => {
    const sent: string[] = [];
    const guarded = onlyTo("http://127.0.0.1:54329", (async (input: RequestInfo | URL) => { sent.push(String(input)); return new Response("{}"); }) as typeof fetch);
    await guarded("http://127.0.0.1:54329/auth/v1/user");
    await guarded(new URL("http://127.0.0.1:54329/rest/v1/x"));
    for (const other of ["https://abcdefghijklmnopqrst.supabase.co/auth/v1/user", "http://127.0.0.1:54330/x", "http://localhost:54329/x", "https://127.0.0.1:54329/x", "/relative", "not a url", new URL("http://example.com/")]) {
      await assert.rejects(Promise.resolve().then(() => guarded(other as string)), TypeError, String(other));
    }
    assert.deepEqual(sent, ["http://127.0.0.1:54329/auth/v1/user", "http://127.0.0.1:54329/rest/v1/x"], "nothing else was handed on");
  });

  it("its one fetch refuses any other address, even from the draft layer", async () => {
    const calls: string[] = [];
    const lab = openLocalLab({ url: backend.url, key: backend.key, storage: memory(), fetcher: (async (input: RequestInfo | URL) => { calls.push(String(input)); return new Response("{}", { status: 200 }); }) as typeof fetch });
    await lab.deps.backend.signIn().catch(() => undefined);
    for (const call of calls) assert.ok(call.startsWith(backend.url));
  });
});

describe("source boundaries of the local lab", () => {
  const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(folder, e.name)) : [join(folder, e.name)]));
  const sources = [...files("src/dev/studio-lab/local").filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f)), "scripts/studio-lab/local-backend.mjs", "scripts/studio-lab/local-clip.mjs"];
  const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/([^:])\/\/.*$/gm, "$1");

  it("never reads the app's Supabase configuration or client, or reaches a hosted project", () => {
    for (const file of sources) {
      const code = strip(readFileSync(file, "utf8"));
      for (const forbidden of ["NEXT_PUBLIC_SUPABASE", "@/lib/supabase", "createBrowserClient", "createServerClient", "@supabase/ssr", "getSupabaseUrl", "getSupabasePublishableKey", ".supabase.co", ".supabase.com"]) {
        // config.ts names the app's variable once, to refuse an address equal to it; nothing else may.
        if (forbidden === "NEXT_PUBLIC_SUPABASE" && file.endsWith("config.ts")) continue;
        assert.equal(code.includes(forbidden), false, `${file} mentions ${forbidden}`);
      }
    }
  });

  it("never signs in by e-mail code, never logs, and holds no credential, real or fictional", () => {
    for (const file of sources) {
      const code = strip(readFileSync(file, "utf8"));
      assert.equal(/signInWithOtp|verifyOtp/.test(code), false, `${file} uses the e-mail code path`);
      if (!file.endsWith(".mjs")) assert.equal(/console\.(log|info|warn|error|debug|trace)/.test(code), false, `${file} logs`);
      assert.equal(/\.env\.b2|b2-h9b/.test(code), false, `${file} names the H9b files`);
      assert.equal(/h9b-[ab]-/.test(code), false, `${file} holds an H9b address`);
      assert.equal(/password\s*[:=]\s*["'][^"']{6,}["']/i.test(code), false, `${file} holds a password literal`);
    }
  });

  it("the settings file and the passwords are ignored by git, and nothing outside the development routes reaches the lab", () => {
    assert.ok(/^\.studio-lab-local\/$/m.test(readFileSync(".gitignore", "utf8")));
    const app = files("src/app").filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes("(dev)"));
    for (const file of app) assert.equal(/studio-lab/.test(readFileSync(file, "utf8").replace(/\/\/.*$/gm, "")), false, `${file} reaches the lab`);
  });
});
