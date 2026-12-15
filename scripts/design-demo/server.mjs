/**
 * Local demo of Willy's approved design (design-v1.2), with a MOCK save in front of it.
 *
 * LOCAL ONLY. No Supabase, no network beyond this computer, nothing written to disk.
 *
 * What it does:
 *   - serves the design snapshot folder READ-ONLY, byte for byte, on 127.0.0.1;
 *   - adds one script to `studio-v1/studio.html` as it is sent (the snapshot is not edited);
 *     that script routes the Studio's autosave through `POST /__demo/save` below;
 *   - `/__demo/save` keeps the latest save in memory and checks it against OUR real design
 *     contract (src/lib/design-settings.ts) and our profile model, and says what a real
 *     save would hold back or refuse. It stores nothing for later and sends nothing out.
 *
 * Run:  npm run demo:design   (then open the address it prints)
 */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDesignSettings } from "@/lib/design-settings";
import { createEmptyAthleteProfile } from "@/lib/athlete-profile";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(here, "../../../athlesite-design-ref/design-reference");
const ADAPTER = path.join(here, "mock-adapter.js");

/** Design keys the approved design adds that our contract does not have yet (handoff §7). */
export const NOT_IN_CONTRACT = ["motion", "layout.shade"];
const MAX_BODY = 8 * 1024 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".md": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
};

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** What our product would do with a profile the Studio saved. Pure, so it can be tested. */
export function checkSave(profile) {
  if (!isObject(profile) || !isObject(profile.design) || !isObject(profile.data)) {
    return { ok: false, problems: ["The save is not a Studio profile."], heldBack: [], unstored: [] };
  }

  // The two settings our contract does not know yet are held back, and said so, so that
  // the rest can be checked as it will be once they are added.
  const design = structuredClone(profile.design);
  const heldBack = [];
  if ("motion" in design) {
    heldBack.push("motion");
    delete design.motion;
  }
  if (isObject(design.layout) && "shade" in design.layout) {
    heldBack.push("layout.shade");
    delete design.layout.shade;
  }
  const parsed = parseDesignSettings(design);
  const problems = parsed.ok ? [] : parsed.violations.map((v) => `${v.path || "design"}: ${v.code}`);

  // Fields the Studio collects that our profile model has nowhere to keep yet.
  const known = new Set(Object.keys(createEmptyAthleteProfile()));
  const unstored = Object.keys(profile.data).filter((key) => !known.has(key)).sort();
  if (profile.data.recruitingStatus === "committed") {
    problems.push("recruitingStatus: our product allows open, not_open and undecided, not committed");
  }
  return { ok: problems.length === 0, problems, heldBack, unstored };
}

function send(res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  res.end(body);
}

const json = (res, status, value) => send(res, status, JSON.stringify(value));

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("too large"), { code: "TOO_LARGE" });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const BANNER_AFTER = '<script src="src/studio/store.js"></script>';

export function createDemoServer({ root = DEFAULT_ROOT } = {}) {
  const base = path.resolve(root);
  let revision = 0;
  let latest = null;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/__demo/mock-adapter.js") {
        if (req.method !== "GET") return send(res, 405, "", "text/plain", { allow: "GET" });
        return send(res, 200, await readFile(ADAPTER), TYPES[".js"]);
      }

      if (url.pathname === "/__demo/save") {
        if (req.method !== "POST") return send(res, 405, "", "text/plain", { allow: "POST" });
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (error) {
          return json(res, error?.code === "TOO_LARGE" ? 413 : 400, { ok: false, problems: ["Unreadable save."] });
        }
        const result = checkSave(body?.profile);
        // Held in memory for this run only, so a reload of the page can be compared.
        if (result.ok) {
          revision += 1;
          latest = { revision, savedAt: new Date().toISOString() };
        }
        return json(res, 200, { ...result, revision, savedAt: latest?.savedAt ?? null });
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        return send(res, 405, "", "text/plain", { allow: "GET, HEAD" });
      }

      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return send(res, 400, "Bad request", "text/plain");
      }
      if (pathname.includes("\0")) return send(res, 400, "Bad request", "text/plain");
      if (pathname.endsWith("/")) pathname += "index.html";
      const file = path.resolve(base, "." + pathname);
      if (file !== base && !file.startsWith(base + path.sep)) return send(res, 403, "Forbidden", "text/plain");

      let info;
      try {
        info = await stat(file);
      } catch {
        return send(res, 404, "Not found", "text/plain");
      }
      if (!info.isFile()) return send(res, 404, "Not found", "text/plain");

      let body = await readFile(file);
      const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      // The only change to anything served: the Studio page gets the mock save script,
      // placed straight after the Studio's own store. The file on disk is not touched.
      if (file === path.join(base, "studio-v1", "studio.html")) {
        const text = body.toString("utf8");
        if (text.includes(BANNER_AFTER)) {
          body = Buffer.from(
            text.replace(BANNER_AFTER, () => `${BANNER_AFTER}\n<script src="/__demo/mock-adapter.js"></script>`)
          );
        }
      }
      return send(res, 200, req.method === "HEAD" ? "" : body, type);
    } catch {
      return send(res, 500, "Server error", "text/plain");
    }
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8738);
  const root = process.env.DESIGN_ROOT ?? DEFAULT_ROOT;
  try {
    if (!(await stat(path.join(root, "studio-v1", "studio.html"))).isFile()) throw new Error("missing");
  } catch {
    console.error(`No design snapshot at ${root}. Set DESIGN_ROOT to its design-reference folder.`);
    process.exit(1);
  }
  createDemoServer({ root }).listen(port, "127.0.0.1", () => {
    const origin = `http://127.0.0.1:${port}`;
    console.log("MOCK DEMO of design-v1.2. Local only: nothing is sent anywhere, nothing is stored.");
    console.log(`  Homepage:         ${origin}/homepage-v2/index.html`);
    console.log(`  Studio editor:    ${origin}/studio-v1/studio.html?ex=jordan-bell`);
    console.log(`  Athlete page:     ${origin}/studio-v1/site.html?ex=jordan-bell`);
    console.log(`  Public fields:    ${origin}/studio-v1/site.html?ex=jordan-bell&view=public`);
  });
}
