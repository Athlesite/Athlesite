/**
 * Which highlight links a profile draft may hold.
 *
 * The same rule, step for step, as `private.draft_highlight_url_ok` in
 * db/m1/01_draft_field_validation.sql. Change both together: the tests compare
 * them on thousands of generated addresses.
 *
 * It does not use JavaScript's `URL` parser. SQL has no equivalent, and the
 * parser's own answers change between versions, so an athlete could be told a
 * link is fine and then have the save refused.
 *
 * This runs in the athlete's browser, so it is for telling them early. The
 * database is what enforces it.
 */

/** Control characters, a backslash, and everything JavaScript counts as space. */
const FORBIDDEN =
  /[\u0000-\u0020\u007f-\u00a0\\\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

/** Letters A to Z only. `toLowerCase` would also turn some other characters into them. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** Plain host names only: no user name, IP address or non-ASCII name. */
function isPlainAuthority(authority: string): boolean {
  if (!/^([a-z0-9_-]+\.)*[a-z][a-z0-9_-]*(:[0-9]{1,5})?$/.test(authority)) return false;
  const [host, port = ""] = authority.split(":");
  // An encoded international name can itself be malformed, and only a parser knows.
  if (/(^|\.)xn--/.test(host)) return false;
  return port === "" || Number(port) <= 65535;
}

/** A form `getYouTubeVideoId` reads, so the page shows an embed and never a link. */
function isEmbeddableYouTube(authority: string, rest: string): boolean {
  const host = authority.replace(/^www\./, "");
  const [beforeFragment] = rest.split("#");
  const [path] = beforeFragment.split("?");

  if (host === "youtu.be") return /^\/[A-Za-z0-9_-]{11}\/?$/.test(path);
  if (host !== "youtube.com" && host !== "m.youtube.com" && host !== "music.youtube.com") {
    return false;
  }

  if (path === "/watch") {
    // The first `v` decides. A percent-encoded key might spell `v`, so it is refused.
    for (const parameter of beforeFragment.slice("/watch?".length).split("&")) {
      const [key] = parameter.split("=");
      if (key.includes("%")) return false;
      if (key === "v") return /^v=[A-Za-z0-9_-]{11}$/.test(parameter);
    }
    return false;
  }

  return /^\/(embed|shorts)\/[A-Za-z0-9_-]{11}\/?$/.test(path);
}

/**
 * True for an empty slot, an `https://` address with a plain host name, or a
 * YouTube address the profile page embeds, which may be typed with `http` or
 * without a scheme. Expects the text already trimmed.
 */
export function isAcceptableHighlightUrl(url: string): boolean {
  if (url === "") return true;
  if (FORBIDDEN.test(url)) return false;

  const parts = /^(?:([A-Za-z]+):\/\/)?([^/?#]*)(.*)$/.exec(url);
  if (!parts) return false;
  const scheme = asciiLower(parts[1] ?? "");
  const authority = asciiLower(parts[2]);

  if (scheme === "https") return isPlainAuthority(authority);
  if (scheme === "" || scheme === "http") return isEmbeddableYouTube(authority, parts[3]);
  return false;
}
