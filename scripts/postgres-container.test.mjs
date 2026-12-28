/**
 * How the PostgreSQL test connection reads psql, without PostgreSQL: a small stand-in program
 * answers instead, so that awkward timing and a psql that never answers can be produced on
 * purpose. With a real server the same is checked in m1-publishing-postgres.test.mjs.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readEnding, readError, SERVER_SETTINGS, Session } from "./postgres-container.mjs";

describe("reading an error", () => {
  const LOCATION = "LOCATION:  exec_stmt_raise, pl_exec.c:3911\n";

  test("the code and the exact detail, and nothing of what surrounds them", () => {
    for (const [text, expected] of [
      ["", { code: undefined, detail: undefined }],
      ["NOTICE:  00000: hello\nDETAIL:  of the notice\n", { code: undefined, detail: undefined }],
      [`ERROR:  42501: no\n${LOCATION}`, { code: "42501", detail: undefined }],
      [`ERROR:  PT409: m\nDETAIL:  expired\nCONTEXT:  PL/pgSQL function f() line 1\n${LOCATION}`, { code: "PT409", detail: "expired" }],
      [`NOTICE:  00000: n\nDETAIL:  of the notice\nERROR:  PT409: m\nDETAIL:  live\n${LOCATION}`, { code: "PT409", detail: "live" }],
      [`ERROR:  PT409: m\r\nDETAIL:  live\r\n`, { code: "PT409", detail: "live" }],
      // Spaces and empty lines belong to the detail; only psql's own line break does not.
      [`ERROR:  P0001: m\nDETAIL:   two \n\nlines  \n${LOCATION}`, { code: "P0001", detail: " two \n\nlines  " }],
      ["ERROR:  P0001: m\nDETAIL:  a\n\n", { code: "P0001", detail: "a\n" }],
      // A detail that quotes another error is still this error's detail.
      [`ERROR:  PT409: m\nDETAIL:  draft\nERROR:  42501: not this one\nDETAIL:  nor this\n${LOCATION}`,
        { code: "PT409", detail: "draft\nERROR:  42501: not this one\nDETAIL:  nor this" }],
      [`ERROR:  23505: m\nDETAIL:  Key (slug)=(x) already exists.\nSCHEMA NAME:  public\nTABLE NAME:  t\n${LOCATION}`,
        { code: "23505", detail: "Key (slug)=(x) already exists." }],
      ["FATAL:  25P03: terminating connection\n", { code: "25P03", detail: undefined }],
      ["ERROR:  not verbose\nDETAIL:  x\n", { code: undefined, detail: "x" }],
    ]) {
      assert.deepEqual(readError(text), expected, JSON.stringify(text));
    }
  });
});

test("why the server ended a connection: only its own FATAL line says so", () => {
  const log = [
    "41:00000:LOG:  database system is ready",
    "42:PT409:ERROR:  43:25P03:FATAL:  quoted",
    "42:25P03:FATAL:  terminating connection due to idle-in-transaction timeout",
    "142:57P01:FATAL:  terminating connection due to administrator command",
    "44:25P03:LOG:  not an ending", "",
  ].join("\n");
  assert.deepEqual([42, 142, 41, 43, 44, 2].map((pid) => readEnding(log, pid)), ["25P03", "57P01", undefined, undefined, undefined, undefined]);
  assert.equal(readEnding(log.replaceAll("\n", "\r\n"), 42), "25P03");
  // A process number can be used again: the last ending counts.
  assert.equal(readEnding(`${log}42:57P01:FATAL:  x\n`, 42), "57P01");
  assert.ok(SERVER_SETTINGS.includes("log_line_prefix=%p:%e:"));
});

/** Answers each statement the way its text asks. Not PostgreSQL in any other way. */
const STAND_IN = `
  const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
  const pieces = async (stream, text) => {
    for (const piece of text.match(/[^]{1,7}/g) ?? []) { stream.write(piece); await pause(); }
  };
  let statement = "", echo = "";
  const answer = async (said, marker) => {
    if (said.includes("hang")) return;
    if (said.includes("die")) { process.stderr.write("FATAL:  57P01: terminating connection\\n"); return process.exit(2); }
    const failed = said.includes("fail");
    if (failed) await pieces(process.stderr, "ERROR:  PT409: m\\nDETAIL:  " + said.split("fail ")[1].trim() + "\\nLOCATION:  x\\n");
    else await pieces(process.stdout, "ran " + said.trim() + "\\n");
    // The two streams finish one after the other, each marker in pieces.
    await pieces(process.stdout, marker + (failed ? " true PT409\\n" : " false 00000\\n"));
    await pieces(process.stderr, marker + "\\n");
  };
  let work = Promise.resolve();
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    if (line === "\\\\q") { if (!process.argv[1]?.includes("stay")) work.then(() => process.exit(0)); return; }
    if (line.startsWith("\\\\echo ")) { echo = line.split(" ")[1]; return; }
    if (line.startsWith("\\\\warn ")) { const said = statement; statement = ""; const marker = echo; work = work.then(() => answer(said, marker)); return; }
    if (line !== ";") statement += line + "\\n";
  });
  setInterval(() => {}, 1000);
`;
const connect = (limits) => new Session(process.execPath, ["-e", STAND_IN], undefined, limits);

describe("the connection", () => {
  test("answers that arrive in pieces are neither mixed nor cut", async () => {
    const session = connect();
    // All at once: whatever is left over from one would spoil the next.
    const results = await Promise.allSettled(["one", "fail first", "two", "fail second", "three"].map((sql) => session.run(sql)));
    assert.deepEqual(results.map(({ status, reason }) => reason ? [reason.code, reason.detail] : status),
      ["fulfilled", ["PT409", "first"], "fulfilled", ["PT409", "second"], "fulfilled"]);
    await session.close();
  });

  test("a statement that never answers fails at the deadline, and so does everything after it", async () => {
    const session = connect({ deadline: 400 });
    const started = Date.now();
    const results = await Promise.allSettled([session.run("hang"), session.run("one")]);
    assert.deepEqual(results.map((r) => r.reason?.code), ["CLIENT_DEADLINE", "CLIENT_DEADLINE"]);
    await assert.rejects(session.run("two"), { code: "CLIENT_DEADLINE" });
    await session.close();
    assert.ok(Date.now() - started < 5_000);
  });

  test("a connection that is ended says with which code", async () => {
    const session = connect();
    await assert.rejects(session.run("die"), { code: "57P01" });
    await assert.rejects(session.run("one"), { code: "57P01" });
    await session.close();
  });

  test("the server's limits are shorter than the connection's own", () => {
    const seconds = Object.fromEntries(SERVER_SETTINGS.map((s) => s.split("=")));
    for (const name of ["statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"]) {
      assert.match(seconds[name], /^[1-6]\ds$/, name);
    }
  });
});
