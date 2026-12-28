/**
 * Which backend the Studio lab may talk to, decided from ONE place and failing closed. LOCAL DEVELOPMENT ONLY. Pure.
 *
 * The lab never reads `NEXT_PUBLIC_SUPABASE_*`. Its address and key come from `.studio-lab-local/settings.json`, written
 * by the local backend (scripts/studio-lab/local-backend.mjs), and are accepted only when ALL of this holds:
 *   - the mode is "local". A "hosted" mode exists as a word so it can be refused by name: it is not built, and no
 *     configuration can switch it on;
 *   - the address is `http://127.0.0.1:<port>` or `http://localhost:<port>`: this machine, a port, nothing else (no
 *     credentials, path, query or fragment) and never a Supabase host;
 *   - the key is a plain token that is not a secret or service key and not a signed token;
 *   - the file holds exactly those three entries (anything more is another environment's setting leaking in);
 *   - no `STUDIO_LAB_*` variable is set (a second source of configuration is ambiguity, and ambiguity is refused);
 *   - the address is not the app's own configured project, so the lab can never be pointed at it by mixing environments.
 *
 * A refusal is a short fixed sentence. It never repeats a value it was given.
 */

export type LabConfig = { ok: true; mode: "local"; url: string; key: string } | { ok: false; reason: string };

/**
 * `STUDIO_LAB_*` variables that do not choose a backend. `STUDIO_LAB_ASSET_ROOT` names the folder the lab serves the design's
 * example images from (handlers.ts): a place on this disk, never an address, so it cannot widen where the lab connects.
 * Any other `STUDIO_LAB_*` name is still a second source of configuration and is refused.
 */
const NOT_A_BACKEND_SETTING: ReadonlySet<string> = new Set(["STUDIO_LAB_ASSET_ROOT"]);

const refuse = (reason: string): LabConfig => ({ ok: false, reason });
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

/** The same address in one spelling, or null when it is not a well-formed local address. */
export function localOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 100) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const port = Number(url.port);
  if (url.protocol !== "http:" || !LOCAL_HOSTS.has(url.hostname) || !Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  return `http://${url.hostname}:${port}`;
}

export function resolveLabConfig(input: { settings: unknown; env: Record<string, string | undefined> }): LabConfig {
  const { settings, env } = input;
  if (Object.keys(env).some((name) => name.startsWith("STUDIO_LAB_") && !NOT_A_BACKEND_SETTING.has(name) && env[name] !== undefined && env[name] !== "")) {
    return refuse("A second source of lab configuration is set. The lab reads one file and nothing else.");
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    return refuse("The local lab is not set up: start the local backend first.");
  }
  const found = settings as Record<string, unknown>;
  if (Object.keys(found).sort().join() !== "mode,publishableKey,url") {
    return refuse("The lab settings are not exactly a mode, an address and a key.");
  }
  if (found.mode === "hosted") return refuse("Hosted mode is not available in this build.");
  if (found.mode !== "local") return refuse("The lab mode is not one this build knows.");
  const origin = localOrigin(found.url);
  if (origin === null) return refuse("The lab address must be this machine (127.0.0.1 or localhost) with a port.");
  const key = found.publishableKey;
  if (typeof key !== "string" || key.length < 8 || key.length > 200 || /\s/.test(key)) return refuse("The lab key is not a plain token.");
  if (/^sb_secret_/i.test(key) || key.split(".").length === 3) return refuse("The lab key must not be a secret or a signed token.");
  const app = env.NEXT_PUBLIC_SUPABASE_URL;
  if (typeof app === "string" && app !== "") {
    let appOrigin: string | null = null;
    try {
      appOrigin = new URL(app).origin;
    } catch {
      appOrigin = null;
    }
    // Never connect to the project the app itself is configured for, in any mixing of environments.
    if (appOrigin !== null && appOrigin === origin) return refuse("The lab address is the app's own project. The two must stay apart.");
  }
  return { ok: true, mode: "local", url: origin, key };
}
