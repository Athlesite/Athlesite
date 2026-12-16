import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

const ts = createRequire(join(import.meta.dirname, "..", "..", "package.json"))("typescript");

/** The source must be, as JavaScript, exactly one statement: `(function () { ... })();`. Comments are not statements. */
function assertSingleWrapper(source, text) {
  const file = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  if (file.parseDiagnostics?.length) throw new Error(`${source}: does not parse`);
  const [only, ...rest] = file.statements;
  const call = only && ts.isExpressionStatement(only) ? only.expression : null;
  const fn = call && ts.isCallExpression(call) ? (ts.isParenthesizedExpression(call.expression) ? call.expression.expression : null) : null;
  if (rest.length > 0 || !fn || !ts.isFunctionExpression(fn) || fn.parameters.length > 0 || call.arguments.length > 0) {
    throw new Error(`${source}: more than one wrapper, or code outside the one wrapper`);
  }
}

export const sha = (text) => createHash("sha256").update(text).digest("hex");

export function header(source, text, kind) {
  return `/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/${source}  (design-v1.3, commit 7408451)
 *   sha256 : ${sha(text)}
 *   how    : scripts/studio-lab/port-from-snapshot.mjs (${kind})
 *
 * The body is the approved code, unchanged: only the wrapper and the references to \`window\` differ,
 * so that importing this module does nothing and the code can run on the server. It is not typed
 * inside on purpose (a faithful port first; typing is later work). The typed entry point is
 * ../index.ts. If the snapshot changes, run the script again; the golden tests say whether the
 * output still matches.
 */
type Dict = Record<string, any>;
`;
}

export function convert(source, text) {
  assertSingleWrapper(source, text);
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const first = lines.findIndex((l) => /^\(function \(\) \{\s*$/.test(l));
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/^\}\)\(\);\s*$/.test(lines[i])) { last = i; break; }
  }
  if (first < 0 || last < first) throw new Error(`${source}: wrapper not found`);
  // Before the wrapper only blank lines and comments may stand (the header comment is kept; anything else would run at module level).
  if (lines.slice(0, first).some((l) => l.trim() !== "" && !/^\s*(\/\/|\/\*|\*)/.test(l))) throw new Error(`${source}: code before the wrapper`);
  // Exactly one wrapper: a second one (or any extra code at the left margin) would be mangled or dropped.
  if (lines.filter((l) => /^\(function \(\) \{\s*$/.test(l)).length !== 1 || lines.filter((l) => /^\}\)\(\);\s*$/.test(l)).length !== 1) {
    throw new Error(`${source}: more than one wrapper`);
  }
  // Nothing may follow the closing wrapper: it would be dropped from the port without a word.
  if (lines.slice(last + 1).some((l) => l.trim() !== "" && !/^\s*\/\//.test(l))) throw new Error(`${source}: content after the closing wrapper`);
  const body = lines.slice(first + 1, last).filter((l) => !/^\s*const A = (\(window\.Athlesite = window\.Athlesite \|\| \{\}\)|window\.Athlesite);\s*$/.test(l));
  let code = body.join("\n")
    .replaceAll("window.Athlesite.SPORT_CATALOG", "A.SPORT_CATALOG")
    .replace("window.Athlesite = Object.assign(window.Athlesite || {}, {", "Object.assign(A, {");
  if (/window\.Athlesite/.test(code)) throw new Error(`${source}: a reference to window.Athlesite is left`);
  const comment = lines.slice(0, first).join("\n").trim();
  return `${header(source, text, "wrapper and window references only")}${comment ? comment + "\n" : ""}export function install(A: Dict): void {\n${code}\n}\n`;
}
