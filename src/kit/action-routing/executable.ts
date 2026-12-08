/** Filter a tick's candidates against its execution registry and the available organs. */
export function executableActions<T extends { readonly action: string }>(
  candidates: readonly T[],
  organs: (candidate: T) => boolean,
  registry: (action: string) => boolean,
): { executable: T[]; skipped: { candidate: T; reason: string }[] } {
  const executable: T[] = [];
  const skipped: { candidate: T; reason: string }[] = [];
  for (const candidate of candidates) {
    if (registry(candidate.action) && organs(candidate)) executable.push(candidate);
    else skipped.push({ candidate, reason: `no organ: ${candidate.action}` });
  }
  return { executable, skipped };
}
