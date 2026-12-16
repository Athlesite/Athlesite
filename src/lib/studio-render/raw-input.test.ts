import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RAW_LIMITS, nestingOf, parseStudioProfileText, readBoundedText } from "@/lib/studio-render/raw-input";
import { EXAMPLES } from "@/lib/studio-render/ported/mock-athletes";

const slugs = Object.keys(EXAMPLES);
const body = (text: string | Uint8Array, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", body: text as BodyInit, headers });

describe("raw profile text is bounded and checked before it is parsed", () => {
  it("accepts every approved example unchanged", () => {
    for (const slug of slugs) {
      const text = JSON.stringify(EXAMPLES[slug]);
      assert.ok(text.length < 30_000, slug + " is far under the limit");
      const result = parseStudioProfileText(text);
      assert.ok(result.ok, slug);
      if (result.ok) assert.deepEqual(result.changes, [], slug);
    }
  });

  it("refuses non-text, oversized text, deep nesting and invalid JSON with a fixed reason", () => {
    for (const bad of [null, undefined, 5, {}, ["x"], new Uint8Array(3)]) assert.deepEqual(parseStudioProfileText(bad), { ok: false, reason: "not-text" });
    assert.deepEqual(parseStudioProfileText(" ".repeat(RAW_LIMITS.chars + 1)), { ok: false, reason: "too-large" });
    assert.deepEqual(parseStudioProfileText("[".repeat(200_000)), { ok: false, reason: "too-deep" });
    assert.deepEqual(parseStudioProfileText('{"data":' + "[".repeat(30) + "]".repeat(30) + ',"design":{}}'), { ok: false, reason: "too-deep" });
    for (const bad of ["", "{", "{'data':1}", "undefined", "{\"data\":{},\"design\":{}} trailing", "﻿{\"data\":{}}"]) {
      assert.deepEqual(parseStudioProfileText(bad), { ok: false, reason: "not-json" }, JSON.stringify(bad));
    }
  });

  it("refuses the wrong shape", () => {
    for (const bad of ["[]", "null", "5", '"text"', "{}", '{"data":{}}', '{"design":{}}', '{"data":[],"design":{}}', '{"data":{},"design":"x"}']) {
      assert.deepEqual(parseStudioProfileText(bad), { ok: false, reason: "wrong-shape" }, bad);
    }
  });

  it("is not fooled by brackets inside strings, or by escaped quotes", () => {
    const text = JSON.stringify({ data: { bio: "[".repeat(5000) + '\\"' + "{".repeat(5000) }, design: {} });
    assert.ok(nestingOf(text, RAW_LIMITS.depth) <= 3);
    assert.ok(parseStudioProfileText(text).ok);
  });

  it("cleans what it accepts: prototype keys, hidden characters and bad links never get through", () => {
    const text = '{"data":{"__proto__":{"polluted":1},"firstName":"A‮B","highlightLinks":[{"label":"x","url":"javascript:alert(1)"}]},"design":{"look":"constructor"}}';
    const result = parseStudioProfileText(text);
    assert.ok(result.ok);
    if (!result.ok) return;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(result.profile.data.firstName, "AB");
    assert.equal((result.profile.data.highlightLinks as { url: string }[])[0].url, "");
    assert.equal(result.profile.design.look, "");
    assert.ok(result.changes.length >= 3);
  });

  it("refuses a profile that fits the size limit but spends the constraint's whole budget", () => {
    const grid = Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => 1)));
    const text = JSON.stringify({ data: { junk: grid }, design: {} });
    assert.ok(text.length <= RAW_LIMITS.chars, "within the size limit: " + text.length);
    assert.deepEqual(parseStudioProfileText(text), { ok: false, reason: "too-complex" });
  });

  it("a wide, shallow object within the size limit is refused whole, not half-read", () => {
    const keys = Object.fromEntries(Array.from({ length: 300 }, (_, i) => ["k" + i, 1]));
    const result = parseStudioProfileText(JSON.stringify({ data: keys, design: {} }));
    assert.deepEqual(result, { ok: false, reason: "too-complex" });
  });
});

describe("a request body is read with a byte limit that does not trust its own header", () => {
  it("reads a small body", async () => {
    assert.deepEqual(await readBoundedText(body("hello")), { ok: true, text: "hello" });
    assert.deepEqual(await readBoundedText(new Request("http://localhost/x", { method: "POST" })), { ok: true, text: "" });
  });

  it("refuses a declared size over the limit without reading", async () => {
    const stream = new ReadableStream({ pull() {} });
    const request = new Request("http://localhost/x", { method: "POST", body: stream, headers: { "content-length": String(RAW_LIMITS.bytes + 1) }, duplex: "half" } as RequestInit);
    assert.deepEqual(await readBoundedText(request), { ok: false, reason: "too-large" });
    assert.equal(request.bodyUsed, false, "the body was never read, nor locked");
    assert.equal(request.body?.locked, false);
  });

  it("stops reading once the real size passes the limit, whatever the header says", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(100_000);
    const stream = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(chunk); if (pulled > 1000) controller.close(); } });
    const request = new Request("http://localhost/x", { method: "POST", body: stream, headers: { "content-length": "10" }, duplex: "half" } as RequestInit);
    assert.deepEqual(await readBoundedText(request), { ok: false, reason: "too-large" });
    assert.ok(pulled < 20, "stopped early: " + pulled);
  });

  it("an unreadable stream is refused, not thrown", async () => {
    const stream = new ReadableStream({ pull() { throw new Error("broken"); } });
    const request = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    assert.deepEqual(await readBoundedText(request), { ok: false, reason: "unreadable" });
  });

  it("invalid UTF-8 becomes replacement characters, never an error", async () => {
    const result = await readBoundedText(body(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));
    assert.ok(result.ok && result.text.startsWith("{"));
  });
});
