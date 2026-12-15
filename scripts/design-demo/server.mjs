/**
 * Local demo of Willy's approved design (design-v1.2) with our draft-saving ADAPTER in front of it.
 *
 * LOCAL ONLY. No Supabase, no network beyond this computer, nothing written to disk, and no
 * browser storage: the loader blocks the Studio's own storage of the profile.
 *
 * What it does:
 *   - serves the design snapshot folder READ-ONLY, byte for byte, on 127.0.0.1;
 *   - changes ONE response: `studio-v1/studio.html` gets an import map and one script after the
 *     Studio's store (the snapshot on disk is not touched). That script hands every change to the
 *     draft bridge and shows its status;
 *   - serves a few of our own TypeScript modules to the browser, converted to JavaScript as
 *     they are read: only files directly in `src/lib/` and `src/test-support/`, never tests,
 *     server files or sub-folders (so not `lib/supabase/`);
 *   - the save goes to a MOCK backend that lives in the page. Nothing is stored anywhere.
 *
 * Run:  npm run demo:design   (then open the address it prints)
 */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(here, "../../../athlesite-design-ref/design-reference");
const SRC_ROOT = path.resolve(here, "../../src");
const DEMO_FILES = new Set(["studio-loader.js", "studio-boot.js"]);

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

const STORE_TAG = '<script src="src/studio/store.js"></script>';
const IMPORT_MAP = '<script type="importmap">{"imports":{"@/":"/__src/"}}</script>';
const LOADER_TAG = '<script src="/__demo/studio-loader.js"></script>';

function send(res, status, body, type = "text/plain", extra = {}) {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
  res.end(body);
}

/** The page the Studio loads: unchanged, plus the import map and the loader. */
export function injectLoader(html) {
  if (!html.includes(STORE_TAG) || !html.includes("</head>")) return html;
  return html
    .replace("</head>", () => `${IMPORT_MAP}\n</head>`)
    .replace(STORE_TAG, () => `${STORE_TAG}\n${LOADER_TAG}`);
}

/** Only our own pure modules may be sent to the browser. */
export function sourceFileFor(rel) {
  const clean = rel.replace(/\.ts$/, "");
  // One level only: `lib/supabase/client` and the like are never sent.
  if (!/^(lib|test-support)\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(clean) || clean.includes("..")) return null;
  if (/\.(test|server|interaction)(\.|$)/.test(clean)) return null;
  const file = path.resolve(SRC_ROOT, `${clean}.ts`);
  return file.startsWith(SRC_ROOT + path.sep) ? file : null;
}

export function toBrowserModule(source, fileName) {
  return ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
      isolatedModules: true,
    },
  }).outputText;
}

export function createDemoServer({ root = DEFAULT_ROOT } = {}) {
  const base = path.resolve(root);

  return http.createServer(async (req, res) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "", "text/plain", { allow: "GET, HEAD" });
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return send(res, 400, "Bad request");
      }
      if (pathname.includes("\0")) return send(res, 400, "Bad request");

      if (pathname.startsWith("/__demo/")) {
        const name = pathname.slice("/__demo/".length);
        if (!DEMO_FILES.has(name)) return send(res, 404, "Not found");
        return send(res, 200, await readFile(path.join(here, name)), TYPES[".js"]);
      }

      if (pathname.startsWith("/__src/")) {
        const file = sourceFileFor(pathname.slice("/__src/".length));
        if (!file) return send(res, 404, "Not found");
        let source;
        try {
          source = await readFile(file, "utf8");
        } catch {
          return send(res, 404, "Not found");
        }
        return send(res, 200, req.method === "HEAD" ? "" : toBrowserModule(source, file), TYPES[".js"]);
      }

      if (pathname.endsWith("/")) pathname += "index.html";
      const file = path.resolve(base, "." + pathname);
      if (file !== base && !file.startsWith(base + path.sep)) return send(res, 403, "Forbidden");

      let info;
      try {
        info = await stat(file);
      } catch {
        return send(res, 404, "Not found");
      }
      if (!info.isFile()) return send(res, 404, "Not found");

      let body = await readFile(file);
      const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      if (file === path.join(base, "studio-v1", "studio.html")) body = Buffer.from(injectLoader(body.toString("utf8")));
      return send(res, 200, req.method === "HEAD" ? "" : body, type);
    } catch {
      return send(res, 500, "Server error");
    }
  });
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
    console.log("MOCK DEMO of design-v1.2 with the draft adapter. Local only: nothing is stored, nothing is sent.");
    console.log(`  Studio editor:    ${origin}/studio-v1/studio.html?ex=jordan-bell`);
    console.log(`  Homepage:         ${origin}/homepage-v2/index.html`);
    console.log(`  Athlete page:     ${origin}/studio-v1/site.html?ex=jordan-bell`);
    console.log(`  Public fields:    ${origin}/studio-v1/site.html?ex=jordan-bell&view=public`);
  });
}
