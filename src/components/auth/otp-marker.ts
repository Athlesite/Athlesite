/**
 * "A code was sent from this tab a moment ago", so a reload (a phone that dropped the tab while the athlete read the email) comes
 * back to the code box and not to the start (design-v1.13). Kept in this tab only (`sessionStorage`), for half an hour.
 *
 * It holds a time and which way in it was, and NOTHING about who: not the address, not the code, no token. The athlete types the
 * address again. Whether the address may be remembered is the founders' decision.
 */

export type OtpMarker = { at: number; newAccount: boolean };

export const MARKER_LIFE_MS = 30 * 60 * 1000;

const store = (): Storage | null => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null; // storage switched off: the code step is simply not restored
  }
};

export function readOtpMarker(key: string, now: number = Date.now()): OtpMarker | null {
  try {
    const value: unknown = JSON.parse(store()?.getItem(key) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { at, newAccount } = value as Record<string, unknown>;
    if (typeof at !== "number" || typeof newAccount !== "boolean" || at > now || now - at > MARKER_LIFE_MS) return null;
    return { at, newAccount };
  } catch {
    return null;
  }
}

export function writeOtpMarker(key: string, marker: OtpMarker): void {
  try {
    store()?.setItem(key, JSON.stringify({ at: marker.at, newAccount: marker.newAccount }));
  } catch {
    // Nothing is lost but the restoring.
  }
}

export function clearOtpMarker(key: string): void {
  try {
    store()?.removeItem(key);
  } catch {
    // Its own time limit ends it.
  }
}
