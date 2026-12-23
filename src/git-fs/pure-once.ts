import { createHash } from 'node:crypto';
import type { GitOut, GitRun } from './smart-run.js';

// REVIEW-HEAD-READ-ONCE: one review asked git for the same diff, patch-id or commit up to 8 times. Between full commit ids the answer
// cannot change, so one process keeps it. Only a success is kept: a commit that is missing now may be fetched in a moment.
const ONE = '[0-9a-f]{40}(?:\\^\\{commit\\})?';
const REV = new RegExp(`^${ONE}$`), RANGE = new RegExp(`^${ONE}\\.{2,3}${ONE}$`), FILE = /^[0-9a-f]{40}:./;
const LARGEST = 8 * 1024 * 1024, KEEP = 400;

/** The answer depends on nothing but these arguments (and stdin). Anything else, a branch name above all, is read again. */
export function isPureRead(args: readonly string[]): boolean {
  const [cmd, ...rest] = args, cut = rest.indexOf('--');
  const before = cut < 0 ? rest : rest.slice(0, cut), flags = before.filter(a => a.startsWith('-')), revs = before.filter(a => !a.startsWith('-'));
  if (flags.some(f => /^--(?:all|remotes|branches|tags|glob|stdin|cached|staged|output|textconv|filters|ext-diff|show-toplevel|git-|path-|is-|abbrev-ref|symbolic)/.test(f))) return false;
  switch (cmd) {
    case 'patch-id': return !revs.length && cut < 0;
    case 'merge-base': return revs.length === 2 && revs.every(r => REV.test(r));
    case 'rev-parse': return revs.length > 0 && cut < 0 && revs.every(r => REV.test(r));
    case 'cat-file': return cut < 0 && revs.filter(r => r !== 'blob' && r !== 'commit').length === 1 && revs.every(r => r === 'blob' || r === 'commit' || REV.test(r) || FILE.test(r));
    case 'show': return cut < 0 && !flags.length && revs.length === 1 && FILE.test(revs[0]!);
    case 'diff': return revs.length === 1 ? RANGE.test(revs[0]!) : revs.length === 2 && revs.every(r => REV.test(r));
    default: return false;
  }
}

/** The same runner, each pure read run once. One map per runner: a runner is bound to one repository. */
export function pureOnce(run: GitRun): GitRun {
  const kept = new Map<string, GitOut>();
  return (args, opts = {}) => {
    if (opts.env || (args[0] === 'patch-id') !== (opts.input !== undefined) || !isPureRead(args)) return run(args, opts);
    const key = createHash('sha256').update(JSON.stringify(args)).update('\0').update(opts.input ?? '').digest('hex');
    const had = kept.get(key);
    if (had) return had;
    const out = run(args, opts);
    if (out.status === 0 && !out.timedOut && out.stdout.length <= LARGEST) {
      if (kept.size >= KEEP) kept.delete(kept.keys().next().value!);
      kept.set(key, out);
    }
    return out;
  };
}
