"use client";

/**
 * The lab's sign-in form for the local fictional athletes. LOCAL DEVELOPMENT ONLY.
 *
 * The password is a masked, uncontrolled field: React state never holds it. On submit it is read once, the field is
 * emptied in the same step, and the value goes straight to `onSignIn`; nothing is kept, shown, logged or sent anywhere
 * else. A refusal is one fixed sentence that repeats nothing typed.
 */

import { useId, useRef, useState } from "react";

import type { LabSignIn } from "@/dev/studio-lab/local/lab-client";

export function SignInPanel({ onSignIn, label = "Sign in" }: { onSignIn: (email: string, password: string) => Promise<LabSignIn>; label?: "Sign in" | "Sign in again" }) {
  const id = useId();
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const typedEmail = email.current?.value.trim() ?? "";
    const typedPassword = password.current?.value ?? "";
    if (password.current) password.current.value = "";
    if (typedEmail === "" || typedPassword === "") {
      setMessage("Enter the email and the password of a local lab athlete.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const result = await onSignIn(typedEmail, typedPassword);
      if (!result.ok) setMessage(result.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="studio-card" data-testid="lab-signin" onSubmit={(event) => void submit(event)} autoComplete="off">
      <h2>Sign in <small>local lab · development only</small></h2>
      <p>Use one of the two fictional athletes the local backend made. Nothing here reaches a real project.</p>
      <label htmlFor={id + "-email"}>Email</label>
      <input id={id + "-email"} ref={email} type="email" name="lab-email" autoComplete="off" spellCheck={false} required />
      <label htmlFor={id + "-password"}>Password</label>
      <input id={id + "-password"} ref={password} type="password" name="lab-password" autoComplete="off" data-lpignore="true" required />
      <button type="submit" disabled={busy}>{busy ? "Signing in…" : label}</button>
      <p className="studio-card-message" role="status" aria-live="polite">{message}</p>
    </form>
  );
}
