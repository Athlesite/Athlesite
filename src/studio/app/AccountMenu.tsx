"use client";

/** The athlete's account in the Studio's bar: signing out, and what became of it. There whether or not a draft is shown. */

import { useEffect, useRef, useState } from "react";

import type { AccountProps } from "@/studio/ConnectedStudio";
import { Icon } from "@/studio/shell/controls";

const PERSON = "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0";

export function AccountMenu({ state, focusRef }: AccountProps) {
  const { signedIn, leaving, signOutProblem, refusal, signOut } = state;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const usable = signedIn && !leaving;
  const shown = open && usable;
  useEffect(() => {
    if (!shown) return;
    first.current?.focus();
    const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [shown]);
  return (
    <div
      className="account" ref={root} data-testid="account" data-escape-owned={shown ? "" : undefined}
      onKeyDown={(event) => { if (event.key !== "Escape" || !shown) return; event.stopPropagation(); setOpen(false); focusRef.current?.focus(); }}
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}
    >
      {usable ? <button type="button" className="icon-btn" aria-label="Account" title="Account" aria-expanded={shown} aria-controls="account-menu" data-testid="account-open" ref={focusRef} onClick={() => setOpen(!open)}><Icon d={PERSON} /></button> : null}
      {shown ? (
        <div className="account-menu" id="account-menu">
          <button type="button" className="btn" data-testid="sign-out" ref={first} onClick={() => { setOpen(false); signOut(); }}>Sign out</button>
        </div>
      ) : null}
      {refusal || signOutProblem ? <p className="account-problem" role="alert" data-testid="sign-out-problem">{signOutProblem || refusal}</p> : null}
    </div>
  );
}
