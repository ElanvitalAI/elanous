// What a person types into a terminal may be a password. The log says that something was typed, never what, how much or key by
// key: one line for a terminal, then none for a minute. A password that ssh asks for is typed within one such minute.
const last = new Map<string, number>();

/** May this typing leave its line in the log? */
export function typedLineAllowed(place: string, terminalId: string, now = Date.now()): boolean {
  const key = `${place}\u0000${terminalId}`;
  const before = last.get(key);
  if (before !== undefined && now >= before && now - before < 60_000) return false;
  last.delete(key);
  if (last.size >= 500) last.delete(last.keys().next().value!);
  last.set(key, now);
  return true;
}
