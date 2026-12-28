"use client";

/**
 * Signing in to the Studio by an emailed code: the app's own code form, on the Studio's cover.
 *
 * Two ways in, and they are kept apart:
 *   - an athlete who has an account gets a code; no account is ever made here, and the words never say whether an address has one;
 *   - someone new answers the existing age question FIRST. Only an adult reaches the email box, because sending the code is what
 *     makes the account (as in onboarding). Whether they are invited is the database's answer afterwards.
 * After a reload in the middle, the code step comes back (otp-marker.ts), without the address.
 */

import { useEffect, useState } from "react";

import { InlineOtpForm } from "@/components/auth/InlineOtpForm";
import { readOtpMarker } from "@/components/auth/otp-marker";
import { useInlineOtp } from "@/components/auth/useInlineOtp";
import { AgeBlocked } from "@/components/onboarding/steps/AgeBlocked";
import { AgeGateStep } from "@/components/onboarding/steps/AgeGateStep";
import { isBlockedFromOnboarding, type AgeEligibility } from "@/lib/age-eligibility";
import { rememberAgeBlock, rememberedAgeBlock } from "@/lib/age-gate-session";
import { OnAppSurface } from "@/studio/OnboardingPanel";

export const OTP_KEY = "athlesite-otp-studio";

type Way = "returning" | "age" | "new" | "blocked";

export function StudioSignIn({ startNew, onSignedIn }: { startNew: boolean; onSignedIn: () => void }) {
  // Only ever drawn in the browser, after the Studio opened, so what this tab remembers may be read here.
  const [way, setWay] = useState<Way>(() => {
    const marker = readOtpMarker(OTP_KEY);
    if (marker) return marker.newAccount ? "new" : "returning";
    return startNew ? (rememberedAgeBlock() ? "blocked" : "age") : "returning";
  });
  const answered = (age: AgeEligibility) => {
    if (isBlockedFromOnboarding(age)) {
      rememberAgeBlock(age);
      setWay("blocked");
    } else setWay("new");
  };
  const blocked = rememberedAgeBlock();
  return (
    <div data-testid="studio-signin" data-way={way} style={{ alignSelf: "stretch" }}>
      {way === "blocked" && blocked ? <OnAppSurface><AgeBlocked reason={blocked} /></OnAppSurface>
        : way === "age" ? <OnAppSurface><AgeGateStep onResolved={answered} onBack={() => setWay("returning")} /></OnAppSurface>
        : <CodeForm key={way} isNew={way === "new"} onSignedIn={onSignedIn} onOther={() => setWay(way === "new" ? "age" : rememberedAgeBlock() ? "blocked" : "age")} />}
    </div>
  );
}

function CodeForm({ isNew, onSignedIn, onOther }: { isNew: boolean; onSignedIn: () => void; /** To the age question: for someone new, and again when a restored code is given up. */ onOther: () => void }) {
  const otp = useInlineOtp({ createAccount: isNew, remember: OTP_KEY });
  const { authenticated, state } = otp;
  useEffect(() => { if (authenticated) onSignedIn(); }, [authenticated, onSignedIn]);
  // The answer to the age question did not survive the reload, so another address needs it again.
  const form = isNew && state.restored ? { ...otp, changeEmail: () => { otp.changeEmail(); onOther(); } } : otp;
  if (authenticated) return <p role="status">Opening your page…</p>;
  if (state.status === "checking") return <p role="status">Checking your sign-in…</p>;
  const choosing = state.status === "collectingEmail";
  return (
    <>
      <OnAppSurface>
        <InlineOtpForm
          otp={form} returning={!isNew}
          title={isNew ? "Create your account" : "Sign in with your email"}
          note={isNew ? "We’ll email you a code. This is also how you get back in later." : "Use the email you signed up with. We’ll send a code; there’s no password."}
        />
      </OnAppSurface>
      {choosing && !isNew ? <p style={{ marginTop: 12 }}>New here? <button type="button" className="link-btn" data-testid="start-new" onClick={onOther}>Start your page</button></p> : null}
    </>
  );
}
