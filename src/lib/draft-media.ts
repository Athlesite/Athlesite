/**
 * Draft photos: the requests, and nothing else. Used by the Studio (in the app and in the lab), each with its own transport.
 *
 * What an athlete's own draft photo may do, as the approved M1 specification (section 2, "Draft Storage") intends it:
 *   - upload to a NEW random path `{uid}/{hero|profile}/{uuid}.{ext}`; never over an existing object;
 *   - read by the owner's own authenticated download, and by nothing else: no listing, no signed download, no signed upload,
 *     no public address, no file details;
 *   - delete by the owner.
 * Every request carries the athlete's own access token. There is no publisher here, no published bucket and no way to make a
 * link to a draft photo: this module has no function that could.
 *
 * Each function answers with a small, closed set of outcomes and never throws. An upload whose answer never arrives is
 * `unknown`: it is NEVER sent again by this module (the object may exist; saying so, and cleaning it up, is the caller's job).
 */

import { MAX_IMAGE_BYTES, buildMediaPath, isMediaPathForOwnerSlot, validatePhoto, type MediaSlot } from "@/lib/media-paths";

export const DRAFT_PHOTO_BUCKET = "athlete-media-drafts";

/** How requests reach the draft bucket. The lab gives its own, which only ever reaches the lab's loopback address. */
export type MediaTransport = {
  /** The address of the storage service, with no path. */
  origin: string;
  /** The project's public (anon) key, as every client request carries it. */
  key: string;
  fetch: typeof fetch;
  /** The signed-in athlete's access token now, or null when nobody is signed in. Asked for on every request. */
  token(): Promise<string | null>;
};

export type UploadRefusal = "type" | "size" | "not-signed-in" | "not-allowed" | "rejected";

export type UploadResult =
  | { kind: "uploaded"; path: string }
  | { kind: "refused"; reason: UploadRefusal; message: string }
  /** It was sent and no answer came. The object may or may not be there; the path is returned so it can be cleaned up. */
  | { kind: "unknown"; path: string };

export type DownloadResult =
  | { kind: "ok"; bytes: ArrayBuffer; type: string }
  | { kind: "missing" }
  | { kind: "refused" }
  | { kind: "unavailable" };

export type DeleteResult = "deleted" | "missing" | "refused" | "failed";

const url = (t: MediaTransport, route: string, path: string) =>
  `${t.origin}/storage/v1/object/${route}${DRAFT_PHOTO_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;

async function headers(t: MediaTransport, extra: Record<string, string> = {}): Promise<Record<string, string> | null> {
  const token = await t.token().catch(() => null);
  return token ? { authorization: `Bearer ${token}`, apikey: t.key, ...extra } : null;
}

/**
 * Uploads one photo to a new random path in the athlete's own folder for that slot (the cover photo's unless said otherwise). The type and size are checked first, in the
 * athlete's words, as the bucket itself would refuse them. `upsert` is off: a path that exists is a refusal, never a replacement.
 */
export async function uploadDraftPhoto(t: MediaTransport, ownerId: string, file: Blob, slot: MediaSlot = "hero"): Promise<UploadResult> {
  const checked = validatePhoto(file as File);
  if (!checked.ok) return { kind: "refused", reason: file.size > MAX_IMAGE_BYTES ? "size" : "type", message: checked.message };
  const path = buildMediaPath(ownerId, slot, file.type);
  if (!isMediaPathForOwnerSlot(path, ownerId, slot)) return { kind: "refused", reason: "rejected", message: "That photo couldn’t be named safely. Nothing was uploaded." };
  const head = await headers(t, { "content-type": file.type, "x-upsert": "false", "cache-control": "no-store" });
  if (!head) return { kind: "refused", reason: "not-signed-in", message: "You’re signed out. Nothing was uploaded." };
  let response: Response;
  try {
    response = await t.fetch(url(t, "", path), { method: "POST", headers: head, body: file, credentials: "omit", cache: "no-store" });
  } catch {
    return { kind: "unknown", path };
  }
  if (response.ok) return { kind: "uploaded", path };
  if (response.status === 401) return { kind: "refused", reason: "not-signed-in", message: "You’re signed out. Nothing was uploaded." };
  if (response.status === 403) return { kind: "refused", reason: "not-allowed", message: "This account can’t add photos right now. Nothing was uploaded." };
  if (response.status >= 500) return { kind: "unknown", path };
  return { kind: "refused", reason: "rejected", message: "The photo wasn’t accepted. Nothing was uploaded." };
}

/** The owner's own authenticated download of one draft photo, as bytes. Never a link, never a signed address. */
export async function downloadDraftPhoto(t: MediaTransport, ownerId: string, path: string, signal?: AbortSignal, slot: MediaSlot = "hero"): Promise<DownloadResult> {
  if (!isMediaPathForOwnerSlot(path, ownerId, slot)) return { kind: "refused" };
  const head = await headers(t);
  if (!head) return { kind: "refused" };
  try {
    const response = await t.fetch(url(t, "authenticated/", path), { method: "GET", headers: head, credentials: "omit", cache: "no-store", signal });
    if (response.ok) return { kind: "ok", bytes: await response.arrayBuffer(), type: (response.headers.get("content-type") ?? "").split(";")[0].trim() };
    if (response.status === 404) return { kind: "missing" };
    if (response.status === 401 || response.status === 403) return { kind: "refused" };
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Deletes one object in the athlete's own folder for that slot. A failure is reported, never retried here. */
export async function deleteDraftPhoto(t: MediaTransport, ownerId: string, path: string, slot: MediaSlot = "hero"): Promise<DeleteResult> {
  if (!isMediaPathForOwnerSlot(path, ownerId, slot)) return "refused";
  const head = await headers(t);
  if (!head) return "refused";
  try {
    const response = await t.fetch(url(t, "", path), { method: "DELETE", headers: head, credentials: "omit", cache: "no-store" });
    if (response.ok) return "deleted";
    if (response.status === 404) return "missing";
    if (response.status === 401 || response.status === 403) return "refused";
    return "failed";
  } catch {
    return "failed";
  }
}

/** The SHA-256 of exactly these bytes, as 64 lower-case hex digits. Calculated only; nothing here sends it anywhere. */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * What the Studio shows of a photo: a small copy as a `data:` address, because the preview frame is sandboxed with an opaque
 * origin and cannot load a `blob:` address made by the page (tested in a real browser), and the frame's own policy allows
 * `data:` images and nothing else. It is a bounded copy for looking at, never the stored bytes.
 */
export const PREVIEW_MAX_CHARS = 350_000;
export type PreviewMaker = (bytes: ArrayBuffer, type: string) => Promise<string | null>;

/** The browser's way of making that small copy: scaled to at most 1024 px on its longest side, as JPEG, lowered in quality until it fits. */
export const browserPreview: PreviewMaker = async (bytes, type) => {
  try {
    const bitmap = await createImageBitmap(new Blob([bytes], { type }));
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    for (const quality of [0.85, 0.7, 0.55, 0.4]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= PREVIEW_MAX_CHARS) return url;
    }
    return null;
  } catch {
    return null;
  }
};
