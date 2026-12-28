/**
 * Paths and bytes of a cover photo. Every path is checked before it becomes part of an address, also those the database gave:
 * nothing is copied from or to a place that is not this athlete's own.
 */
import { createHash } from "node:crypto";

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

type Kind = "jpg" | "png" | "webp";
export const PHOTO_TYPES: Record<Kind, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FIRST_BYTES: Record<Kind, (b: Buffer) => boolean> = {
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) => b.subarray(0, 8).equals(PNG),
  webp: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

const PUBLISHED = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/hero\/[0-9a-f]{32}\.(jpg|png|webp)$/;
/** Exactly the names the database lets a draft carry (db/m1/03), so `my..photo.png` too. It cannot leave its folder: there is no other
 *  slash and nothing encoded, and a name that ends in .jpg, .png or .webp is never `.` or `..`. */
const DRAFT = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/hero\/[A-Za-z0-9._-]*\.(jpg|png|webp)$/;

/** The kind of a published copy of this account, or null when the path is not one. */
export function publishedKind(path: unknown, owner: string): Kind | null {
  const match = typeof path === "string" ? PUBLISHED.exec(path) : null;
  return match && match[1] === owner ? (match[2] as Kind) : null;
}

export function draftKind(path: unknown, owner: string): Kind | null {
  const match = typeof path === "string" ? DRAFT.exec(path) : null;
  return match && match[1] === owner ? (match[2] as Kind) : null;
}

/** What is wrong with these bytes, or null when they are the picture the athlete saw. */
export function photoProblem(bytes: Buffer, kind: Kind, sha256: string): "photo-unreadable" | "photo-changed" | null {
  if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES || !FIRST_BYTES[kind](bytes)) return "photo-unreadable";
  return createHash("sha256").update(bytes).digest("hex") === sha256 ? null : "photo-changed";
}
