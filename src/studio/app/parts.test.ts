import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { downloadDraftPhoto, uploadDraftPhoto, deleteDraftPhoto, type MediaTransport } from "@/lib/draft-media";
import { studioToDraft, type StudioProfile } from "@/lib/studio-draft-mapping";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { cannotOpen, notAPhoto, photoPreparer } from "@/studio/app/photo";
import { PUBLISHING_CLOSED, closedPublishPort } from "@/studio/app/publish-port";
import { editorIn } from "@/studio/shell/editors";
import { fieldRows, sectionStatus } from "@/studio/shell/panel";

const OWNER = "11111111-1111-4111-8111-111111111111";
const transport = (answers: (url: string, init?: RequestInit) => Response = () => new Response("{}")) => {
  const asked: string[] = [];
  const media: MediaTransport = { origin: "http://127.0.0.1:9", key: "k", token: async () => "t", fetch: (async (input: RequestInfo | URL, init?: RequestInit) => { asked.push(`${init?.method ?? "GET"} ${String(input)}`); return answers(String(input), init); }) as typeof fetch };
  return { media, asked };
};

describe("publishing in the app", () => {
  it("is closed by construction: nothing is asked of anyone, whatever is passed", async () => {
    const { media, asked } = transport();
    const port = closedPublishPort(media, async () => OWNER);
    assert.equal(port.closed, PUBLISHING_CLOSED);
    assert.deepEqual(await (port.publish as (...a: unknown[]) => Promise<unknown>)({}), { kind: "refused", why: "off" });
    assert.deepEqual(await (port.check as (...a: unknown[]) => Promise<unknown>)({}), { kind: "refused", why: "off" });
    assert.deepEqual(asked, []);
    assert.equal(port.address("jordan-bell"), "/jordan-bell");
  });
  it("a page that is up can still be taken down", async () => {
    const { media, asked } = transport();
    assert.equal(await closedPublishPort(media, async () => OWNER).unpublish(), "done");
    assert.deepEqual(asked, ["POST http://127.0.0.1:9/rest/v1/rpc/unpublish_own_profile"]);
  });
});

describe("getting a photo ready", () => {
  const file = (type: string) => new File(["x"], "me.jpg", { type });
  it("sends on only the copy without the camera's details", async () => {
    const clean = new File(["clean"], "photo.jpg", { type: "image/jpeg" });
    assert.deepEqual(await photoPreparer((async () => ({ ok: true, file: clean })) as never)(file("image/jpeg")), { ok: true, file: clean });
  });
  it("refuses what is no photo without opening it, and says what to do about one it cannot open", async () => {
    let opened = 0;
    const prepare = photoPreparer((async () => { opened += 1; return { ok: false }; }) as never);
    assert.deepEqual(await prepare(file("text/plain")), { ok: false, message: notAPhoto("me.jpg") });
    assert.equal(opened, 0);
    assert.deepEqual(await prepare(file("image/heic")), { ok: false, message: cannotOpen("me.jpg") });
  });
});

describe("draft photo folders", () => {
  const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "a.png", { type: "image/png" });
  it("cover and profile photos go to their own folder of the athlete's own, in the private draft bucket", async () => {
    for (const slot of ["hero", "profile"] as const) {
      const { media, asked } = transport();
      const made = await uploadDraftPhoto(media, OWNER, png, slot);
      assert.ok(made.kind === "uploaded" && made.path.startsWith(`${OWNER}/${slot}/`), JSON.stringify(made));
      assert.ok(asked.every((a) => a.startsWith(`POST http://127.0.0.1:9/storage/v1/object/athlete-media-drafts/${OWNER}/${slot}/`)));
    }
  });
  it("a path of another athlete, or of the other folder, is never asked for", async () => {
    const { media, asked } = transport();
    const id = "22222222-2222-4222-8222-222222222222";
    for (const [path, slot] of [[`${id}/hero/${id}.png`, "hero"], [`${OWNER}/hero/${id}.png`, "profile"], [`${OWNER}/profile/${id}.png`, "hero"], [`${OWNER}/hero/../profile/${id}.png`, "hero"]] as const) {
      assert.equal((await downloadDraftPhoto(media, OWNER, path, undefined, slot)).kind, "refused", path);
      assert.equal(await deleteDraftPhoto(media, OWNER, path, slot), "refused", path);
    }
    assert.deepEqual(asked, []);
  });
});

describe("the editor in the app", () => {
  const keys = (section: string, place: "app" | "lab" = "app") => editorIn(place, section, "basketball")?.items.map((i) => i.path.join(".")) ?? null;
  it("asks only for what a draft keeps", () => {
    const cover = keys("cover")!;
    assert.ok(["data.firstName", "data.lastName", "data.sport", "data.position"].every((k) => cover.includes(k)));
    assert.ok(["data.jerseyNumber", "data.level", "data.tagline"].every((k) => !cover.includes(k) && keys("cover", "lab")!.includes(k)));
    for (const section of ["stats", "custom", "milestones", "gallery"]) assert.equal(keys(section), null, section);
    for (const section of ["film", "story", "details"]) assert.ok(keys(section), section);
  });
  it("says that a phone number will not show, and nothing about an address or a link", () => {
    const contact = editorIn("app", "details", "basketball")!.items.find((i) => i.path.at(-1) === "recruitingContact") as { note: (v: string) => string };
    for (const value of ["555 123 4567", "+1 (555) 123-4567"]) assert.match(contact.note(value), /phone number won’t show/);
    for (const value of ["", "me@example.test", "https://example.test/12345678", "2027"]) assert.equal(contact.note(value), "", value);
  });
  it("pairs neighbouring short fields, and leaves the rest a row each", () => {
    const [a, b, c, d, e] = [{ short: true }, { short: true }, { short: true }, { short: false }, { short: true }];
    assert.deepEqual(fieldRows([a, b, c, d, e]), [[a, b], [c], [d], [e]]);
  });
  it("knows the private photo a draft names is a cover photo", () => {
    const profile = normalizeForEditing({ data: { firstName: "Avery" } });
    assert.match(sectionStatus("cover", profile), /No photo/);
    assert.match(sectionStatus("cover", { ...profile, data: { ...profile.data, heroPhotoPath: `${OWNER}/hero/x.png` } } as typeof profile), /^Public photo/);
  });
});

describe("text on its way to the draft", () => {
  it("loses half an emoji and a null character, which the database would refuse, and keeps every whole one", () => {
    const profile = normalizeForEditing({ data: { bio: "a\ud83db \u{1F3C0} \u{1F468}\u200d\u{1F469}\u200d\u{1F467} e\u0301 שלום\u0000 c\udfc0" } }) as unknown as StudioProfile;
    profile.data.bio = "a\ud83db \u{1F3C0} \u{1F468}\u200d\u{1F469}\u200d\u{1F467} e\u0301 שלום\u0000 c\udfc0";
    assert.ok(JSON.stringify(studioToDraft(profile)).includes("ab \u{1F3C0} \u{1F468}\u200d\u{1F469}\u200d\u{1F467} e\u0301 שלום c"));
  });
});
