/**
 * Turns the orchestrator's result into what the operator reads, and an exit code.
 *
 * ONE RULE: "verified complete" and exit code 0 only if THIS run proved it. A stored checkpoint is
 * what an earlier run concluded, so it is never enough. Everything else that is not a plan ends with
 * NOT COMPLETE and exit code 1, also a step that went well and leaves others to do.
 */

/**
 * @param {object} result what runDeletion returned
 * @param {{ fullKeys?: boolean, print?: (line: string) => void, printError?: (line: string) => void }} [options]
 * @returns {0 | 1}
 */
export function report(result, { fullKeys = false, print = console.log, printError = console.error } = {}) {
  const notComplete = (why) => {
    printError(`  NOT COMPLETE: ${why}\n`);
    return 1;
  };

  if (result.ok !== true) {
    printError(`\n  STOP [${result.refusal}]${result.detail ? ` ${result.detail}` : ""}`);
    if (result.heldBy) printError(`  another operation holds the lock: ${result.heldBy}`);
    printError("  Nothing further was attempted. See docs/ai/RUNBOOK-deletion.md.");
    return notComplete("this run stopped");
  }

  if (result.plan) {
    print("\n  ── PLAN (nothing was changed) ──");
    print(`  operation      : ${result.inventory.operationId}`);
    print(`  bound uid      : ...${result.inventory.uid.slice(-6)}`);
    print(`  project        : ${result.inventory.environment}  (fingerprint)`);
    const objects = result.objects ?? [];
    print(`  objects found  : ${objects.length}`);
    if (fullKeys) {
      // Complete and unabbreviated. Enumeration completeness cannot be judged from a sample, and
      // the acceptance matrix has cases that turn on exactly which keys were discovered.
      print("  full key list  :");
      for (const key of objects) print(`    ${key}`);
    } else {
      for (const key of objects.slice(0, 20)) print(`    - ...${key.slice(-28)}`);
      if (objects.length > 20) {
        print(`    ... and ${objects.length - 20} more — re-run with --full-keys to list them all`);
      }
    }
    const refused = result.steps.filter((step) => step.startsWith("execute would be refused"));
    print(refused.length > 0
      ? `\n  ${refused.at(-1)}\n`
      : "\n  Re-run with --mode execute to perform the deletion.\n");
    return 0;
  }

  if (result.verdict) {
    print("\n  ── VERIFICATION (no mutations) ──");
    for (const [k, v] of Object.entries(result.verdict)) print(`  ${k.padEnd(18)}: ${v}`);
    print("");
  }

  if (result.handoff) {
    authHandoff(result.handoff, print);
    return notComplete("the Auth user must still be deleted by hand, and the result verified");
  }
  if (result.verdict && result.verdict.clean !== true) {
    return notComplete("something is left, or could not be checked");
  }
  if (result.checkpoint === "verified-complete" && result.complete === true && result.verdict) {
    print("  Operation is verified complete. The inventory may now be discarded.\n");
    return 0;
  }
  return notComplete(`what was checked is in order, and steps are left after ${result.checkpoint}`);
}

function authHandoff(handoff, print) {
  print("\n  ════════════════ MANUAL AUTH HANDOFF ════════════════");
  print("  Athlete media and profile row are deleted and absence is verified.");
  print("  This tool does NOT delete Auth users. Complete the operation manually:\n");
  print("    1. Open the Supabase dashboard for the ATHLETE project (never Ops).");
  print("    2. Authentication -> Users.");
  print(`    3. Delete EXACTLY this user id:\n\n         ${handoff.uid}\n`);
  print("    4. Confirm no other user was affected.");
  print(`    5. Re-run:  ${handoff.resumeWith}\n`);
  print("  That final run needs NO athlete session, which is the point: the account will be");
  print("  gone, so requesting an OTP for it would fail by design.\n");
  print("  Residual-credential caveat: an access token issued before deletion stays");
  print("  signature-valid until it expires, and any signed media URL already handed out");
  print("  stays valid for its TTL. The row and objects are gone, so such a token can read");
  print("  nothing — but do not describe deletion as instantly revoking every credential.");
  print("  ═════════════════════════════════════════════════════\n");
}
