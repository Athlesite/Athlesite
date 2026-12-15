/** The link rule: the draft's own acceptance, plus a reason in words for each refusal. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { isAcceptableHighlightUrl } from "@/lib/highlight-url";
import { linkIssues, linkProblem, trimLink } from "@/lib/studio-link-check";

/** The Studio's own pattern, as it was, to show where it and the draft disagree. */
const studioAccepts = (u: string) => /^https?:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#][^\s]*)?$/i.test(u.trim());

describe("acceptance is exactly the draft's", () => {
  const inputs = [
    "", "https://www.hudl.com/video/3/12345/abcdef", "https://vimeo.com/123456789", "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "http://www.youtube.com/watch?v=dQw4w9WgXcQ", "http://example.com/video",
    "https://example.com/my highlights", "www.hudl.com/video/3/1", "hudl.com/profile/123", "https://localhost/x",
    "https://exa_mple.com/x", "https://example.com\\x", "https://user:pass@example.com/x", "https://192.168.0.1/x",
    "https://münchen.de/x", "javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "mailto:a@b.co",
    "https://example.com:70000/x", "https://example.com:8080/x", "https://example.com/x?a=1&b=2#t", "//example.com/x",
    "https://[::1]/x", "https://example.com/" + String.fromCharCode(0), "https://example.com/" + String.fromCharCode(0x200b), "HTTPS://EXAMPLE.COM/X", " https://a.com/x",
  ];
  test("a link has a problem if and only if the draft would refuse it", () => {
    for (const input of inputs) {
      assert.equal(linkProblem(input) === null, isAcceptableHighlightUrl(input), JSON.stringify(input));
    }
  });

  test("every refusal comes with a sentence", () => {
    for (const input of inputs) {
      const problem = linkProblem(input);
      if (problem !== null) assert.ok(problem.length > 10 && /[.:]$/.test(problem) === false || problem.endsWith("."), input);
    }
  });
});

describe("the differences between the Studio's old rule and the draft's", () => {
  test("an empty link is valid: it is a blank row, not a refusal", () => {
    assert.equal(linkProblem(""), null);
    assert.equal(studioAccepts(""), false, "the Studio's pattern alone would have said no");
  });

  test("http:// is refused with the fix named, and a YouTube http link the draft allows is not", () => {
    assert.equal(studioAccepts("http://example.com/video"), true);
    assert.match(linkProblem("http://example.com/video") ?? "", /Use https:\/\//);
    assert.equal(linkProblem("http://www.youtube.com/watch?v=dQw4w9WgXcQ"), null);
  });

  test("a number address is refused, and says why", () => {
    assert.equal(studioAccepts("https://192.168.0.1/x"), true);
    assert.match(linkProblem("https://192.168.0.1/x") ?? "", /not a number address/);
    assert.match(linkProblem("https://[::1]/x") ?? "", /not a number address/);
  });

  test("spaces around a link are trimmed before the check, so a padded link passes; spaces inside do not", () => {
    assert.equal(linkProblem("  https://www.hudl.com/video/1  "), "The link has a space or a hidden character inside it. Paste it again.");
    assert.equal(linkProblem(trimLink("  https://www.hudl.com/video/1  ")), null);
    assert.match(linkProblem("https://example.com/my highlights") ?? "", /space or a hidden character/);
    assert.match(linkProblem("https://example.com/" + String.fromCharCode(0xa0)) ?? "", /space or a hidden character/);
  });

  test("hosts the Studio refused and the draft accepts are accepted: the draft decides", () => {
    assert.equal(studioAccepts("https://localhost/x"), false);
    assert.equal(linkProblem("https://localhost/x"), null);
    assert.equal(linkProblem("https://exa_mple.com/x"), null);
  });
});

describe("unsupported schemes and other bad input", () => {
  test("only https is a web link we can save", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "ftp://example.com/x", "mailto:a@b.co", "file:///etc/passwd"]) {
      assert.equal(linkProblem(bad), "Only https:// links can be saved.", bad);
    }
  });

  test("a link without a scheme says to paste the whole link", () => {
    for (const bad of ["www.hudl.com/video/3/1", "hudl.com/profile/123", "//example.com/x", "example"]) {
      assert.match(linkProblem(bad) ?? "", /starting with https:\/\//, bad);
    }
  });

  test("a login, a hidden character, an accent, a backslash and a bad port are each named", () => {
    assert.match(linkProblem("https://user:pass@example.com/x") ?? "", /Remove the login/);
    assert.match(linkProblem("https://münchen.de/x") ?? "", /plain letters/);
    assert.match(linkProblem("https://xn--mnchen-3ya.de/x") ?? "", /plain letters/);
    assert.match(linkProblem("https://example.com\\x") ?? "", /backslash/);
    assert.match(linkProblem("https://example.com:70000/x") ?? "", /port number/);
  });

  test("anything that is not text is not a link, and nothing throws", () => {
    for (const bad of [null, undefined, 5, true, [], {}, ["https://a.com"]]) {
      assert.equal(linkProblem(bad), "This is not a link.", String(bad));
    }
    assert.equal(trimLink(5), 5);
    assert.equal(trimLink(null), null);
  });
});

describe("linkIssues", () => {
  test("names each bad link by position and title, and leaves good and empty ones out", () => {
    const issues = linkIssues(
      [
        { label: "Season", url: "https://www.hudl.com/video/1" },
        { label: "Old one", url: "http://example.com/v" },
        { label: "", url: "" },
        { label: "Padded", url: "  https://vimeo.com/1  " },
        { label: "No scheme", url: "www.hudl.com/x" },
      ],
      "Video"
    );
    assert.equal(issues.length, 2);
    assert.match(issues[0], /^Video 2 "Old one": Use https:\/\//);
    assert.match(issues[1], /^Video 5 "No scheme": Paste the whole link/);
  });

  test("is safe on anything", () => {
    assert.deepEqual(linkIssues(undefined, "Video"), []);
    assert.deepEqual(linkIssues("x", "Video"), []);
    assert.deepEqual(linkIssues([null, 5, "x"], "Video").length, 3);
  });
});
