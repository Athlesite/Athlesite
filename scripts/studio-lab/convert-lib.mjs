import { createHash } from "node:crypto";
import { pinnedVersion } from "./snapshot-pin.mjs";
const V = pinnedVersion();
import { createRequire } from "node:module";
import { join } from "node:path";

const ts = createRequire(join(import.meta.dirname, "..", "..", "package.json"))("typescript");

/** The source must be, as JavaScript, exactly one statement: `(function () { ... })();`. Comments are not statements. */
function assertSingleWrapper(source, text) {
  const file = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (file.parseDiagnostics?.length) throw new Error(`${source}: does not parse`);
  const [only, ...rest] = file.statements;
  const call = only && ts.isExpressionStatement(only) ? only.expression : null;
  const fn = call && ts.isCallExpression(call) ? (ts.isParenthesizedExpression(call.expression) ? call.expression.expression : null) : null;
  if (rest.length > 0 || !fn || !ts.isFunctionExpression(fn) || fn.parameters.length > 0 || fn.asteriskToken || fn.modifiers?.length > 0 || call.arguments.length > 0) {
    throw new Error(`${source}: more than one wrapper, or code outside the one wrapper`);
  }
  return { fn, statementStart: only.getStart() };
}

export const sha = (text) => createHash("sha256").update(text).digest("hex");

export function header(source, text, kind) {
  return `/* eslint-disable */
// @ts-nocheck
/**
 * PORTED FROM THE APPROVED DESIGN SNAPSHOT. DO NOT EDIT BY HAND.
 *
 *   source : design-reference/studio-v1/${source}  (${V.tag}, commit ${V.short})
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

export function convert(source, original) {
  let text = original;
  assertSingleWrapper(source, text);
  const { fn, statementStart } = assertSingleWrapper(source, text.replaceAll("\r\n", "\n"));
  text = text.replaceAll("\r\n", "\n");
  // The wrapper's own boundaries, from the parser: nothing is located by looking for lines that resemble it.
  const inner = text.slice(fn.body.getStart() + 1, fn.body.getEnd() - 1).replace(/^[ \t]*\n/, "").replace(/\n[ \t]*$/, "");
  const lines = inner.split("\n");
  const body = lines.filter((l) => !/^\s*const A = (\(window\.Athlesite = window\.Athlesite \|\| \{\}\)|window\.Athlesite);\s*$/.test(l));
  let code = body.join("\n")
    .replaceAll("window.Athlesite.SPORT_CATALOG", "A.SPORT_CATALOG")
    .replaceAll("window.Athlesite.LOOKS", "A.LOOKS")
    .replace("window.Athlesite = Object.assign(window.Athlesite || {}, {", "Object.assign(A, {");
  if (/window\.Athlesite/.test(code)) throw new Error(`${source}: a reference to window.Athlesite is left`);
  const comment = text.slice(0, statementStart).trim();
  return `${header(source, original, "wrapper and window references only")}${comment ? comment + "\n" : ""}export function install(A: Dict): void {\n${code}\n}\n`;
}
