import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { createDraftPhotoScope, type DraftPhotoScope } from "@/studio/draft-photos";
import { sha256Hex, type MediaTransport, type PreviewMaker } from "@/lib/draft-media";
import { startLocalBackend } from "../../scripts/studio-lab/local-backend.mjs";

/**
 * One account's draft photos: upload, preview, replace, remove and cleanup, against the local backend's model of the draft bucket
 * (real HTTP on loopback, real SQL for eligibility). The preview copy is made by a stand-in that keeps the bytes visible.
 */

const png = (n: number) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, n, n + 1, n + 2, n + 3])], { type: "image/png" });
const preview: PreviewMaker = async (bytes) => `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
const until = async (done: () => boolean, ms = 3000) => { for (let left = ms; left > 0 && !done(); left -= 10) await new Promise((r) => setTimeout(r, 10)); };

describe("a draft photo scope", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const tokenOf = async (role: "A" | "B" | "C" | "D") => {
    const response = await fetch(`${backend.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: backend.identities[role].email, password: backend.identities[role].password }) });
    return ((await response.json()) as { access_token: string }).access_token;
  };
  async function open(role: "A" | "B" | "C" | "D", wrap?: (f: typeof fetch) => typeof fetch) {
    let token: string | null = await tokenOf(role);
    const transport: MediaTransport = { origin: backend.url, key: backend.key, fetch: wrap ? wrap(globalThis.fetch) : globalThis.fetch, token: async () => token };
    const scope = createDraftPhotoScope({ transport, ownerId: backend.identities[role].id, preview });
    return { scope, signOut: () => { token = null; }, transport };
  }
  const objectsOf = (role: "A" | "B" | "C" | "D") => [...backend.objects.keys()].filter((key: string) => key.startsWith(backend.identities[role].id + "/"));

  it("uploads to a new random path in the owner's hero folder, shows a preview copy, and fingerprints exactly the uploaded bytes", async () => {
    const { scope } = await open("A");
    const file = png(1);
    const result = await scope.upload(file);
    assert.equal(result.kind, "uploaded");
    if (result.kind !== "uploaded") return;
    assert.match(result.path, new RegExp(`^${backend.identities.A.id}/hero/[0-9a-f-]{36}\\.png$`));
    const shown = scope.snapshot().displays.get(result.path)!;
    assert.ok(shown.dataUrl.startsWith("data:image/jpeg;base64,"));
    const stored = backend.objects.get(result.path).bytes as Buffer;
    assert.equal(shown.sha256, createHash("sha256").update(stored).digest("hex"), "the fingerprint is of the stored bytes");
    assert.equal(shown.sha256, await sha256Hex(await file.arrayBuffer()), "and of the bytes of the file chosen");
    assert.equal(shown.bytes, stored.length);
    scope.dispose();
  });

  it("every upload is a new object: the same file twice makes two paths, and neither overwrites the other", async () => {
    const { scope } = await open("A");
    const file = png(2);
    const one = await scope.upload(file);
    const two = await scope.upload(file);
    assert.ok(one.kind === "uploaded" && two.kind === "uploaded" && one.path !== two.path);
    assert.equal(objectsOf("A").filter((p) => [one.path, two.path].includes(p)).length, 2);
    scope.dispose();
  });

  it("reads the photo a draft names back with the owner's own download, and a reload finds the same bytes and fingerprint", async () => {
    const first = await open("A");
    const uploaded = await first.scope.upload(png(3));
    assert.equal(uploaded.kind, "uploaded");
    if (uploaded.kind !== "uploaded") return;
    const before = first.scope.snapshot().displays.get(uploaded.path)!;
    first.scope.dispose();
    const second = await open("A");
    second.scope.want(uploaded.path);
    await until(() => second.scope.snapshot().displays.has(uploaded.path));
    const again = second.scope.snapshot().displays.get(uploaded.path)!;
    assert.equal(again.sha256, before.sha256);
    assert.equal(again.dataUrl, before.dataUrl);
    second.scope.dispose();
  });

  it("refuses a file that is not JPEG, PNG or WebP, or is over 5 MB, in the athlete's words, and sends nothing", async () => {
    let sent = 0;
    const { scope } = await open("A", (f) => (async (input, init) => { sent += 1; return f(input, init); }) as typeof fetch);
    const gif = await scope.upload(new Blob([new Uint8Array(8)], { type: "image/gif" }));
    assert.deepEqual([gif.kind, gif.kind === "refused" && /JPG, PNG, or WebP/.test(gif.message)], ["refused", true]);
    const big = await scope.upload(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/png" }));
    assert.deepEqual([big.kind, big.kind === "refused" && /over 5MB/.test(big.message)], ["refused", true]);
    assert.equal(sent, 0, "nothing left the page");
    assert.equal(scope.snapshot().notice?.kind, "refused");
    scope.dispose();
  });

  it("an ineligible account is refused by the server's rule and says nothing was uploaded", async () => {
    const { scope } = await open("D");
    const result = await scope.upload(png(4));
    assert.equal(result.kind, "refused");
    assert.match(result.kind === "refused" ? result.message : "", /can’t add photos right now\. Nothing was uploaded/);
    assert.deepEqual(objectsOf("D"), []);
    scope.dispose();
  });

  it("a signed-out request is refused before it leaves, and says so", async () => {
    let sent = 0;
    const { scope, signOut } = await open("A", (f) => (async (input, init) => { sent += 1; return f(input, init); }) as typeof fetch);
    signOut();
    const result = await scope.upload(png(5));
    assert.equal(result.kind, "refused");
    assert.equal(sent, 0);
    scope.dispose();
  });

  it("an upload whose answer never arrives is NOT sent again, says it is unsure, and its path is cleaned up once the draft is saved", async () => {
    let posts = 0;
    let lose = true;
    const { scope } = await open("A", (f) => (async (input, init) => {
      if (init?.method === "POST") {
        posts += 1;
        const response = await f(input, init); // it reached the model
        if (lose) { lose = false; throw new TypeError("the answer was lost"); }
        return response;
      }
      return f(input, init);
    }) as typeof fetch);
    const result = await scope.upload(png(6));
    assert.equal(result.kind, "unknown");
    assert.equal(scope.snapshot().notice?.kind, "upload-unknown");
    assert.match(scope.snapshot().notice?.message ?? "", /Not sure the photo uploaded, so it wasn’t added and your draft is as it was/);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(posts, 1, "never repeated by itself");
    const strays = objectsOf("A");
    assert.ok(strays.length >= 1);
    // Not while the draft has unsaved changes; once it is confirmed saved, the stray copy is deleted.
    scope.settle({ current: null, saved: false });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(objectsOf("A"), strays, "nothing is deleted before the draft is confirmed saved");
    scope.settle({ current: null, saved: true });
    await until(() => objectsOf("A").length < strays.length);
    scope.dispose();
  });

  it("replace: the old photo is never deleted, before or after the new one is saved, so Undo and Redo always find both", async () => {
    let deletes = 0;
    const { scope } = await open("B", (f) => (async (input, init) => { if (init?.method === "DELETE") deletes += 1; return f(input, init); }) as typeof fetch);
    const one = await scope.upload(png(7));
    if (one.kind !== "uploaded") throw new Error("first upload");
    scope.settle({ current: one.path, saved: true });
    const two = await scope.upload(png(8));
    if (two.kind !== "uploaded") throw new Error("second upload");
    // Replaced and saved, undone and saved, redone and saved, then removed and saved: both files outlive every step.
    for (const current of [two.path, one.path, two.path, null]) {
      scope.settle({ current, saved: false });
      scope.settle({ current, saved: true });
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual([backend.objects.has(one.path), backend.objects.has(two.path)], [true, true], `with ${current ?? "no photo"} named`);
    }
    assert.equal(deletes, 0, "no deletion was even asked for");
    assert.equal(scope.snapshot().displays.has(one.path), true, "and the preview of a photo Undo can bring back is still here");
    // A late release (an old answer arriving after the page took the photo) does not make it a stray either.
    scope.release(one.path);
    scope.settle({ current: null, saved: true });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(deletes, 0);
    scope.dispose();
  });

  it("two tabs of one account: neither deletes a photo the other can still bring back", async () => {
    const here = await open("B");
    const there = await open("B");
    const one = await here.scope.upload(png(17));
    if (one.kind !== "uploaded") throw new Error("upload");
    here.scope.settle({ current: one.path, saved: true });
    // The other tab opens the same draft, replaces the photo and saves; then it removes that one too.
    there.scope.settle({ current: one.path, saved: true });
    const two = await there.scope.upload(png(18));
    if (two.kind !== "uploaded") throw new Error("upload");
    there.scope.settle({ current: two.path, saved: true });
    there.scope.settle({ current: null, saved: true });
    // This tab ends (closed, or signed out) and a new one opens: opening cleans nothing up.
    there.scope.dispose();
    const later = await open("B");
    later.scope.settle({ current: null, saved: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual([backend.objects.has(one.path), backend.objects.has(two.path)], [true, true]);
    later.scope.want(one.path);
    await until(() => later.scope.snapshot().displays.has(one.path));
    assert.equal(later.scope.snapshot().displays.has(one.path), true, "the photo this tab's Undo names still opens");
    here.scope.dispose();
    later.scope.dispose();
  });

  it("only an upload no draft ever named is cleaned up: not while it may still be chosen, and never before the draft is saved", async () => {
    const { scope } = await open("B");
    const up = await scope.upload(png(15));
    if (up.kind !== "uploaded") throw new Error("upload");
    // The draft has not been told about the photo yet (the Studio applies its edit just after the upload returns).
    scope.settle({ current: null, saved: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(backend.objects.has(up.path), true, "not deleted while it is about to be chosen");
    // The Studio declines it (the draft changed while it went up).
    scope.release(up.path);
    scope.settle({ current: null, saved: false });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(backend.objects.has(up.path), true, "not while the draft has unsaved changes");
    scope.settle({ current: null, saved: true });
    // The file goes before the answer that says so has arrived.
    await until(() => !backend.objects.has(up.path) && !scope.snapshot().displays.has(up.path));
    assert.equal(backend.objects.has(up.path), false);
    assert.equal(scope.snapshot().displays.has(up.path), false);
    scope.dispose();
  });

  it("a delete that fails is reported as left for cleanup, once, and is not tried again by itself", async () => {
    let deletes = 0;
    const { scope } = await open("B", (f) => (async (input, init) => {
      if (init?.method === "DELETE") { deletes += 1; return new Response("{}", { status: 500 }); }
      return f(input, init);
    }) as typeof fetch);
    const up = await scope.upload(png(11));
    if (up.kind !== "uploaded") throw new Error("upload");
    scope.release(up.path);
    scope.settle({ current: null, saved: true });
    await until(() => scope.snapshot().orphans.length === 1);
    assert.deepEqual(scope.snapshot().orphans, [up.path]);
    assert.equal(scope.snapshot().notice?.kind, "cleanup-failed");
    scope.settle({ current: null, saved: true });
    scope.settle({ current: null, saved: true });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(deletes, 1, "no automatic retry");
    assert.equal(backend.objects.has(up.path), true, "the file is still there to clean up");
    await fetch(`${backend.url}/storage/v1/object/athlete-media-drafts/${up.path}`, { method: "DELETE", headers: { authorization: `Bearer ${await tokenOf("B")}` } });
    scope.dispose();
  });

  it("a photo the draft names that is gone is said plainly and asked for once, not retried, and does not break anything", async () => {
    let reads = 0;
    const { scope } = await open("A", (f) => (async (input, init) => { if ((init?.method ?? "GET") === "GET") reads += 1; return f(input, init); }) as typeof fetch);
    const path = `${backend.identities.A.id}/hero/00000000-0000-4000-8000-000000000000.png`;
    scope.want(path);
    await until(() => scope.snapshot().notice?.kind === "preview-failed");
    assert.match(scope.snapshot().notice?.message ?? "", /isn’t there any more/);
    scope.want(path);
    scope.want(path);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(reads, 1, "asked for once");
    scope.dispose();
  });

  it("a path that is not this account's own is refused before anything is sent", async () => {
    let sent = 0;
    const { scope } = await open("A", (f) => (async (input, init) => { sent += 1; return f(input, init); }) as typeof fetch);
    scope.want(`${backend.identities.B.id}/hero/00000000-0000-4000-8000-000000000001.png`);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(sent, 0, "a download of another account's path never leaves");
    assert.equal(scope.snapshot().displays.size, 0);
    scope.dispose();
  });

  it("once the scope ends, answers still in flight change nothing and are reported as ignored", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { scope } = await open("A", (f) => (async (input, init) => {
      if (init?.method === "POST") await held;
      return f(input, init);
    }) as typeof fetch);
    const pending = scope.upload(png(12));
    await new Promise((r) => setTimeout(r, 20));
    scope.dispose();
    release();
    assert.deepEqual(await pending, { kind: "ignored" });
    assert.equal(scope.snapshot().displays.size, 0);
    assert.equal(scope.snapshot().notice, null);
    const after = await scope.upload(png(13));
    assert.deepEqual(after, { kind: "ignored" });
    // What it uploaded stays a stray object of A's; B's scope never sees or reports it.
    const b = await open("B");
    assert.equal(b.scope.snapshot().displays.size, 0);
    b.scope.dispose();
  });

  it("two scopes for two accounts never share a preview or a notice", async () => {
    const a = await open("A");
    const b = await open("B");
    const up = await a.scope.upload(png(14));
    if (up.kind !== "uploaded") throw new Error("upload");
    assert.equal(a.scope.snapshot().displays.size >= 1, true);
    assert.equal(b.scope.snapshot().displays.size, 0);
    assert.equal(b.scope.snapshot().notice, null);
    b.scope.want(up.path); // another account's path: refused locally, nothing shown
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(b.scope.snapshot().displays.has(up.path), false);
    a.scope.dispose();
    b.scope.dispose();
  });
});

export type { DraftPhotoScope };
