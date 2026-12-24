/** A measurement removes product code, never a scene, test, fixture or document. */
export function isUndoProductPath(path: string): boolean {
  return /^(?:src|apps|graphs|scripts)\//u.test(path) && !path.startsWith('src/ux-sim/') && !/(?:^|\/)(?:test|tests|__tests__|fixtures?|__fixtures__|__snapshots__|docs?)(?:\/|$)|(?:\.test\.|\.spec\.|\.sim\.|\.md$)|(?:^|\/|[._-])(?:test|spec|fixtures?)(?:[._-]|$)/iu.test(path);
}
