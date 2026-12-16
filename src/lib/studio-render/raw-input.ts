/**
 * Raw profile input: bounded and checked BEFORE it is parsed, then constrained.
 * LOCAL DEVELOPMENT ONLY, NOT SECURITY-APPROVED.
 *
 * U1's review left one prerequisite open: `constrain.ts` limits what is already in memory, but
 * nothing limited how much text was read or parsed in the first place. Anything that takes a
 * profile from outside the page (the Studio shell's render request, a file the athlete opens
 * later) goes through here:
 *
 *   1. the text must be a string no longer than `RAW_LIMITS.chars` (and a request body is read
 *      with a byte limit that does not trust its own Content-Length, see `readBoundedText`);
 *   2. a quick scan, aware of strings, refuses deep nesting before `JSON.parse` sees it;
 *   3. it parses, must be an object with an object `data` and an object `design`;
 *   4. `constrainProfile` cleans it. A profile that spends the constraint's budget is refused.
 *
 * A refusal is one of a few fixed reasons, never an echo of the input.
 */

import { constrainProfile, type ConstrainChange } from "@/lib/studio-render/constrain";

export const RAW_LIMITS = {
  /** UTF-16 units of text. The approved examples are under 12,000. */
  chars: 200_000,
  /** Bytes of a request body: every unit can take up to 3 bytes in UTF-8. */
  bytes: 600_000,
  /** Nesting of `{` and `[`. A profile is 5 deep at most (data.stats[0].label). */
  depth: 24,
} as const;

export type RawRefusal = "not-text" | "too-large" | "too-deep" | "not-json" | "wrong-shape" | "too-complex";

export type RawResult =
  | { ok: true; profile: { data: Record<string, unknown>; design: Record<string, unknown> }; changes: ConstrainChange[] }
  | { ok: false; reason: RawRefusal };

/** The deepest nesting of brackets outside strings, stopping once it passes `limit`. */
export function nestingOf(text: string, limit: number): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i += 1; // a backslash: skip the escaped character
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x7b || c === 0x5b) {
      depth += 1;
      if (depth > deepest) deepest = depth;
      if (deepest > limit) return deepest;
    } else if (c === 0x7d || c === 0x5d) depth -= 1;
  }
  return deepest;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseStudioProfileText(text: unknown): RawResult {
  if (typeof text !== "string") return { ok: false, reason: "not-text" };
  if (text.length > RAW_LIMITS.chars) return { ok: false, reason: "too-large" };
  if (nestingOf(text, RAW_LIMITS.depth) > RAW_LIMITS.depth) return { ok: false, reason: "too-deep" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-json" };
  }
  if (!isObject(parsed) || !isObject(parsed.data) || !isObject(parsed.design)) return { ok: false, reason: "wrong-shape" };
  const { value, changes, rejected } = constrainProfile({ data: parsed.data, design: parsed.design });
  if (rejected) return { ok: false, reason: "too-complex" };
  return { ok: true, profile: value as { data: Record<string, unknown>; design: Record<string, unknown> }, changes };
}

export type BoundedText = { ok: true; text: string } | { ok: false; reason: "too-large" | "unreadable" };

/**
 * A request body as text, never reading more than `maxBytes`. A Content-Length that is too big is
 * refused before anything is read; one that is missing or false changes nothing, because the bytes
 * are counted as they arrive and reading stops at the limit.
 */
export async function readBoundedText(request: Request, maxBytes: number = RAW_LIMITS.bytes): Promise<BoundedText> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too-large" };
  const body = request.body;
  if (!body) return { ok: true, text: "" };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const joined = new Uint8Array(received);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8", { fatal: false }).decode(joined) };
}
