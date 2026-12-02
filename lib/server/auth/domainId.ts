/** A Domain ID as CGSAuth stores it: trimmed, upper-cased, two letters and five digits (AG12345). Anything else is null. */
export function normalizeDomainId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toUpperCase();
  return /^[A-Z]{2}\d{5}$/.test(id) ? id : null;
}
