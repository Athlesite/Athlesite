"use client";

/**
 * The lab's hand controls for the MOCK backend: who is signed in, the session ending, the network going, the next
 * save failing, and "another tab" changing the draft. LOCAL DEVELOPMENT ONLY. Not part of the Studio and never shown
 * to an athlete; it exists so every state the Studio must handle can be reached by hand.
 *
 * It acts on the mock only. It cannot reach a server, because the mock has none.
 */

import { useEffect, useId, useReducer, useState } from "react";

import { LAB_ACCOUNTS, type LabAccount, type LabMock, type LabMockState, type SaveFault } from "@/dev/studio-lab/mock-draft-world";

const FAULTS: { id: SaveFault; label: string; hint: string }[] = [
  { id: "no-answer", label: "Next save: no answer", hint: "The request goes and nothing comes back. Nothing is stored." },
  { id: "lose-answer", label: "Next save: answer lost", hint: "It is stored, but the answer never comes back, so it is not known to be saved." },
  { id: "refuse", label: "Next save: refused", hint: "The database refuses the fields (400)." },
  { id: "not-eligible", label: "Next save: not allowed", hint: "The account may not save drafts (403)." },
];

export function LabControls({ mock }: { mock: LabMock }) {
  // Re-read the mock whenever it says it changed; the state itself is read while rendering.
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => mock.listen(refresh), [mock]);
  const state: LabMockState = mock.state();
  // Folded away until asked for, so it never covers the Studio's own tools (browser finding 3).
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const other: LabAccount = state.who === "A" ? "B" : "A";
  const stamp = (text: string) => `Other tab: ${text}`;

  return (
    <aside className={"lab-controls" + (open ? " is-open" : "")} aria-label="Mock backend controls (development only)" data-testid="lab-controls">
      <button type="button" className="lab-toggle" data-testid="lab-controls-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
        Mock backend{state.who ? ` · ${state.who}` : " · nobody"}<span aria-hidden="true">{open ? " ▾" : " ▸"}</span>
      </button>
      <div id={bodyId} className="lab-body" data-testid="lab-controls-body" hidden={!open}>
      <h2>Mock backend <small>development only</small></h2>
      <p className="lab-line" data-testid="lab-who">
        Signed in: <strong>{state.who ? LAB_ACCOUNTS[state.who].name : "nobody"}</strong>{state.offline ? " · offline" : ""}
      </p>
      <p className="lab-line">Saved A: {state.saved.A} (rev {state.revision.A}) · B: {state.saved.B} (rev {state.revision.B})</p>
      <div className="lab-row">
        <button type="button" onClick={() => mock.signInAs("A")}>Sign in as A</button>
        <button type="button" onClick={() => mock.signInAs("B")}>Sign in as B</button>
        <button type="button" onClick={() => mock.expireSession()}>Session expires</button>
      </div>
      <div className="lab-row">
        <button type="button" aria-pressed={state.offline} onClick={() => mock.setOffline(!state.offline)}>{state.offline ? "Back online" : "Go offline"}</button>
        {state.who ? (
          <button type="button" onClick={() => mock.otherTabEdit(state.who as LabAccount, { bio: stamp(new Date().toISOString().slice(11, 19)) })}>Another tab edits the bio</button>
        ) : null}
        {state.who ? <button type="button" onClick={() => mock.signInAs(other)}>Switch to {other}</button> : null}
      </div>
      <div className="lab-row">
        {FAULTS.map((fault) => (
          <button key={fault.id} type="button" title={fault.hint} aria-pressed={state.nextSave === fault.id} onClick={() => mock.nextSave(state.nextSave === fault.id ? "none" : fault.id)}>{fault.label}</button>
        ))}
      </div>
      </div>
    </aside>
  );
}
