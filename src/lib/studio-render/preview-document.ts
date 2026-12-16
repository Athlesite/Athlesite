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
  /**
   * The Studio shell's bridge: the frame reports its scroll position and, once loaded, that it is
   * ready (the parent then sends the position to return to, so it is the NEWEST one, not the one
   * from when the request began) and, in edit mode, which section or field was clicked. Messages
   * go to the parent at `origin` only; the parent checks that they come from its own frame, and
   * the frame accepts a scroll request only from its parent window.
   */
  studio?: { edit: boolean };
};

/** The bridge text. The only variables are a boolean and the checked origin as a JSON string. */
export function studioBridge(origin: string, edit: boolean): string {
  if (!isValidOrigin(origin)) throw new Error("preview origin is not a plain http(s) origin");
  return [
    "(function(o,edit){",
    "function send(m){try{parent.postMessage(m,o)}catch(e){}}",
    "var t=null;",
    "addEventListener('message',function(e){var d=e.data;if(e.source===parent&&d&&d.studio==='scrollTo'&&typeof d.y==='number'&&isFinite(d.y))scrollTo(0,Math.max(0,Math.min(d.y,1e6)))});",
    "addEventListener('load',function(){send({studio:'ready'})});",
    // The position as the old page goes away, so a page replaced before the throttled report fires still hands over the newest one.
    "addEventListener('pagehide',function(){send({studio:'scroll',y:Math.round(scrollY)})});",
    "addEventListener('scroll',function(){if(t)return;t=setTimeout(function(){t=null;send({studio:'scroll',y:Math.round(scrollY)})},120)},{passive:true});",
    "if(edit)document.addEventListener('click',function(e){var n=e.target,f=null,s=null;",
    "while(n&&n.nodeType===1){if(f===null&&n.getAttribute('data-field'))f=n.getAttribute('data-field');",
    "if(n.getAttribute('data-section')){s=n.getAttribute('data-section');break}n=n.parentNode}",
    "if(s!==null||f!==null)send({studio:'pick',section:s,field:f})},true);",
    "})(" + JSON.stringify(origin) + "," + (edit ? "true" : "false") + ");",
  ].join("");
}

/** Edit mode only: every section can be clicked, and says so. */
export const STUDIO_EDIT_CSS =
  "[data-section]:not([data-section=nav]){cursor:pointer}" +
  "[data-section]:not([data-section=nav]):hover{outline:2px solid rgba(37,99,235,.55);outline-offset:-2px}";

export const PREVIEW_DIFFERENCES = [
  "A content-policy meta, noindex and no-referrer metas, and a fixed link-guard script are added to the head.",
  "Google font preconnect and stylesheet links are removed unless fonts=google (fallback fonts are used instead).",
] as const;

const ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;
const reEsc = (t: string) => t.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/**
 * The renderer's whole opening script, pinned character for character. Only two places vary: the
 * mode (one of three words) and the key, which is a JSON string literal (a literal cannot end
 * early, because every quote inside it is escaped). A change anywhere else means no hash.
 */
const INTRO_SCRIPT = new RegExp(
  "^" +
    reEsc('(function(){var m=') + '"(?:session|always|never)"' +
    reEsc(',k=') + '"athlesite-intro-(?:[^"\\\\\\u0000-\\u001f]|\\\\[\\\\"/bfnrt]|\\\\u[0-9a-fA-F]{4})*"' +
    reEsc(",d=document.documentElement;\nif(matchMedia('(prefers-reduced-motion: reduce)').matches||location.hash||/[?&]static=1/.test(location.search))return;\ntry{if(m==='session'){if(sessionStorage.getItem(k))return;sessionStorage.setItem(k,'1')}}catch(e){}\nd.classList.add('intro-running')})()") +
    "$",
);
/** Everything before the policy goes in. Nothing may come ahead of it. */
// The renderer adds one fixed attribute for the calm and off motion settings, and nothing else.
const PROLOGUE_RE = /^<!doctype html><html lang="en"(?: data-motion="(?:calm|off)")?><head><meta charset="utf-8">/;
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

  const prologue = PROLOGUE_RE.exec(html)?.[0];
  if (!prologue) throw new Error("page does not start with the expected prologue");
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

  const bridge = options.studio ? studioBridge(origin, options.studio.edit) : null;
  const policy = buildPolicy(origin, bridge ? [...inline, bridge] : inline, fonts);
  const head =
    '<meta http-equiv="Content-Security-Policy" content="' + policy.replace(/"/g, "&quot;") + '">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
    "<script>" + LINK_GUARD + "</script>" +
    (bridge ? "<script>" + bridge + "</script>" + (options.studio?.edit ? "<style>" + STUDIO_EDIT_CSS + "</style>" : "") : "");

  if (!doc.startsWith(prologue)) throw new Error("page does not start with the expected prologue");
  return prologue + head + doc.slice(prologue.length);
}
