"use client";

import { type ClipboardEvent, type Ref, useId, useState } from "react";
import { DOMAIN_ID_LENGTH, domainIdChars, looksLikeDomainId } from "@/lib/client/signIn";

const PLACEHOLDER = "AG12345";
const HINT = "Your Domain ID is on your CGS badge, e.g. AG12345.";

/**
 * The Domain ID as seven boxes. The boxes are a picture (aria-hidden) of one real text input laid over them, so
 * password managers and screen readers see a single "Domain ID" field with autocomplete="username". Typing fills the
 * next box, Backspace empties the previous one, and a paste fills them all (trimmed and upper-cased). The caret is
 * kept at the end, so the box being typed into is always the next empty one.
 */
export function DomainIdBoxes({ value, onChange, error, invalid = false, disabled, inputRef }: {
  value: string;
  onChange: (value: string) => void;
  /** A refusal to show in place of the hint (rate-limited, unavailable, unknown). */
  error?: string;
  /** The Domain ID itself was refused (unknown): the boxes and the message turn red. */
  invalid?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const active = Math.min(value.length, DOMAIN_ID_LENGTH - 1);
  const good = looksLikeDomainId(value);
  const toEnd = (el: HTMLInputElement) => { const n = el.value.length; if (el.selectionStart !== n || el.selectionEnd !== n) el.setSelectionRange(n, n); };
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    onChange(domainIdChars(e.clipboardData.getData("text")));
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className="text-xs font-semibold text-strong">Domain ID</label>
        <span aria-hidden="true" className="num text-xs text-subtle">{value.length}/{DOMAIN_ID_LENGTH}</span>
      </div>
      <div className="relative">
        <div aria-hidden="true" className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: DOMAIN_ID_LENGTH }, (_, i) => {
            const ch = value[i];
            const isActive = focused && !disabled && i === active;
            const border = invalid ? "border border-error" : isActive ? "border-2 border-purple" : ch ? "border border-primary-500" : "border border-neutral-300";
            return (
              <span
                key={i}
                className={`num flex h-10 items-center justify-center rounded-8 bg-white text-base font-semibold transition-colors duration-200 ease-standard ${border} ${disabled ? "opacity-60" : ""}`}
              >
                {ch ? <span className="text-ink">{ch}</span>
                  : isActive ? <span className="h-5 w-px bg-purple motion-safe:animate-pulse" />
                  : <span className="font-normal text-neutral-400">{PLACEHOLDER[i]}</span>}
              </span>
            );
          })}
        </div>
        <input
          ref={inputRef} id={id} name="username" type="text" inputMode="text" autoComplete="username" autoCapitalize="characters"
          autoCorrect="off" spellCheck={false} maxLength={DOMAIN_ID_LENGTH} aria-label="Domain ID" disabled={disabled}
          aria-invalid={invalid} aria-describedby={`${id}-hint`}
          value={value}
          onChange={e => onChange(domainIdChars(e.target.value))}
          onPaste={paste}
          onFocus={e => { setFocused(true); toEnd(e.currentTarget); }}
          onBlur={() => setFocused(false)}
          onSelect={e => toEnd(e.currentTarget)}
          className="absolute inset-0 h-full w-full cursor-text rounded-8 bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent focus-visible:outline-none disabled:cursor-not-allowed"
        />
      </div>
      {error
        ? <p id={`${id}-hint`} role="alert" className={`m-0 leading-normal ${invalid ? "text-xs text-error-text" : "text-[11px] text-subtle"}`}>{error}</p>
        : <p id={`${id}-hint`} aria-live="polite" className={`m-0 text-[11px] leading-normal ${good ? "text-success-text" : "text-subtle"}`}>{good ? "Looks good." : HINT}</p>}
    </div>
  );
}
