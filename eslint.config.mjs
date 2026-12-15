import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Willy's approved look styles and script, copied unchanged and hash-checked
    // (scripts/studio-lab/static-manifest.mjs). They are not edited to satisfy a linter.
    "src/dev/studio-lab/static/**",
  ]),
]);

export default eslintConfig;
