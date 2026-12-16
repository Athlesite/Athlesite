import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isAcceptableHighlightUrl } from "@/lib/highlight-url";
import { highlightHref, highlightUrlProblem, isAcceptableFilmLink } from "@/lib/studio-render/sections";

/** A broad corpus: hand-picked edge cases plus every combination of the pieces an address is made of. */
function corpus(): string[] {
  const out = new Set<string>([
    "", " ", "https://", "https:///", "https://a", "https://a.b", "https://example.com", "https://example.com/watch?v=abc",
    "http://example.com", "HTTP://EXAMPLE.COM", "HTTPS://EXAMPLE.COM/x", "ftp://example.com", "javascript:alert(1)", "data:text/html,x",
    "//example.com", "example.com", "www.example.com/x", "https://user@example.com", "https://user:pw@example.com", "https://@example.com",
    "https://127.0.0.1", "https://[::1]", "https://1.2.3.4:80", "https://localhost", "https://xn--e1afmkfd.xn--p1ai", "https://münchen.de",
    "https://example.com:0", "https://example.com:65535", "https://example.com:65536", "https://example.com:999999", "https://example.com:",
    "https://example.com:80a", "https://exa mple.com", "https://example.com/a b", "https://example.com\\x", "https://example.com/\tx",
    "https://example.com/​x", "https://example.com/ x", "https://example.com/﻿x", "https://example.com/ x", " https://example.com",
    "https://-a.com", "https://a-.com", "https://a..com", "https://.a.com", "https://a_b.com", "https://a.b_c.d-e.com/x",
    "https://youtu.be/dQw4w9WgXcQ", "http://youtu.be/dQw4w9WgXcQ", "youtu.be/dQw4w9WgXcQ", "youtu.be/dQw4w9WgXc", "youtu.be/dQw4w9WgXcQQ",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "http://www.youtube.com/watch?v=dQw4w9WgXcQ", "www.youtube.com/watch?v=dQw4w9WgXcQ",
    "youtube.com/watch?v=dQw4w9WgXcQ&t=5", "youtube.com/watch?x=1&v=dQw4w9WgXcQ", "youtube.com/watch?%76=dQw4w9WgXcQ", "youtube.com/watch?v=short",
    "m.youtube.com/watch?v=dQw4w9WgXcQ", "music.youtube.com/watch?v=dQw4w9WgXcQ", "youtube.com/embed/dQw4w9WgXcQ", "youtube.com/shorts/dQw4w9WgXcQ/",
    "youtube.com/shorts/dQw4w9WgXcQ/extra", "youtube.com/playlist?list=PL12345678901", "youtube.com", "https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ",
    "https://www.hudl.com/video/3/12345/abc", "https://vimeo.com/123", "https://example.com/#frag", "https://example.com?x=1", "https://example.com#x",
  ]);
  const schemes = ["", "http://", "https://", "HTTPS://", "ftp://", "mailto:", "javascript:", "//", "https:/", "https:"];
  const hosts = ["example.com", "a.b.c", "EXAMPLE.com", "1.2.3.4", "[::1]", "a@b.com", "xn--a.com", "ex ample.com", "youtu.be", "www.youtube.com", "m.youtube.com", "evil.com", "a_b.com", "-x.com", "x-.com", "münchen.de", "a.b-c.d"];
  const ports = ["", ":80", ":0", ":65535", ":65536", ":123456", ":", ":x"];
  const paths = ["", "/", "/x", "/watch?v=dQw4w9WgXcQ", "/embed/dQw4w9WgXcQ", "/shorts/dQw4w9WgXcQ", "/dQw4w9WgXcQ", "?a=b", "#f", "/a b", "/a\\b", "/​"];
  for (const s of schemes) for (const h of hosts) for (const p of ports) for (const t of paths) out.add(s + h + p + t);
  return [...out];
}

describe("the film-link rule the Studio uses is the product's rule", () => {
  it("the approved Studio copy and the product's own rule agree on every address in a large corpus", () => {
    const addresses = corpus();
    assert.ok(addresses.length > 15_000, "corpus: " + addresses.length);
    let accepted = 0;
    for (const raw of addresses) {
      const url = raw.trim();
      const product = isAcceptableHighlightUrl(url);
      assert.equal(isAcceptableFilmLink(url), product, JSON.stringify(url));
      assert.equal(highlightUrlProblem(raw) === "", product, "problem text vs rule: " + JSON.stringify(raw));
      if (product) accepted += 1;
    }
    assert.ok(accepted > 100 && accepted < addresses.length / 2, "a real mix of accepted and refused: " + accepted);
  });

  it("empty and unfinished rows are fine: nothing to fix", () => {
    for (const empty of ["", "   ", "\t", null, undefined]) assert.equal(highlightUrlProblem(empty), "");
  });

  it("each kind of refusal says what to fix, in Willy's words, and never repeats the input", () => {
    const cases: [string, RegExp][] = [
      ["http://example.com/x", /change http:\/\/ to https:\/\//],
      ["example.com/x", /Add https:\/\/ to the start/],
      ["https://exa mple.com", /can.t have spaces/],
      ["https://127.0.0.1/x", /can.t be used/],
      ["https://user@example.com", /can.t be used/],
      ["https://xn--e1afmkfd.test", /can.t be used/],
      ["https://example.com:99999", /can.t be used/],
      ["ftp://example.com", /starts with https:\/\//],
      ["javascript:alert(1)", /doesn.t look like a web address|starts with https/],
      ["not a link", /can.t have spaces/],
      ["hello", /doesn.t look like a web address/],
    ];
    for (const [url, message] of cases) {
      const said = highlightUrlProblem(url);
      assert.match(said, message, url);
      assert.ok(!said.includes(url) || url.length < 6, "the message does not echo what was typed: " + url);
    }
  });

  it("the page links only what the rule accepts, and adds https to the YouTube forms typed without it", () => {
    assert.equal(highlightHref("https://example.com/x"), "https://example.com/x");
    assert.equal(highlightHref("youtu.be/dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
    assert.equal(highlightHref("http://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    for (const bad of ["http://example.com", "javascript:alert(1)", "", "example.com", "https://127.0.0.1"]) assert.equal(highlightHref(bad), "", bad);
    for (const raw of corpus().slice(0, 4000)) {
      const href = highlightHref(raw);
      if (href !== "") assert.ok(/^https:\/\//i.test(href) && isAcceptableHighlightUrl(href), JSON.stringify(raw) + " -> " + href);
    }
  });
});
