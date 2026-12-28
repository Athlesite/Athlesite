/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/src/highlight-url.js  (design-v1.13, commit 610e049)
 *   sha256 : c2f8e95f59f0745481b6bb89959068997c62f0643e3e95031f48440b014d71bc
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (wrapper and window references only)
 *
 * The body is the approved code, unchanged: only the wrapper and the references to `window` differ,
 * so that importing this module does nothing and the code can run on the server. It is not typed
 * inside on purpose (a faithful port first; typing is later work). The typed entry point is
 * ../index.ts. If the snapshot changes, run the script again; the golden tests say whether the
 * output still matches.
 */
type Dict = Record<string, any>;
/*
 * Athlesite — which film (highlight) links a draft may hold.
 *
 * A step-for-step copy of the product's rule: `src/lib/highlight-url.ts` on main (CFul, 2026-12), which
 * matches `private.draft_highlight_url_ok` in the database. Change all three together. It deliberately
 * doesn't use JavaScript's URL parser (SQL has no equivalent, and the parser's answers vary by version).
 *
 * Accepted: an empty slot (a row still being filled in); an https:// address with a plain host name (no
 * user name, IP address or encoded international name; a port no higher than 65535); a YouTube address the
 * page embeds, which may also be typed with http:// or with no scheme. Expects the text already trimmed.
 *
 *   A.isAcceptableHighlightUrl(url)  → true / false   (the product's rule)
 *   A.highlightUrlProblem(url)       → '' or what to tell the athlete (the Studio's wording)
 *   A.highlightHref(url)             → the address to link to on the page ('' if not acceptable)
 */
export function install(A: Dict): void {

  // Control characters, a backslash, and everything JavaScript counts as space.
  const FORBIDDEN = /[\u0000-\u0020\u007f-\u00a0\\\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;
  // Letters A to Z only: toLowerCase would also turn some other characters into them.
  const asciiLower = (text) => text.replace(/[A-Z]/g, (l) => l.toLowerCase());

  /** Plain host names only: no user name, IP address or non-ASCII name. */
  function isPlainAuthority(authority) {
    if (!/^([a-z0-9_-]+\.)*[a-z][a-z0-9_-]*(:[0-9]{1,5})?$/.test(authority)) return false;
    const [host, port = ''] = authority.split(':');
    if (/(^|\.)xn--/.test(host)) return false;
    return port === '' || Number(port) <= 65535;
  }

  /** A form the page embeds as a YouTube video. */
  function isEmbeddableYouTube(authority, rest) {
    const host = authority.replace(/^www\./, '');
    const [beforeFragment] = rest.split('#');
    const [path] = beforeFragment.split('?');
    if (host === 'youtu.be') return /^\/[A-Za-z0-9_-]{11}\/?$/.test(path);
    if (host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'music.youtube.com') return false;
    if (path === '/watch') {
      // The first `v` decides. A percent-encoded key might spell `v`, so it is refused.
      for (const parameter of beforeFragment.slice('/watch?'.length).split('&')) {
        const [key] = parameter.split('=');
        if (key.includes('%')) return false;
        if (key === 'v') return /^v=[A-Za-z0-9_-]{11}$/.test(parameter);
      }
      return false;
    }
    return /^\/(embed|shorts)\/[A-Za-z0-9_-]{11}\/?$/.test(path);
  }

  const split = (url) => /^(?:([A-Za-z]+):\/\/)?([^/?#]*)(.*)$/.exec(url);

  function isAcceptableHighlightUrl(url) {
    if (url === '') return true;
    if (FORBIDDEN.test(url)) return false;
    const parts = split(url);
    if (!parts) return false;
    const scheme = asciiLower(parts[1] || ''), authority = asciiLower(parts[2]);
    if (scheme === 'https') return isPlainAuthority(authority);
    if (scheme === '' || scheme === 'http') return isEmbeddableYouTube(authority, parts[3]);
    return false;
  }

  /** What to tell an athlete whose link won't save, in plain words; '' when it's fine. */
  function highlightUrlProblem(raw) {
    const url = String(raw || '').trim();
    if (isAcceptableHighlightUrl(url)) return '';
    if (/\s/.test(url)) return 'A link can’t have spaces in it. Paste the address on its own, starting with https://';
    const parts = split(url) || [];
    const scheme = asciiLower(parts[1] || '');
    const authority = asciiLower(parts[2] || '');
    if (scheme === 'http') return isPlainAuthority(authority) ? 'Use the secure version of this link: change http:// to https://' : 'This doesn’t look like a web address. Paste the whole link, starting with https://';
    if (scheme === '') return /\./.test(authority) && isPlainAuthority(authority) ? 'Add https:// to the start of the link.' : 'This doesn’t look like a web address. Paste the whole link, starting with https://';
    if (scheme !== 'https') return 'Use a web link that starts with https://';
    return 'This address can’t be used. Paste the link from your video’s Share button, starting with https://';
  }

  /** The address the page links to: accepted YouTube forms typed without https become https. */
  function highlightHref(raw) {
    const url = String(raw || '').trim();
    if (!url || !isAcceptableHighlightUrl(url)) return '';
    const parts = split(url);
    const scheme = asciiLower(parts[1] || '');
    return scheme === 'https' ? url : `https://${parts[2]}${parts[3]}`;
  }

  /** "Check out my film! https://…", as a phone's Share button copies it → just the link. Anything else, or more
   *  than one link, comes back as it was. */
  function linkIn(pasted) {
    const all = String(pasted || '').match(/https?:\/\/[^\s<>"“”]+/gi) || [];
    return all.length === 1 && /\s/.test(String(pasted).trim()) ? all[0].replace(/[).,!?;:'’]+$/, '') : pasted;
  }

  A.linkIn = linkIn;
  A.isAcceptableHighlightUrl = isAcceptableHighlightUrl;
  A.highlightUrlProblem = highlightUrlProblem;
  A.highlightHref = highlightHref;
}
