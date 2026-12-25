/**
 * What the publisher is told when it starts. It starts with nothing missing and nothing doubtful, or not at all.
 *
 * LOCAL ONLY, ON PURPOSE. The address of the platform must be this computer. Pointing it at a hosted project is a reviewed change of
 * this file, after the founders have approved the publisher's credential (gate H0-15) and its hosting. No setting turns that off.
 */

export type PublisherConfig = {
  /** Where Auth, the Data API and Storage answer. */
  apiUrl: string;
  /** The public key every request to them carries. Gives no rights by itself. */
  apiKey: string;
  /** The publisher's own secret. It is sent to `apiUrl` only (direct.mts) and never logged. */
  roleKey: string;
  port: number;
  /** Pages that may call this service from a browser. None by default. */
  allowedOrigins: readonly string[];
  /** "report" looks and deletes nothing. Deleting also needs the founders' setting in the database (db/m1/09). */
  cleanup: "report" | "delete";
};

const LOCAL = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{2,5})?$/;

/**
 * The only keys it takes: those the local platform makes for itself at every start, whole. Not a list of what looks hosted, which would
 * always miss a kind: a hosted project's key of any form, a JWT, an access token or a password does not look like this. The form proves
 * nothing about what a key may do. That is asked of the database (self-check.mts).
 */
const LOCAL_ROLE_KEY = /^local-lab-publisher-[0-9a-f]{64}$/;
const LOCAL_API_KEY = /^local-lab-publishable-[0-9a-f]{16}$/;

/** Node can be told to send every request through a proxy. direct.mts does not listen to that, and it is a mistake all the same. */
const PROXY_FLAG = /(^|[\s"'=])--use[-_]env[-_]proxy\b/;

export function readConfig(env: Record<string, string | undefined>, nodeFlags: readonly string[] = []): PublisherConfig {
  const switched = env.NODE_USE_ENV_PROXY?.trim();
  if ((switched && switched !== "0") || [env.NODE_OPTIONS ?? "", ...nodeFlags].some((text) => PROXY_FLAG.test(text))) {
    throw new Error("Node is set to use a proxy: a proxy would see the publisher's key");
  }
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const apiUrl = need("PUBLISHER_API_URL");
  if (!LOCAL.test(apiUrl)) throw new Error("PUBLISHER_API_URL must be http://127.0.0.1:<port>: this publisher runs against a local platform only");
  const [apiKey, roleKey] = [need("PUBLISHER_API_KEY"), need("PUBLISHER_ROLE_KEY")];
  // Said without the value: it may be a real secret that was put here by mistake.
  if (!LOCAL_ROLE_KEY.test(roleKey)) throw new Error("PUBLISHER_ROLE_KEY is not a local platform's publisher key: this publisher runs locally only");
  if (!LOCAL_API_KEY.test(apiKey)) throw new Error("PUBLISHER_API_KEY is not a local platform's public key: this publisher runs locally only");
  const port = Number(env.PUBLISHER_PORT ?? "0");
  if (!Number.isInteger(port) || port < 0 || port > 65535 || (port > 0 && port < 1024)) throw new Error("PUBLISHER_PORT must be 0 or from 1024 to 65535");
  const allowedOrigins = (env.PUBLISHER_ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (allowedOrigins.some((origin) => !ORIGIN.test(origin))) throw new Error("PUBLISHER_ALLOWED_ORIGINS must be exact origins, separated by commas");
  const cleanup = env.PUBLISHER_CLEANUP?.trim() || "report";
  if (cleanup !== "report" && cleanup !== "delete") throw new Error("PUBLISHER_CLEANUP must be report or delete");
  return { apiUrl, apiKey, roleKey, port, allowedOrigins, cleanup };
}
