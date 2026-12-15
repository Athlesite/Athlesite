/**
 * The Studio preview exists only while the app runs in development.
 *
 * Every entry point (the page and both file routes) calls `assertDevelopment()` first. In a
 * production build `process.env.NODE_ENV` is the constant "production", so the page answers 404
 * and the file routes answer 404 whatever is asked of them. Nothing is gated by a flag an
 * outside caller could set. `docs/proposals/studio-u1-looks.md` records how this was checked
 * against a real production build.
 */

import { notFound } from "next/navigation";

export function isDevelopment(): boolean {
  return process.env.NODE_ENV === "development";
}

/** Throws Next's 404 unless running in development. */
export function assertDevelopment(): void {
  if (!isDevelopment()) notFound();
}
