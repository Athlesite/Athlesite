/**
 * The settings of one test run, and every reason to refuse it before the first
 * connection. They live in .env.h0h1/, which git ignores.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const FOLDER = ".env.h0h1";

export const TEMPLATE = {
  projectRef: "",
  protectedProjectRefs: ["production", "ops", "runtime acceptance"],
  databaseUrl: "",
  databaseCaFile: "ca.crt",
  publishableKey: "",
  legacyAnonKey: "",
  imageResizing: false,
  signingKeyFile: "signing-key.json",
  signingKeyId: "",
};

const REF = /^[a-z]{20}$/;
const POOLER = /^aws-\d+-([a-z]+-[a-z]+-\d)\.pooler\.supabase\.com$/;

/** Surroundings that could weaken TLS or send a connection somewhere else. */
export function environmentProblems(env) {
  const problems = [];
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") problems.push("NODE_TLS_REJECT_UNAUTHORIZED turns off TLS checks");
  if (env.NODE_USE_ENV_PROXY) problems.push("NODE_USE_ENV_PROXY sends requests through a proxy");
  // Windows reads these names in any case.
  if (Object.keys(env).some((name) => /^PG[A-Z]+$/i.test(name) && !/^PGLITE/i.test(name))) problems.push("a PG* variable is set");
  return problems;
}

/** Every problem, as text that never contains a value from the file. */
export function configProblems(config, confirmedRef) {
  const problems = [];
  const need = (ok, text) => ok || problems.push(text);
  const { projectRef: ref, protectedProjectRefs: others } = config;

  need(REF.test(ref), "projectRef is not a project reference");
  need(ref === confirmedRef, "the project named on the command line is not the configured one");
  need(
    Array.isArray(others) && others.length >= 3 && others.every((r) => REF.test(r))
      && new Set(others).size === others.length,
    "protectedProjectRefs must list the references of all three existing projects"
  );
  need(!(Array.isArray(others) && others.includes(ref)), "projectRef is one of the protected projects");

  let url;
  try {
    url = new URL(config.databaseUrl);
  } catch {
    problems.push("databaseUrl is not a URL");
  }
  if (url) {
    need(!/\s/.test(config.databaseUrl), "databaseUrl contains a space");
    need(
      /^postgres(ql)?:$/.test(url.protocol) && POOLER.test(url.hostname) && url.username === `postgres.${ref}`,
      "databaseUrl is not this project's session pooler address"
    );
    need(url.port === "5432" && url.pathname === "/postgres", "databaseUrl must end in :5432/postgres");
    need(url.password !== "", "databaseUrl has no password");
    need(url.search === "" && url.hash === "", "databaseUrl must have no options, which could turn off TLS checks");
  }

  // A secret key here would defeat the tests as well as being dangerous.
  need(/^sb_publishable_/.test(config.publishableKey), "publishableKey is not a publishable key");
  if (config.legacyAnonKey) {
    let claims = {};
    try {
      claims = JSON.parse(Buffer.from(config.legacyAnonKey.split(".")[1], "base64url").toString("utf8"));
    } catch {
      // Reported below.
    }
    need(claims.role === "anon" && claims.ref === ref, "legacyAnonKey is not this project's anon key");
  }
  need(typeof config.imageResizing === "boolean", "imageResizing must be true or false");
  need(Boolean(config.signingKeyId), "signingKeyId is missing");
  return problems;
}

/** Kinds of request this project cannot answer. They are reported as untested. */
export const untestedKinds = ({ imageResizing, legacyAnonKey }) => [
  ...(imageResizing ? [] : ["transform", "publicTransform"]),
  // Storage's S3 endpoint accepts a user's token only together with the legacy key.
  ...(legacyAnonKey ? [] : ["s3"]),
];

/** How the database is reached: TLS, checked against the project's own certificate. */
export const databaseOptions = (config) => ({
  connectionString: config.databaseUrl,
  ssl: { ca: config.databaseCa, rejectUnauthorized: true },
  connectionTimeoutMillis: 15_000,
  statement_timeout: 30_000,
  // Also ends a wait on a connection that died without saying so.
  query_timeout: 45_000,
});

export function loadConfig(folder, confirmedRef, env = process.env) {
  const read = (name) => readFileSync(join(folder, name), "utf8");
  const parse = (name) => {
    const text = read(name);
    try {
      return JSON.parse(text);
    } catch {
      // The parser's own message quotes the file.
      throw new Error(`refusing to run:\n- ${name} is not valid JSON`);
    }
  };
  const config = parse("config.json");
  const problems = [...environmentProblems(env), ...configProblems(config, confirmedRef)];
  if (problems.length > 0) throw new Error(`refusing to run:\n- ${problems.join("\n- ")}`);
  return {
    ...config,
    baseUrl: `https://${config.projectRef}.supabase.co`,
    region: POOLER.exec(new URL(config.databaseUrl).hostname)[1],
    databaseCa: read(config.databaseCaFile),
    signingKey: parse(config.signingKeyFile),
  };
}
