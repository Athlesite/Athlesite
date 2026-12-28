import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { PHONE_QUERY, PILL, aimPill, dockInReach, evolve, isSectionScreen, pill, pillSettled, pillTransforms, restPill, spring, stepPill, tabOf, tuckRun, tuckStep } from "@/studio/shell/dock-logic";

describe("the dock's spring", () => {
  it("reaches its target, settles, and never produces a non-number", () => {
    const p = pill();
    p.center.target = 300; p.width.target = 120;
    let t = 0;
    while (!pillSettled(p) && t < 5000) { stepPill(p, 1 / 60); t += 1000 / 60; }
    assert.ok(pillSettled(p), "it settles");
    assert.ok(t < 2000, `and soon (${Math.round(t)} ms)`);
    for (const value of [p.center.x, p.center.v, p.width.x, p.width.v]) assert.ok(Number.isFinite(value));
    restPill(p);
    assert.equal(p.center.x, 300);
    assert.equal(p.center.v, 0);
  });

  it("is exact: one long step equals many short ones, so 60 Hz and 120 Hz agree and a long frame cannot overshoot", () => {
    const a = spring(0); a.target = 100;
    const b = spring(0); b.target = 100;
    evolve(a, 0.5, PILL.center.k, PILL.center.c);
    for (let i = 0; i < 120; i += 1) evolve(b, 0.5 / 120, PILL.center.k, PILL.center.c);
    assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.v - b.v) < 1e-4);
    const c = spring(0); c.target = 100;
    for (let i = 0; i < 60; i += 1) evolve(c, 1 / 60, PILL.center.k, PILL.center.c);
    const d = spring(0); d.target = 100;
    for (let i = 0; i < 120; i += 1) evolve(d, 1 / 120, PILL.center.k, PILL.center.c);
    assert.ok(Math.abs(c.x - d.x) < 1e-6, "the same at 60 and 120 Hz");
  });

  it("a second aim mid-flight keeps its momentum (it turns round, it does not jump)", () => {
    const p = pill();
    aimPill(p, { offsetLeft: 0, offsetWidth: 100 }); restPill(p);
    aimPill(p, { offsetLeft: 200, offsetWidth: 100 });
    for (let i = 0; i < 4; i += 1) stepPill(p, 1 / 60);
    const mid = { x: p.center.x, v: p.center.v };
    assert.ok(mid.v > 0 && mid.x > 50 && mid.x < 250, "moving toward the new tab");
    aimPill(p, { offsetLeft: 0, offsetWidth: 100 }); // turned round
    assert.equal(p.center.x, mid.x, "its place is not reset");
    assert.equal(p.center.v, mid.v, "and its velocity is kept");
    stepPill(p, 1 / 60);
    assert.ok(Math.abs(p.center.x - mid.x) <= Math.abs(mid.v) / 60 + 5, "one frame moves it by about its own speed, not by a jump to the new target");
  });

  it("draws two round ends and a scaled middle, stretching with speed and never below its own minimum width", () => {
    const p = pill();
    p.center.x = 120; p.width.x = 10; // narrower than the minimum
    const still = pillTransforms(p);
    assert.match(still.spring, /translate3d\(120\.00px,0,0\) scale\(1\.000,1\.000\)/);
    assert.match(still.middle, /scaleX\(0\.00\)/, "a middle of almost nothing, never zero or negative");
    p.center.v = 5000;
    const fast = pillTransforms(p);
    assert.match(fast.spring, /scale\(1\.200,0\.880\)/, "stretched along its path and thinner, at the cap");
    p.width.x = 150;
    assert.match(pillTransforms(p).middle, /scaleX\(1\d\d\.00\)/);
  });

  it("is not driven by anything but the numbers it is given (no clock, no DOM)", () => {
    const source = readFileSync("src/studio/shell/dock-logic.ts", "utf8");
    for (const banned of ["document", "window", "requestAnimationFrame", "performance", "Date.now", "setTimeout", "setInterval"]) {
      assert.equal(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").includes(banned), false, banned);
    }
  });
});

describe("tucking away while scrolling", () => {
  const now = 10_000;
  const ctx = (extra: Partial<{ now: number; lastInput: number; settleUntil: number }> = {}) => ({ now, lastInput: now - 100, settleUntil: 0, ...extra });
  it("tucks on a deliberate scroll down and shows again on the way up", () => {
    let s = tuckRun(0);
    let out = tuckStep(s, 5, ctx()); s = out.state; assert.equal(out.action, null, "not yet");
    out = tuckStep(s, 40, ctx()); s = out.state; assert.equal(out.action, "tuck");
    out = tuckStep(s, 45, ctx()); s = out.state; assert.equal(out.action, null, "a little further down is not a change of mind");
    out = tuckStep(s, 30, ctx()); s = out.state; assert.equal(out.action, "show", "scrolling up brings it back");
  });
  it("shows at the very top", () => {
    const out = tuckStep({ run: 0, prev: 3 }, 0, ctx());
    assert.equal(out.action, "show");
  });
  it("ignores a scroll the athlete did not make (no recent touch, key or wheel) and the moment after a switch", () => {
    assert.equal(tuckStep(tuckRun(0), 200, ctx({ lastInput: now - 5000 })).action, null);
    assert.equal(tuckStep(tuckRun(0), 200, ctx({ settleUntil: now + 500 })).action, null);
  });
  it("never moves a scroll that did not change", () => {
    assert.equal(tuckStep(tuckRun(50), 50, ctx()).action, null);
  });
});

describe("which tab a screen belongs to, and when the dock can be used", () => {
  it("the visitor page is Preview, Design is Design, everything else is My page", () => {
    assert.equal(tabOf("visitor", "home"), "preview");
    assert.equal(tabOf("visitor", "design"), "preview");
    assert.equal(tabOf("edit", "design"), "design");
    assert.equal(tabOf("edit", "home"), "page");
    assert.equal(tabOf("edit", "section:story"), "page");
  });
  it("is in reach only on a phone with a draft shown, stepping aside for a section's editor but not for Preview", () => {
    const base = { phone: true, showing: true, tab: "page" as const, screen: "home" as const, tucked: false, typing: false };
    assert.equal(dockInReach(base), true);
    assert.equal(dockInReach({ ...base, phone: false }), false);
    assert.equal(dockInReach({ ...base, showing: false }), false);
    assert.equal(dockInReach({ ...base, screen: "section:story" }), false);
    assert.equal(dockInReach({ ...base, tab: "preview", screen: "section:story" }), true);
    assert.equal(dockInReach({ ...base, tucked: true }), false, "a tucked dock is not reachable");
    assert.equal(dockInReach({ ...base, typing: true }), false, "nor while the keyboard is up");
    assert.equal(isSectionScreen("design"), false);
  });
});

describe("the phone breakpoint is the one Willy's stylesheet draws", () => {
  it("is max-width 799px in the code and in every stylesheet rule that belongs to the dock", () => {
    assert.equal(PHONE_QUERY, "(max-width: 799px)");
    const connected = readFileSync("src/studio/shell/connected.css", "utf8");
    const dock = connected.slice(connected.indexOf("The phone dock"));
    assert.ok(/@media \(max-width: 799px\)/.test(dock));
    assert.equal(/max-width:\s*(640|768|800)px/.test(dock), false, "no other breakpoint");
    const studio = readFileSync("src/studio/shell/studio.css", "utf8");
    assert.ok(/@media \(max-width:799px\)\{\s*\.studio-root\{--bar-h:52px\}/.test(studio), "the approved sheet layout ends at the same line");
  });
});
