"use client";

import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { checkDomainId, signIn } from "@/lib/client/api";
import { DOMAIN_ID_LENGTH } from "@/lib/client/signIn";
import { BitsLogo, CarelonLogo, RtmMark } from "@/components/ui/LogoLockup";
import { DomainIdBoxes } from "./DomainIdBoxes";

// An unknown Domain ID turns the boxes red and a wrong password the field; other refusals (locked, temporary password, unavailable) only show their text.
const UNKNOWN = 404;
const WRONG_PASSWORD = 401;

/** The pill button of the design: purple, pale lavender while it cannot be pressed. */
function SubmitButton({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return (
    <button
      type="submit" disabled={disabled}
      className="h-11 w-full rounded-pill bg-purple text-[15px] font-semibold text-white transition-colors duration-200 ease-standard enabled:hover:bg-purple-hover enabled:active:bg-purple-900 disabled:cursor-not-allowed disabled:bg-primary-500"
    >
      {children}
    </button>
  );
}

/** "Can't sign in?" under the button. The support link shows only while NEXT_PUBLIC_SUPPORT_URL is set. */
function Support({ url }: { url?: string }) {
  const external = !!url && /^https?:/i.test(url);
  return (
    <p className="m-0 text-center text-xs leading-normal text-subtle">
      Can&apos;t sign in?{" "}
      {url
        ? <a href={url} className="font-semibold underline underline-offset-2" {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>Contact OPS Support</a>
        : "Contact OPS Support"}
      . Access is limited to associates in Iloilo and Manila.
    </p>
  );
}

/** Left half on desktop: the RTM Console brand panel. */
function BrandPanel() {
  return (
    <aside className="hidden w-1/2 flex-col justify-between bg-[var(--dark-purple)] p-10 text-white md:flex lg:p-14">
      <div className="flex items-center gap-2.5">
        <RtmMark size={28} />
        <span className="text-[15px] font-semibold">RTM Console</span>
      </div>
      <div className="flex max-w-[480px] flex-col gap-4">
        <p className="m-0 text-[13px] font-semibold text-white/75">Real-Time Monitoring &amp; Escalation</p>
        <p className="m-0 text-[32px] font-normal leading-[1.12] tracking-[-0.02em] lg:text-[40px]">See every queue, every agent, the moment it matters</p>
        <p className="m-0 text-[15px] leading-normal text-white/70">Live adherence triggers, nudges and escalations for the Operations floor.</p>
      </div>
      <div className="flex items-center gap-3 text-xs text-white/70">
        <span className="flex h-8 shrink-0 items-center rounded-8 bg-white px-1.5"><BitsLogo height={22} /></span>
        <span>Operated by BITS · Business Intelligence &amp; Transformation Solutions</span>
      </div>
    </aside>
  );
}

/** Below md the brand panel becomes this slim bar. */
function HeaderBar() {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 bg-[var(--dark-purple)] px-4 text-white md:hidden">
      <RtmMark size={24} />
      <span className="text-[15px] font-semibold">RTM Console</span>
    </header>
  );
}

function Footer() {
  return (
    <footer className="flex flex-col items-center gap-1.5 pb-6 pt-8 text-center text-xs text-subtle">
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <span>Powered by</span>
        <span className="inline-flex items-center gap-2">
          <BitsLogo height={22} />
          <span className="font-semibold text-strong">Business Intelligence and Transformation Solutions</span>
        </span>
      </div>
      <span>© 2026 CGSPH. All rights reserved.</span>
    </footer>
  );
}

/**
 * The sign-in screen at "/": step 1 checks the Domain ID, step 2 takes the password. Every refusal shows the server's
 * own text. After signing in the browser loads `next`, or the role's first tab (the server picks it), with a full page
 * load so the console starts clean and re-registers this browser's desktop alerts.
 */
export function SignIn({ next, supportUrl }: { next?: string; supportUrl?: string }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [domainId, setDomainId] = useState("");
  const [initials, setInitials] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const idRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const pwId = useId();

  // Each step starts with its own field focused (Change brings the filled boxes back).
  useEffect(() => { (step === 1 ? idRef : pwRef).current?.focus(); }, [step]);
  // After a refusal, back to the field to fix (it was disabled or read-only while the request ran).
  useEffect(() => { if (!busy && error) (step === 1 ? idRef : pwRef).current?.focus(); }, [busy, error, step]);

  async function check(e: FormEvent) {
    e.preventDefault();
    if (domainId.length < DOMAIN_ID_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    const r = await checkDomainId(domainId);
    setBusy(false);
    if (!r.ok) { setError({ status: r.status, text: r.error }); return; }
    setDomainId(r.domainId);
    setInitials(r.initials);
    setPassword("");
    setStep(2);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    const r = await signIn(domainId, password, next);
    if (r.ok) { window.location.assign(r.next); return; }
    setBusy(false);
    setError({ status: r.status, text: r.error });
    setPassword("");
  }

  const change = () => { setError(null); setPassword(""); setShow(false); setStep(1); };
  const capsFrom = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState("CapsLock"));

  return (
    <div className="flex min-h-dvh flex-col bg-white text-ink md:flex-row">
      <BrandPanel />
      <HeaderBar />
      <main className="flex min-w-0 flex-1 flex-col items-center px-4 sm:px-5 md:w-1/2">
        <CarelonLogo height={22} />
        <div className="flex w-full max-w-[320px] flex-1 flex-col justify-center gap-6 py-6">
          <div className="flex flex-col gap-1.5">
            <p className="m-0 text-xs font-semibold text-subtle">Step {step} of 2</p>
            <h1 className="m-0 text-[32px] font-normal leading-[1.15] tracking-[-0.02em] text-purple">Sign in</h1>
            <p className="m-0 text-sm leading-normal text-muted">Use the same credentials as your CGS One App account.</p>
          </div>

          {step === 1 ? (
            <form onSubmit={check} noValidate className="flex flex-col gap-6">
              <DomainIdBoxes
                inputRef={idRef} value={domainId} disabled={busy} invalid={error?.status === UNKNOWN}
                onChange={v => { setDomainId(v); setError(null); }}
                error={error?.text}
              />
              <SubmitButton disabled={busy || domainId.length < DOMAIN_ID_LENGTH}>{busy ? "Checking…" : "Continue"}</SubmitButton>
            </form>
          ) : (
            <form onSubmit={submit} noValidate className="flex flex-col gap-6">
              {/* For password managers: the account this password belongs to. */}
              <input type="text" name="username" autoComplete="username" value={domainId} readOnly hidden />
              <div className="flex min-h-14 items-center gap-3 rounded-16 bg-[var(--light-gray)] px-3 py-2.5">
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-pale-purple text-[13px] font-semibold text-purple">{initials}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-xs text-subtle">Signing in as</span>
                  <span className="num truncate text-sm font-semibold text-strong">{domainId}</span>
                </span>
                <button type="button" onClick={change} disabled={busy} className="rounded-8 px-1 text-sm font-semibold text-purple hover:text-purple-hover disabled:opacity-50">
                  Change<span className="sr-only"> Domain ID</span>
                </button>
              </div>
              <div className="flex flex-col gap-2">
                <label htmlFor={pwId} className="text-xs font-semibold text-strong">Password</label>
                <div className="relative">
                  <input
                    ref={pwRef} id={pwId} name="password" type={show ? "text" : "password"} autoComplete="current-password"
                    value={password} readOnly={busy}
                    onChange={e => { setPassword(e.target.value); if (error?.status === WRONG_PASSWORD) setError(null); }}
                    onKeyDown={capsFrom} onKeyUp={capsFrom} onBlur={() => setCaps(false)}
                    aria-invalid={error?.status === WRONG_PASSWORD} aria-describedby={[caps ? `${pwId}-caps` : "", error ? `${pwId}-error` : ""].filter(Boolean).join(" ") || undefined}
                    className={`h-11 w-full rounded-8 border bg-white pl-3 pr-16 text-sm text-ink outline-none transition-[border-color,box-shadow] duration-200 ease-standard focus-visible:outline-none disabled:opacity-60 ${error?.status === WRONG_PASSWORD ? "border-error focus:shadow-[inset_0_0_0_1px_var(--error)]" : "border-neutral-300 focus:border-purple focus:shadow-[inset_0_0_0_1px_var(--purple)]"}`}
                  />
                  <button
                    type="button" onClick={() => setShow(s => !s)} aria-controls={pwId} aria-pressed={show}
                    aria-label={show ? "Hide password" : "Show password"}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-8 px-2 py-1 text-xs font-semibold text-purple-600 hover:text-purple"
                  >
                    {show ? "Hide" : "Show"}
                  </button>
                </div>
                {/* Always mounted, so screen readers announce the change; takes no room while Caps Lock is off. */}
                <p id={`${pwId}-caps`} aria-live="polite" className={caps ? "m-0 text-xs text-warning-text" : "sr-only"}>{caps ? "Caps Lock is on." : ""}</p>
                {error && <p id={`${pwId}-error`} role="alert" className="m-0 text-xs leading-normal text-error-text">{error.text}</p>}
              </div>
              <SubmitButton disabled={busy || !password}>{busy ? "Signing in…" : "Sign in"}</SubmitButton>
            </form>
          )}

          <Support url={supportUrl} />
        </div>
        <Footer />
      </main>
    </div>
  );
}
