// What the tests of a pull request ask, and what a repair took of it. HQ asks before it pushes a repair, and the push check of the body asks the
// same while the body can still put the line back (pre-push-hook.ts loads this file by its path, so it imports nothing).
export const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$|^src\/ux-sim\//;
export const CHECK = /(?:\b(?:expect\w*|assert\w*)\b|(?<![.\w])(?:test|it)\b)(?:\.\w+)*\s*\(|\b(?:want|expected)\b\s*=/;
/** A red pull request also turns green when its tests ask for less. The first test that a repair took away or changed what it asks · null = none.
 *  What main itself took away since the branch left it does not count. `show` reads one file of one commit, null = it is not there. */
export function lostTest(show: (rev: string, path: string) => string | null, at: { from: string; head: string; main: string; base: string }, files: readonly string[]): string | null {
  const lines = (text: string | null): string[] => (text ?? '').split('\n').map(x => x.trim()).filter(x => CHECK.test(x));
  for (const f of files.filter(x => TEST.test(x))) {
    const before = show(at.from, f);
    if (before === null) continue;   // the repair adds this test
    const after = show(at.head, f), main = show(at.main, f), base = show(at.base, f);
    const count = (text: string | null) => { const all = lines(text); return (x: string): number => all.filter(y => y === x).length; };
    const was = new Set(lines(before)), mine = count(before), now = count(after), inMain = count(main), inBase = count(base);
    // Main went on and the repair took main's file: only when the pull request asks for nothing of its own in it.
    if (after === main && base !== main && ![...was].some(x => mine(x) > inBase(x))) continue;
    if (after === null) return `a test that is gone: ${f}`;
    // Copy by copy: main took three of six equal lines out of one test, and nine finished repairs were refused for it on 12-23.
    // A copy that both the pull request and main still have stays, whoever took the others.
    for (const x of was) {
      const theirs = Math.max(0, inBase(x) - inMain(x)), asks = Math.max(mine(x) - theirs, Math.min(mine(x), inMain(x)));
      if (now(x) < asks) return `what a test asks: ${f}: ${x.slice(0, 120)}`;
    }
  }
  return null;
}
