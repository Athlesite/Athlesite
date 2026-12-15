/**
 * Turns the approved renderer's page into one safe to show inside a sandboxed preview frame.
 * LOCAL DEVELOPMENT ONLY, NOT SECURITY-APPROVED.
 *
 * The core output stays exactly what Willy's reference renderer makes (the golden test proves
 * it). This wrapper only adds containment around it. Every difference is listed in
 * PREVIEW_DIFFERENCES and in docs/proposals/studio-u1-looks.md, and none is relaxed to keep a
 * hash equal.
 *
 *  1. A content policy meta is the first thing in the page. The page can run only its own
 *     site.js (by exact address) and its own inline scripts (by hash), and can load styles,
 *     images and fonts only from the preview's own address. It cannot connect anywhere, frame
 *     anything, submit a form, or change its base.
 *  2. The Google font links are removed unless fonts are explicitly asked for, so a test run
 *     needs no network and shows the deterministic fallback fonts.
 *  3. A small fixed script (hashed) keeps links inside the frame: in-page links scroll, every
 *     other link does nothing. A parent cannot intercept clicks in a sandboxed frame, and with
 *     a base address a "#section" link would otherwise navigate away.
 *  4. The page is marked noindex and sends no referrer.
 *
 * The frame itself must be sandbox="allow-scripts" and never allow-same-origin.
 */

import { createHash } from "node:crypto";

export type PreviewDocumentOptions = {
  /** The preview's own origin, for example http://localhost:3000 . Checked, never trusted. */
  origin: string;
  /** Allow the Google font hosts. Off for tests and deterministic runs. */
  fonts?: "fallback" | "google";
};

export const PREVIEW_DIFFERENCES = [
  "A content-policy meta, noindex and no-referrer metas, and a fixed link-guard script are added to the head.",
  "Google font preconnect and stylesheet links are removed unless fonts=google (fallback fonts are used instead).",
] as const;

const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;
const INTRO_SCRIPT = /^\(function\(\)\{var m="(session|always|never)",k="athlesite-intro-[a-z0-9-]*",d=document\.documentElement;/;
const MOUNT = "/studio-lab/";

export function isValidOrigin(origin: string): boolean {
  return ORIGIN_RE.test(origin) && !origin.includes("..");
}

/** Hash used by the content policy for an inline script's exact text. */
export function scriptHash(text: string): string {
  return "'sha256-" + createHash("sha256").update(text, "utf8").digest("base64") + "'";
}

/** Keeps every click inside the frame. Fixed text, so its hash is fixed too. */
export const LINK_GUARD = [
  "(function(){",
  "function a(n){while(n&&n.nodeType===1){if(n.localName==='a'||n.localName==='area')return n;n=n.parentNode}return null}",
  "document.addEventListener('click',function(e){var l=a(e.target);if(!l)return;",
  "var h=l.getAttribute('href');if(h===null)return;e.preventDefault();",
  "if(h.charAt(0)==='#'){var id=decodeURIComponent(h.slice(1));var t=id?document.getElementById(id):document.documentElement;",
  "if(t&&t.scrollIntoView)t.scrollIntoView()}},true);",
  "document.addEventListener('submit',function(e){e.preventDefault()},true);",
  "})();",
].join("");

const FONT_LINKS = [
  /<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">/g,
  /<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com"(?: crossorigin)?>/g,
  /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/[^"]*">/g,
];

export function buildPolicy(origin: string, inlineScripts: string[], fonts: "fallback" | "google"): string {
  const mount = origin + MOUNT;
  const scripts = [mount + "src/site/site.js", scriptHash(LINK_GUARD), ...inlineScripts.map(scriptHash)];
  const style = ["'unsafe-inline'", mount, ...(fonts === "google" ? ["https://fonts.googleapis.com"] : [])];
  const font = [mount, ...(fonts === "google" ? ["https://fonts.gstatic.com"] : [])];
  return [
    "default-src 'none'",
    "script-src " + scripts.join(" "),
    "style-src " + style.join(" "),
    "img-src " + mount + " data:",
    "font-src " + font.join(" "),
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "media-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri " + mount,
  ].join("; ");
}

export function toPreviewDocument(html: string, options: PreviewDocumentOptions): string {
  const { origin } = options;
  const fonts = options.fonts ?? "fallback";
  if (!isValidOrigin(origin)) throw new Error("preview origin is not a plain http(s) origin");

  let doc = html;
  if (fonts === "fallback") for (const re of FONT_LINKS) doc = doc.replace(re, "");

  // Only the renderer's own opening-animation script, and only inside the head, is allowed by
  // hash. A script that turned up anywhere else (say, through a rendering bug) gets no hash and
  // so cannot run.
  const headEnd = doc.indexOf("</head>");
  const headPart = headEnd === -1 ? "" : doc.slice(0, headEnd);
  const inline: string[] = [];
  for (const m of headPart.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    if (INTRO_SCRIPT.test(m[1])) inline.push(m[1]);
  }

  const policy = buildPolicy(origin, inline, fonts);
  const head =
    '<meta http-equiv="Content-Security-Policy" content="' + policy.replace(/"/g, "&quot;") + '">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
    "<script>" + LINK_GUARD + "</script>";

  const charset = '<meta charset="utf-8">';
  if (!doc.includes(charset)) throw new Error("page has no charset meta to anchor the policy to");
  return doc.replace(charset, charset + head);
}
