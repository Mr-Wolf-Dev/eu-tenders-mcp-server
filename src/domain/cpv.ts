/**
 * CPV helpers. TED matches CPV codes hierarchically: `72000000` means "division 72",
 * `72200000` means "group 722", and so on.
 */

/** Pads a 2-8 digit CPV prefix with trailing zeros to the 8-digit form TED accepts. */
export function normalizeCpvCode(code: string): string {
  return code.trim().padEnd(8, '0');
}

/** Significant (non-zero-padded) part of a CPV code, at least 2 digits (the division). */
export function cpvSignificantPrefix(code: string): string {
  const stripped = normalizeCpvCode(code).replace(/0+$/, '');
  return stripped.length >= 2 ? stripped : normalizeCpvCode(code).slice(0, 2);
}

/** True when `tenderCpv` belongs to the hierarchy node identified by `criteriaCpv`. */
export function cpvMatchesHierarchically(tenderCpv: string, criteriaCpv: string): boolean {
  return tenderCpv.startsWith(cpvSignificantPrefix(criteriaCpv));
}
