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
  region: "",
  databaseUrl: "",
  databaseCaFile: "ca.crt",
  publishableKey: "",
  signingKeyFile: "signing-key.json",
  signingKeyId: "",
  featuresOff: ["transform", "s3"],
};

const REF = /^[a-z]{20}$/;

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
  need(/^[a-z]+-[a-z]+-\d$/.test(config.region), "region is missing");

  let url;
  try {
    url = new URL(config.databaseUrl);
  } catch {
    problems.push("databaseUrl is not a URL");
  }
  if (url) {
    const direct = url.hostname === `db.${ref}.supabase.co` && url.username === "postgres";
    const pooled =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.username === `postgres.${ref}`;
    need(/^postgres(ql)?:$/.test(url.protocol) && (direct || pooled), "databaseUrl is not this project's");
    need(url.port === "" || url.port === "5432", "databaseUrl must use the session port, 5432");
    need(url.password !== "", "databaseUrl has no password");
    need(url.search === "", "databaseUrl must have no options, which could turn off TLS checks");
  }

  // A secret key here would defeat the tests as well as being dangerous.
  need(/^sb_publishable_/.test(config.publishableKey), "publishableKey is not a publishable key");
  need(Boolean(config.signingKeyId), "signingKeyId is missing");
  need(
    Array.isArray(config.featuresOff)
      && config.featuresOff.every((name) => ["transform", "s3"].includes(name)),
    "featuresOff may list only transform and s3"
  );
  return problems;
}

export function loadConfig(folder, confirmedRef) {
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
  const problems = configProblems(config, confirmedRef);
  if (problems.length > 0) throw new Error(`refusing to run:\n- ${problems.join("\n- ")}`);
  return {
    ...config,
    baseUrl: `https://${config.projectRef}.supabase.co`,
    databaseCa: read(config.databaseCaFile),
    signingKey: parse(config.signingKeyFile),
  };
}
