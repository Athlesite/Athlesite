import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

import { GET as page } from "@/app/(studio)/app/athlete/[slug]/route";
import { POST as render } from "@/app/(studio)/edit-profile/studio/render/route";
import { requestOrigin } from "@/lib/request-origin";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { studioPilotOn } from "@/lib/studio-pilot";
import { config, proxy } from "@/proxy";

/** The switch, and what each of the Studio's own addresses does with it on and off. Every request to Supabase here is a stand-in. */

const EMPTY = normalizeForEditing({});
const PROFILE = { ...EMPTY, data: { ...EMPTY.data, firstName: "Avery", lastName: "Lab" } };
const USER = "11111111-1111-4111-8111-111111111111";
const real = { fetch: globalThis.fetch, env: { ...process.env } };
let asked: { url: string; headers: Headers }[] = [];
let answer: (url: string) => Response | Promise<Response> = () => new Response("{}", { status: 500 });

before(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-key";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), headers: new Headers(init?.headers) });
    return answer(String(input));
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = real.fetch;
  for (const key of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "ATHLESITE_STUDIO_PILOT"]) {
    if (real.env[key] === undefined) delete process.env[key]; else process.env[key] = real.env[key];
  }
});
beforeEach(() => { asked = []; process.env.ATHLESITE_STUDIO_PILOT = "on"; });

describe("the pilot switch", () => {
  it("is on only for the exact word, and off for anything else or nothing", () => {
    assert.equal(studioPilotOn({ ATHLESITE_STUDIO_PILOT: "on" }), true);
    for (const value of [undefined, "", "ON", "On", " on", "true", "1", "yes", "off"]) assert.equal(studioPilotOn({ ATHLESITE_STUDIO_PILOT: value }), false, String(value));
  });
});

describe("the address a request was made to", () => {
  const from = (headers: Record<string, string>, url = "http://inner:3000/x") => requestOrigin(new Request(url, { headers }));
  it("is the host with the scheme the visitor used", () => {
    assert.equal(from({ host: "athlesite.example", "x-forwarded-proto": "https" }), "https://athlesite.example");
    assert.equal(from({ host: "localhost:3000" }), "http://localhost:3000");
    assert.equal(from({ host: "a.example", "x-forwarded-proto": "https,http" }), "https://a.example");
  });
  it("is nothing when the host could carry anything else", () => {
    for (const host of ["", "a.example/x", "a b", "a..example", "user@a.example", 'a"><script>', "[::1]"]) assert.equal(requestOrigin({ headers: { get: (n: string) => (n === "host" ? host : null) }, url: "http://x/" } as unknown as Request), null, host);
  });
});

describe("the proxy", () => {
  const go = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) => proxy(new NextRequest(`http://localhost:3000${path}`, init));
  const rewritten = (r: Response) => r.headers.get("x-middleware-rewrite");
  const matches = (path: string) => config.matcher.some((m) => new RegExp("^" + m + "$").test(path));

  it("draws /{username} from the public page's route, without the visitor's cookie and without touching a session", async () => {
    const response = await go("/casey-lab", { headers: { cookie: "sb-session=secret", accept: "text/html" } });
    assert.equal(rewritten(response), "http://localhost:3000/app/athlete/casey-lab");
    assert.ok(!(response.headers.get("x-middleware-override-headers") ?? "").split(",").includes("cookie"));
    assert.ok(![...response.headers].some(([, value]) => value.includes("secret")));
    assert.equal(asked.length, 0);
  });
  it("sends the route's own address back to /{username}", async () => {
    const response = await go("/app/athlete/casey-lab");
    assert.deepEqual([response.status, response.headers.get("location")], [308, "http://localhost:3000/casey-lab"]);
  });
  it("leaves the app's own pages, names nobody can have, and other methods alone", async () => {
    for (const path of ["/", "/edit-profile", "/edit-profile/studio", "/get-started", "/Not-A-Slug", "/a/b"]) assert.equal(rewritten(await go(path)), null, path);
    assert.equal(rewritten(await go("/casey-lab", { method: "POST" })), null);
  });
  it("does nothing new with the switch off", async () => {
    delete process.env.ATHLESITE_STUDIO_PILOT;
    assert.equal(rewritten(await go("/casey-lab")), null);
    assert.equal((await go("/app/athlete/casey-lab")).headers.get("location"), null);
  });
  it("never sees a render request or the page's own files, and does see everything around them", () => {
    for (const path of ["/edit-profile/studio/render", "/app/page/src/site/site.js"]) assert.equal(matches(path), false, path);
    for (const path of ["/edit-profile/studio", "/edit-profile/studio/render/x", "/edit-profile/studio/renders", "/app/athlete/x", "/app/pages"]) assert.equal(matches(path), true, path);
  });
});

describe("the preview route", () => {
  const ask = (headers: Record<string, string> = {}, body = JSON.stringify(PROFILE)) =>
    render(new Request("http://localhost:3000/edit-profile/studio/render?view=edit&fonts=google", { method: "POST", body, headers: { host: "localhost:3000", authorization: "Bearer good", ...headers } }));
  const known = () => new Response(JSON.stringify({ id: USER, aud: "authenticated" }), { headers: { "content-type": "application/json" } });

  it("draws the page for the athlete whose token it is, and stores nothing of it", async () => {
    answer = known;
    const response = await ask();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { srcDoc } = (await response.json()) as { srcDoc: string };
    assert.ok(srcDoc.includes("Avery") && srcDoc.includes("http://localhost:3000/app/page/") && !srcDoc.includes("studio-lab"));
    assert.deepEqual(asked.map((a) => [a.url, a.headers.get("authorization")]), [["http://127.0.0.1:9/auth/v1/user", "Bearer good"]]);
  });
  it("draws nothing for a stranger, a cookie alone, or another site", async () => {
    answer = known;
    for (const authorization of ["", "Bearer", "Basic x", "Bearer a b"]) assert.equal((await ask({ authorization, cookie: "sb=1" })).status, 401, authorization);
    assert.equal((await ask({ origin: "https://elsewhere.example" })).status, 403);
    assert.equal(asked.length, 0, "and asks nobody");
    answer = () => new Response(JSON.stringify({ code: "bad_jwt" }), { status: 403 });
    assert.equal((await ask()).status, 401);
  });
  it("says it is unavailable, and never lets anyone in, when the sign-in cannot be checked", async () => {
    answer = () => { throw new TypeError("network"); };
    assert.equal((await ask()).status, 503);
    answer = () => new Response("{}", { status: 500 });
    assert.equal((await ask()).status, 503);
  });
  it("is not there with the switch off", async () => {
    process.env.ATHLESITE_STUDIO_PILOT = "off";
    answer = known;
    assert.equal((await ask()).status, 404);
    assert.equal(asked.length, 0);
  });
});

describe("the public page's route", () => {
  const visit = () => page(new Request("http://localhost:3000/app/athlete/casey-lab", { headers: { host: "localhost:3000", cookie: "sb-session=secret", authorization: "Bearer mine" } }), { params: Promise.resolve({ slug: "casey-lab" }) } as Parameters<typeof page>[1]);
  it("asks as a visitor, whoever is signed in, and shows no page when the database shows none", async () => {
    answer = () => new Response("[]", { headers: { "content-type": "application/json" } });
    const response = await visit();
    assert.ok([404, 503].includes(response.status));
    assert.ok(asked.length > 0 && asked.every((a) => !JSON.stringify([...a.headers]).includes("mine") && !a.headers.has("cookie")));
  });
  it("is not there with the switch off, and asks nothing", async () => {
    delete process.env.ATHLESITE_STUDIO_PILOT;
    assert.equal((await visit()).status, 404);
    assert.equal(asked.length, 0);
  });
});

/** Every file of ours that these load, whatever loads it, with its text. */
function loaded(...entries: string[]): Map<string, { text: string; by: string }> {
    const seen = new Map<string, { text: string; by: string }>();
    const read = (file: string, by: string) => {
      if (seen.has(file)) return;
      const text = readFileSync(file, "utf8");
      seen.set(file, { text, by });
      for (const [, kind, name] of text.matchAll(/^(?:import|export) (type )?[^;]*?from "((?:@\/|\.)[^"]+)";/gm)) {
        if (kind) continue;
        const at = name.startsWith("@/") ? join("src", name.slice(2)) : resolve(dirname(file), name);
        const found = [at + ".ts", at + ".tsx", join(at, "index.ts"), at].find((f) => /\.\w+$/.test(f) && existsSync(f));
        if (found) read(found, file);
      }
    };
    for (const entry of entries) read(join(entry), "itself");
    return seen;
}

const ROUTES = ["src/app/(studio)/edit-profile/studio/render/route.ts", "src/app/(studio)/app/athlete/[slug]/route.ts"];

describe("what the Studio's addresses load", () => {
  // A server route that calls into a "use client" file fails only in a real build, on the first request (found that way once).
  it("on the server, nothing that only a browser may load", () => {
    const files = loaded(...ROUTES, "src/proxy.ts");
    assert.ok(files.size > 15);
    for (const [file, { text, by }] of files) assert.ok(!/^\s*["']use client["']/.test(text), `${file}, imported by ${by}`);
  });
  it("nothing that reads or writes the old photo bucket, saves over the public row, or belongs to the lab", () => {
    const files = loaded(...ROUTES, "src/app/(studio)/edit-profile/studio/page.tsx", "src/app/(studio)/layout.tsx");
    assert.ok(files.size > 45 && [...files.keys()].some((f) => f.endsWith("draft-media.ts")), `${files.size} files`);
    for (const [file, { text, by }] of files) {
      assert.doesNotMatch(file, /(media-storage|profile-save|profile-repository|example-athlete)\.ts$|[\\/]dev[\\/]/, `imported by ${by}`);
      if (!file.endsWith("media-paths.ts")) assert.doesNotMatch(text, /ATHLETE_MEDIA_BUCKET|["'`/]athlete-media["'`/]/, file);
    }
  });
});
