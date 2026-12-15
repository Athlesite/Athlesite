/**
 * Checks a film or profile link the way a draft will, and says why in words an athlete can act on.
 *
 * NOT CONNECTED. Pure.
 *
 * Acceptance is exactly the draft's own rule (`isAcceptableHighlightUrl`, which equals the SQL
 * rule step for step), so the Studio can never call a link fine that the draft then refuses. This
 * file only adds the reason. It does not repair anything: a link that fails is kept as typed.
 *
 * What the Studio used to accept that a draft refuses: `http://` addresses, IP addresses, an
 * address with spaces around it. The adapter trims the spaces (`trimLink`), so that case passes;
 * the others get a message here.
 *
 * An EMPTY link is valid. It is a blank row the athlete has not filled in yet, and a draft
 * accepts it. It is not a refusal reason.
 */

import { isAcceptableHighlightUrl } from "@/lib/highlight-url";

/** The only repair made: spaces around the whole address. Nothing inside it is touched. */
export function trimLink(url: unknown): unknown {
  return typeof url === "string" ? url.trim() : url;
}

/** Null when a draft would accept it, otherwise what to tell the athlete. */
export function linkProblem(url: unknown): string | null {
  if (typeof url !== "string") return "This is not a link.";
  if (isAcceptableHighlightUrl(url)) return null;

  if (/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/.test(url)) {
    return "The link has a space or a hidden character inside it. Paste it again.";
  }
  if (url.includes("\\")) return "The link has a backslash in it. Paste it again.";

  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme === "http") return "Use https:// at the start. This one starts with http://.";
  if (scheme && scheme !== "https") return "Only https:// links can be saved.";
  if (!scheme) return "Paste the whole link, starting with https://";

  const authority = url.slice("https://".length).split(/[/?#]/)[0];
  if (authority.includes("@")) return "Remove the login (the part before @) from the address.";
  if (/^\[/.test(authority) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(authority)) {
    return "Use the site's name, not a number address.";
  }
  if (/[^ -~]/.test(authority) || /(^|\.)xn--/i.test(authority)) {
    return "Use plain letters in the site name (no accents or symbols).";
  }
  const port = /:(\d+)$/.exec(authority)?.[1];
  if (port !== undefined && Number(port) > 65535) return "The port number in the address is not valid.";
  return "That doesn't look like a link that can be saved. Use the full https:// address.";
}

/** The problem for each film or profile link, by position, ready to show. */
export function linkIssues(links: unknown, kind: "Video" | "Profile"): string[] {
  if (!Array.isArray(links)) return [];
  const issues: string[] = [];
  links.forEach((link, index) => {
    const item = typeof link === "object" && link !== null ? (link as Record<string, unknown>) : {};
    const problem = linkProblem(trimLink(item.url));
    if (problem === null) return;
    const label = typeof item.label === "string" && item.label.trim() ? ` "${item.label.trim().slice(0, 40)}"` : "";
    issues.push(`${kind} ${index + 1}${label}: ${problem}`);
  });
  return issues;
}
