// Only short, name-shaped entries may leave the device with a live session.
const LIMIT = 100; // not-policy: keep the session vocabulary short
const NAME = /^[\p{L}][\p{L}\p{M} '-]{0,31}$/u; // not-policy: reject structured identifiers and long secrets
const SECRET = /(?:password|passwd|secret|api[ -]?key|token|credential|private[ -]?key)/i;

export function liveNames(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const result: string[] = [], seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const name = value.trim();
    const key = name.toLocaleLowerCase();
    if (!NAME.test(name) || SECRET.test(name) || seen.has(key)) continue;
    seen.add(key);
    result.push(name);
    if (result.length === LIMIT) break;
  }
  return result;
}
