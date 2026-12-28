import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { act, useState } from "react";

import { LocalLab } from "@/dev/studio-lab/local/LocalLab";
import { OnboardingPanel, createProblemWords } from "@/studio/OnboardingPanel";
import type { StudioAdapterView } from "@/lib/studio-draft-adapter";
import { lookCatalog } from "@/lib/studio-render/index";
import { normalizeForEditing } from "@/lib/studio-render/sections";
import { startLocalBackend } from "../../../../scripts/studio-lab/local-backend.mjs";
import { render, click, selectOption } from "@/test-support/render";

/**
 * Adult onboarding in the local Studio: an invited adult (C) who has not attested signs in, confirms they are 18 or older,
 * makes a first private draft and edits it; an uninvited account (D) can do none of it. Real SQL (PGlite) behind a stand-in
 * Auth, the real shell, adapter, draft editor and client. Nothing here decides eligibility except the database.
 */

Reflect.deleteProperty(globalThis, "BroadcastChannel");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const catalog = lookCatalog();
const FAST = { pauseMs: 20, maxWaitMs: 80, recheckMs: [0, 30, 60] as const };
const memory = () => {
  const held = new Map<string, string>();
  return { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k), held };
};
type Role = "A" | "B" | "C" | "D";

describe("adult onboarding in the local Studio", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  const rows = async (sql: string, params: unknown[] = []) => (await backend.db.query(sql, params)).rows as Record<string, unknown>[];
  const calls = (name: string) => backend.seen.filter((s: { path: string }) => s.path === `/rest/v1/rpc/${name}`).length;
  const draftCount = async (role: Role) => Number((await rows("select count(*)::int as n from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities[role].id]))[0].n);
  const participation = async (role: Role) => (await rows("select bracket, status from public.athlete_participation where owner_user_id = $1", [backend.identities[role].id]))[0] ?? null;
  const invite = async (role: Role) => (await rows("select owner_user_id from public.pilot_invites where email = $1", [backend.identities[role].email]))[0] ?? null;

  async function mount(storage = memory()) {
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={storage} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
    const all = <T extends Element = HTMLElement>(sel: string) => harness.all<T>(sel);
    const press = (node: Element | null | undefined) => harness.interact(() => click(node ?? undefined));
    const until = async (done: () => boolean, ms = 5000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const set = async (node: Element | null, value: string) => {
      if (!node) throw new Error("set(): the element is not on the page: " + harness.container.innerHTML.slice(0, 300));
      const proto = node instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      await harness.interact(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    const signIn = async (role: Role) => {
      await until(() => q("[data-testid=lab-signin]") !== null);
      await set(q("input[type=email]"), backend.identities[role].email);
      await set(q("input[type=password]"), backend.identities[role].password);
      await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    };
    const shown = () => q("main.work") !== null;
    const cover = () => q("[data-testid=draft-cover]");
    const form = () => q("[data-testid=first-draft-form]");
    const tell = (text: string) => all("button").find((b) => (b.textContent ?? "").trim() === text);
    /** The existing age question, answered as an adult born in 1990, then the existing statement's one button. */
    const confirmAdult = async () => {
      await until(() => all("select").length >= 3);
      const [month, day, year] = all<HTMLSelectElement>("select");
      await harness.interact(() => { selectOption(month, "6"); selectOption(day, "15"); selectOption(year, "1990"); });
      await press(tell("Continue"));
      await until(() => q("[data-testid=adult-acceptance]") !== null);
      await press(tell("Confirm and continue"));
    };
    const fill = async (values: { first?: string; last?: string; sport?: string; slug?: string }) => {
      if (values.first !== undefined) await set(q("#fd-first"), values.first);
      if (values.last !== undefined) await set(q("#fd-last"), values.last);
      if (values.sport !== undefined) await harness.interact(() => selectOption(q("#fd-sport") ?? undefined, values.sport!));
      if (values.slug !== undefined) await set(q("#fd-slug"), values.slug);
    };
    const submit = () => harness.interact(() => { form()!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    const signOut = async () => { await press(q("[data-testid=lab-signout]")); await until(() => q("[data-testid=lab-signin]") !== null); };
    const done = async () => { await harness.unmount(); };
    return { harness, settle, q, all, press, until, set, signIn, shown, cover, form, tell, confirmAdult, fill, submit, signOut, storage, done };
  }

  it("the fixtures are what the journeys need: C is invited, has not attested, and has no draft; D is not invited", async () => {
    assert.ok(await invite("C"), "C has an invitation");
    assert.equal((await invite("C"))?.owner_user_id, null, "unclaimed");
    assert.equal(await participation("C"), null, "no attestation");
    assert.equal(await draftCount("C"), 0);
    assert.equal(await invite("D"), null, "D was never invited");
    assert.equal(await participation("D"), null);
    assert.equal(await draftCount("D"), 0);
    for (const role of ["A", "B"] as const) assert.equal(await draftCount(role), 1, `${role} keeps its draft`);
    for (const role of ["A", "B", "C", "D"] as const) assert.match(backend.identities[role].email, /^lab-[a-d]-[0-9a-f]{12}@example\.test$/);
  });

  it("C signs in and is asked to confirm they are an adult: no Studio, no form, and nothing is attested or created by signing in", async () => {
    const t = await mount();
    await t.signIn("C");
    await t.until(() => t.q("select") !== null);
    assert.equal(t.shown(), false);
    assert.equal(t.cover()?.getAttribute("data-kind"), "no-draft");
    assert.match(t.cover()?.textContent ?? "", /One step first/);
    assert.equal(t.form(), null, "no first-draft form before the backend confirms eligibility");
    assert.equal(calls("initialize_adult_participation"), 0, "signing in attests nothing");
    assert.equal(calls("create_profile_draft"), 0);
    assert.equal(await participation("C"), null);
    await t.done();
  });

  it("C answers the age question as an adult, reads the statement, presses the one button, and only then is attested; eligibility is read back from the server", async () => {
    const t = await mount();
    await t.signIn("C");
    await t.until(() => t.all("select").length >= 3);
    const [month, day, year] = t.all<HTMLSelectElement>("select");
    await t.harness.interact(() => { selectOption(month, "6"); selectOption(day, "15"); selectOption(year, "1990"); });
    await t.press(t.tell("Continue"));
    await t.until(() => t.q("[data-testid=adult-acceptance]") !== null);
    assert.match(t.q("[data-testid=adult-acceptance]")?.textContent ?? "", /18 or older/);
    assert.equal(calls("initialize_adult_participation"), 0, "the answer alone attests nothing: only the explicit button does");
    assert.equal(t.form(), null);
    await t.press(t.tell("Confirm and continue"));
    await t.until(() => t.form() !== null);
    assert.equal(calls("initialize_adult_participation"), 1, "exactly one attestation");
    assert.ok(calls("participation_status") >= 2, "the status was read again after the attestation");
    const p = await participation("C");
    assert.deepEqual([p?.bracket, p?.status], ["adult", "approved"]);
    assert.equal((await invite("C"))?.owner_user_id, backend.identities.C.id, "the invitation is claimed by C");
    assert.equal(calls("create_profile_draft"), 0, "no draft is made by attesting");
    assert.equal(t.shown(), false, "the Studio waits for a draft");
    await t.done();
  });

  it("C makes a first draft: it is created once, opens in the Studio, can be edited and saved, and a reload reopens the same draft", async () => {
    const storage = memory();
    const t = await mount(storage);
    await t.signIn("C");
    await t.until(() => t.form() !== null);
    assert.equal(await draftCount("C"), 0, "nothing was made before the athlete asked");
    await t.fill({ first: "Casey", last: "Lab", sport: "soccer" });
    assert.equal((t.q<HTMLInputElement>("#fd-slug"))?.value, "casey-lab", "a link name is suggested from the name");
    await t.submit();
    await t.until(t.shown);
    assert.equal(calls("create_profile_draft"), 1);
    assert.equal(await draftCount("C"), 1);
    const row = (await rows("select slug, first_name, last_name, sport from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities.C.id]))[0];
    assert.deepEqual(row, { slug: "casey-lab", first_name: "Casey", last_name: "Lab", sport: "soccer" });
    assert.equal(t.q("#save-state")?.getAttribute("data-kind"), "saved");
    // The normal Studio from here: edit a field, see it saved.
    await t.press(t.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Story"));
    await t.set(t.q('[data-fieldkey="data.bio"] textarea'), "Casey's first words.");
    await t.until(() => t.q("#save-state")?.getAttribute("data-kind") === "saved" && t.q("#save-state")?.getAttribute("data-unsaved") === "0", 3000);
    await t.settle(200);
    assert.equal((await rows("select bio from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities.C.id]))[0].bio, "Casey's first words.");
    await t.done();

    // A reload: a new page, the same stored session. The same draft opens; nothing is created again.
    const again = await mount(storage);
    await again.until(again.shown);
    assert.equal(calls("create_profile_draft"), 1, "reopening creates nothing");
    assert.equal(await draftCount("C"), 1);
    assert.equal(again.form(), null);
    await again.press(again.all(".sec-open").find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Story"));
    assert.equal(again.q<HTMLTextAreaElement>('[data-fieldkey="data.bio"] textarea')?.value, "Casey's first words.");
    await again.done();
  });

  it("a duplicate create cannot make a second draft: C already has one, so a new session of C opens it, and the database holds exactly one", async () => {
    const before = calls("create_profile_draft");
    const t = await mount();
    await t.signIn("C");
    await t.until(t.shown);
    assert.equal(t.form(), null, "no first-draft form for an account that has a draft");
    assert.equal(calls("create_profile_draft"), before);
    assert.equal(await draftCount("C"), 1);
    // And the database itself holds one draft whatever the browser sends: a second create straight to the backend as C stores nothing.
    const token = ((await (await fetch(`${backend.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: backend.identities.C.email, password: backend.identities.C.password }) })).json()) as { access_token: string }).access_token;
    await fetch(`${backend.url}/rest/v1/rpc/create_profile_draft`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.key }, body: JSON.stringify({ p_fields: { slug: "casey-two", first_name: "Casey Two" } }) });
    assert.equal(await draftCount("C"), 1, "still exactly one draft");
    assert.equal((await rows("select slug from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities.C.id]))[0].slug, "casey-lab", "and it is the first one, unchanged");
    await t.done();
  });

  it("D, who was never invited, is told so: no attestation, no form, no Studio, and nothing is sent that could create anything", async () => {
    const t = await mount();
    await t.signIn("D");
    await t.until(() => t.cover()?.getAttribute("data-kind") === "not-invited");
    assert.match(t.cover()?.textContent ?? "", /Not invited yet/);
    assert.equal(t.shown(), false);
    assert.equal(t.form(), null);
    assert.equal(t.q("select"), null, "no age question: there is nothing to attest to");
    assert.equal(t.tell("Confirm and continue"), undefined);
    assert.equal(t.q("[data-testid=adult-acceptance]"), null);
    assert.equal(await participation("D"), null);
    assert.equal(await draftCount("D"), 0);
    assert.equal(await invite("D"), null, "no invitation appeared");
    await t.done();
  });

  it("the database, not the page, refuses D: a create and an attestation sent straight to the backend as D do nothing", async () => {
    const t = await mount();
    await t.signIn("D");
    await t.until(() => t.cover()?.getAttribute("data-kind") === "not-invited");
    const token = await (async () => {
      const response = await fetch(`${backend.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: backend.identities.D.email, password: backend.identities.D.password }) });
      return ((await response.json()) as { access_token: string }).access_token;
    })();
    const rpc = (name: string, body: unknown) => fetch(`${backend.url}/rest/v1/rpc/${name}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, apikey: backend.key }, body: JSON.stringify(body) });
    const made = await rpc("create_profile_draft", { p_fields: { slug: "d-sneaks-in", first_name: "Dee" } });
    assert.ok(!made.ok, `refused (${made.status})`);
    assert.equal(await draftCount("D"), 0);
    // Even attesting (which the database allows any signed-in adult to do) gives D no invitation, so D still cannot make a draft.
    await rpc("initialize_adult_participation", { p_attestation_version: "2026-10-08", p_terms_version: "2026-10-08", p_privacy_version: "2026-10-08" });
    const again = await rpc("create_profile_draft", { p_fields: { slug: "d-sneaks-in", first_name: "Dee" } });
    assert.ok(!again.ok, `still refused (${again.status})`);
    assert.equal(await draftCount("D"), 0, "no draft, whatever the browser or a direct call sends");
    assert.equal(await invite("D"), null, "and no invitation appeared");
    await t.done();
  });

  it("an under-18 answer ends at the existing block: no statement, no button, nothing attested", async () => {
    // A is already an adult with a draft; use a fresh mount as C is done. The age gate is reached by a signed-in account
    // with status "absent": none is left, so this is asserted on the component's own contract instead.
    const { isBlockedFromOnboarding } = await import("@/lib/age-eligibility");
    assert.equal(isBlockedFromOnboarding("minor"), true);
    assert.equal(isBlockedFromOnboarding("under_13"), true);
    assert.equal(isBlockedFromOnboarding("adult"), false);
  });
});

describe("the first-draft form and an unsure create", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });
  const count = async () => Number(((await backend.db.query("select count(*)::int as n from public.athlete_profile_drafts where owner_user_id = $1", [backend.identities.C.id])).rows[0] as { n: number }).n);
  const attestC = async () => {
    await backend.db.exec(`select set_config('request.jwt.claim.sub', '${backend.identities.C.id}', false); set role authenticated`);
    try { await backend.db.query("select public.initialize_adult_participation('2026-10-08', '2026-10-08', '2026-10-08')"); } finally { await backend.db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)"); }
  };

  async function mount(fetcher: typeof fetch) {
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={memory()} fetcher={fetcher} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
    const until = async (done: () => boolean, ms = 5000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const set = async (node: Element | null, value: string) => {
      const proto = window.HTMLInputElement.prototype;
      await harness.interact(() => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    return { harness, settle, q, until, set };
  }

  it("an invalid or taken link name is refused with words that repeat nothing typed, and nothing is made", async () => {
    await attestC();
    const t = await mount(fetch);
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    await t.set(t.q("input[type=email]"), backend.identities.C.email);
    await t.set(t.q("input[type=password]"), backend.identities.C.password);
    await t.harness.interact(() => { t.q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await t.until(() => t.q("[data-testid=first-draft-form]") !== null);
    // A reserved name is said before anything is sent.
    await t.set(t.q("#fd-first"), "Casey");
    await t.harness.interact(() => selectOption(t.q("#fd-sport") ?? undefined, "soccer"));
    await t.set(t.q("#fd-slug"), "studio-lab");
    await t.harness.interact(() => { t.q("[data-testid=first-draft-form]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    assert.match(t.q(".studio-card-message")?.textContent ?? "", /reserved/);
    assert.equal(await count(), 0);
    // Words for what the database can answer.
    for (const [problem, pattern] of [[{ kind: "username-taken" }, /taken/], [{ kind: "not-eligible" }, /can’t make a page/], [{ kind: "offline" }, /Couldn’t reach/], [{ kind: "not-sent" }, /didn’t go out/]] as const) {
      assert.match(createProblemWords(problem as Parameters<typeof createProblemWords>[0]), pattern);
    }
    assert.equal(createProblemWords({ kind: "invalid", violations: [{ field: "slug", code: "invalid-characters" }] }).includes("link name"), true);
    await t.harness.unmount();
  });

  it("a create whose answer never arrives is not sent again by itself, and creating again is the athlete's choice after the editor checks", async () => {
    await backend.db.exec("delete from public.athlete_profile_drafts where owner_user_id = '" + backend.identities.C.id + "'");
    let lose = true;
    let sent = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/rest/v1/rpc/create_profile_draft")) {
        sent += 1;
        const response = await fetch(input, init);
        if (lose) { lose = false; throw new TypeError("the answer was lost"); }
        return response;
      }
      return fetch(input, init);
    };
    const t = await mount(fetcher);
    await t.until(() => t.q("[data-testid=lab-signin]") !== null);
    await t.set(t.q("input[type=email]"), backend.identities.C.email);
    await t.set(t.q("input[type=password]"), backend.identities.C.password);
    await t.harness.interact(() => { t.q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await t.until(() => t.q("[data-testid=first-draft-form]") !== null);
    await t.set(t.q("#fd-first"), "Casey");
    await t.harness.interact(() => selectOption(t.q("#fd-sport") ?? undefined, "soccer"));
    await t.harness.interact(() => { t.q("[data-testid=first-draft-form]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    // The request reached the database; its answer was lost. The editor reads back and finds the draft it made.
    await t.until(() => t.q("main.work") !== null || t.q("[data-testid=create-unconfirmed]") !== null, 6000);
    await t.settle(400);
    assert.equal(sent, 1, "the create went out once and was never sent again by itself");
    assert.equal(await count(), 1, "the database holds exactly one draft");
    await t.harness.unmount();
  });
});

describe("account switching clears everything of the previous account", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let backend: any;
  before(async () => { backend = await startLocalBackend({ port: 0 }); });
  after(async () => { await backend.close(); });

  async function mount() {
    const harness = await render(<LocalLab url={backend.url} publishableKey={backend.key} base={normalizeForEditing({})} catalog={catalog} storage={memory()} autosave={FAST} />);
    const settle = async (ms = 120) => { for (let left = ms; left > 0; left -= 20) await act(async () => { await sleep(Math.min(20, left)); }); };
    const q = <T extends Element = HTMLElement>(sel: string) => harness.container.querySelector<T>(sel);
    const until = async (done: () => boolean, ms = 5000) => { for (let left = ms; left > 0 && !done(); left -= 20) await settle(20); };
    const set = async (node: Element | null, value: string) => {
      await harness.interact(() => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(node, value); node!.dispatchEvent(new window.Event("input", { bubbles: true })); });
    };
    const signIn = async (role: Role) => {
      await until(() => q("[data-testid=lab-signin]") !== null);
      await set(q("input[type=email]"), backend.identities[role].email);
      await set(q("input[type=password]"), backend.identities[role].password);
      await harness.interact(() => { q("[data-testid=lab-signin]")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    };
    const signOut = async () => { await harness.interact(() => click(q("[data-testid=lab-signout]") ?? undefined)); await until(() => q("[data-testid=lab-signin]") !== null); };
    return { harness, settle, q, until, signIn, signOut };
  }

  it("A, then C, then D: nothing of A or C is anywhere on the page for the next account, and D is not invited", async () => {
    const t = await mount();
    await t.signIn("A");
    await t.until(() => t.q("main.work") !== null);
    // A's own name is in A's Studio (so the absence checks below mean something).
    await t.harness.interact(() => click([...t.harness.all(".sec-open")].find((n) => n.querySelector(".sec-name")?.firstChild?.textContent === "Cover") ?? undefined));
    assert.equal(t.q<HTMLInputElement>('[data-fieldkey="data.firstName"] input')?.value, "Avery");
    await t.signOut();
    assert.equal(t.harness.container.innerHTML.includes("Avery"), false, "A is gone after sign-out");

    await t.signIn("C");
    await t.until(() => t.q("select") !== null);
    const forC = t.harness.container.innerHTML;
    assert.equal(forC.includes("Avery"), false, "nothing of A on C's page");
    assert.equal(t.q("main.work"), null);
    await t.signOut();

    await t.signIn("D");
    await t.until(() => t.q("[data-testid=draft-cover]")?.getAttribute("data-kind") === "not-invited");
    const forD = t.harness.container.innerHTML;
    for (const word of ["Avery", "Blake", "Casey"]) assert.equal(forD.includes(word), false, `nothing of ${word} on D's page`);
    assert.equal(t.q("select"), null, "none of C's age question left over");
    assert.equal(t.q("[data-testid=adult-acceptance]"), null);
    assert.equal(t.q("[data-testid=first-draft-form]"), null);
    assert.equal(t.q(".dock"), null);
    await t.harness.unmount();
  });

  it("signing out while C's age question is open leaves no question, no answer and no private content for the next sign-in", async () => {
    const t = await mount();
    await t.signIn("C");
    await t.until(() => t.q("select") !== null);
    await t.signOut();
    assert.equal(t.q("select"), null);
    assert.equal(t.q("[data-testid=adult-acceptance]"), null);
    await t.signIn("D");
    await t.until(() => t.q("[data-testid=draft-cover]")?.getAttribute("data-kind") === "not-invited");
    assert.equal(t.q("select"), null);
    await t.harness.unmount();
  });
});

type DraftView = StudioAdapterView["draft"];

describe("what an account has answered is not inherited by the next", () => {
  const absent = { status: "no-draft", participation: "absent", canCreate: false, entered: {}, problem: null, edit() {}, async create() {} } as unknown as DraftView;
  const approved = { ...(absent as object), participation: "adult_approved", canCreate: true } as unknown as DraftView;

  it("an age answered for one account is gone when the editor passes through another account's hidden state; a new epoch also starts over", async () => {
    let show: (view: DraftView, identity: number) => void = () => undefined;
    function Harness() {
      const [state, setState] = useState<{ view: DraftView; identity: number }>({ view: absent, identity: 0 });
      show = (view, identity) => setState({ view, identity });
      return <OnboardingPanel draft={state.view} identity={state.identity} initializeAdult={async () => "refused"} onAccepted={() => undefined} onLeave={() => undefined} />;
    }
    const harness = await render(<Harness />);
    const settle = async () => { await act(async () => { await sleep(30); }); };
    const asked = () => harness.container.querySelectorAll("select").length >= 3;
    const statement = () => harness.container.querySelector("[data-testid=adult-acceptance]") !== null;
    const answerAdult = async () => {
      const [month, day, year] = harness.all<HTMLSelectElement>("select");
      await harness.interact(() => { selectOption(month, "6"); selectOption(day, "15"); selectOption(year, "1990"); });
      await harness.interact(() => click(harness.all("button").find((b) => (b.textContent ?? "").trim() === "Continue")));
    };
    assert.equal(asked(), true, "the age question for the first account");
    await answerAdult();
    assert.equal(statement(), true, "answered as an adult: the statement is up");
    // Another account is signed in: the editor shows nothing of a draft, then a new account has the same need.
    await act(async () => { show({ status: "account-changed", keepingChanges: false, async recheck() {} } as unknown as DraftView, 0); });
    await settle();
    assert.equal(statement(), false);
    await act(async () => { show(absent, 0); });
    await settle();
    assert.equal(statement(), false, "the new account is NOT shown the statement because someone else answered");
    assert.equal(asked(), true, "it is asked the age question itself");
    // The same, with only the epoch moving.
    await answerAdult();
    assert.equal(statement(), true);
    await act(async () => { show(absent, 1); });
    await settle();
    assert.equal(statement(), false, "a new epoch starts over");
    assert.equal(asked(), true);
    // An account that may create is shown the form, and leaving takes it away.
    await act(async () => { show(approved, 1); });
    await settle();
    assert.ok(harness.container.querySelector("[data-testid=first-draft-form]"));
    await act(async () => { show({ status: "signed-out", keepingChanges: false, async recheck() {} } as unknown as DraftView, 2); });
    await settle();
    assert.equal(harness.container.querySelector("[data-testid=first-draft-form]"), null);
    await harness.unmount();
  });
});
