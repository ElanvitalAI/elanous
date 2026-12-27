// A PR-specific landing ratchet. Unrelated PRs never read the board.
import { execFileSync } from 'node:child_process';
import { readOpenPrSnapshotFile } from '../kit/gh-governor/open-pr-snapshot.js';
import { countSharedGuardReach, guardPattern, type Reach } from '../worker/shared-guard-reach.js';
import { checklistDevVersion } from '../release-loop/checklist.js';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { applyConfigDirFlagFromArgv } from '../cli/config-dir-flag.js';

const FILE = 'src/worker/wrap-author.ts';
const COMMAND = 'bun src/worker/shared-guard-reach.ts';
export type GuardReachVerdict = { readonly ok: boolean; readonly message: string };

/** Runs on the pinned main and PR head; body is from the current PR, never a commit message. */
export function sharedGuardReachGate(input: { repo: string; main: string; head: string; body: string | null | (() => string | null); root?: string; version?: string }): GuardReachVerdict {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: input.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  let base: string, changed: string;
  try {
    base = git('merge-base', input.main, input.head).trim();
    if (!/^[a-f0-9]{40}$/u.test(base)) throw new Error('merge base unavailable');
    changed = git('diff', '--name-only', base, input.head, '--', FILE).trim();
  } catch (e) { return { ok: false, message: `shared guard reach: unknown — cannot read PR diff (${String(e)})` }; }
  if (!changed) return { ok: true, message: 'shared guard reach: unchanged' };
  let before: string, after: string;
  try {
    before = git('show', `${base}:${FILE}`); after = git('show', `${input.head}:${FILE}`);
    const oldPattern = guardPattern(before), newPattern = guardPattern(after);
    if (oldPattern.source === newPattern.source && oldPattern.flags === newPattern.flags)
      return { ok: true, message: 'shared guard reach: words unchanged' };
  } catch (e) { return { ok: false, message: `shared guard reach: unknown — cannot compare shared words (${String(e)})` }; }
  let reach: Reach;
  try { reach = countSharedGuardReach({ root: input.root ?? releaseLedgerRoot(), version: input.version ?? checklistDevVersion(), before, after }); }
  catch (e) { return { ok: false, message: `shared guard reach: unknown — board unreadable; count by hand and restore board access (${String(e)})` }; }
  let body: string | null;
  try { body = typeof input.body === 'function' ? input.body() : input.body; } catch { body = null; }
  if (body === null) return { ok: false, message: 'shared guard reach: unknown — current PR body unreadable' };
  const lines = body.split(/\r?\n/u).filter(line => /^shared-guard-reach:/u.test(line));
  let declared: unknown;
  try { if (lines.length === 1) declared = JSON.parse(lines[0]!.slice('shared-guard-reach:'.length).trim()); } catch { /* malformed is not a count */ }
  const d = declared as { version?: unknown; total?: unknown; words?: unknown } | null;
  const words = d && typeof d.words === 'object' && d.words !== null && !Array.isArray(d.words) ? d.words as Record<string, unknown> : null;
  const equal = d && d.version === reach.version && d.total === reach.total && words
    && Object.keys(words).length === Object.keys(reach.words).length
    && Object.entries(reach.words).every(([word, count]) => Object.hasOwn(words, word) && words[word] === count);
  if (!equal) return { ok: false, message: `shared guard reach: body ${lines.length ? lines.join(' | ') : '(missing)'}; command ${JSON.stringify(reach)}. Run ${COMMAND} and put its JSON on one line after shared-guard-reach:` };
  return { ok: true, message: `shared guard reach: body matches ${JSON.stringify(reach)}` };
}

if (import.meta.main) {
  applyConfigDirFlagFromArgv();
  const [main, head, pr] = process.argv.slice(2);
  try {
    if (!main || !head || !pr || !/^[1-9]\d*$/u.test(pr)) throw new Error('expected main, head and PR number');
    const verdict = sharedGuardReachGate({ repo: process.cwd(), main, head, body: () => {
      const snapshot = readOpenPrSnapshotFile(process.env.OPS_STATE_ROOT ?? releaseLedgerRoot(), { slug: null, cwd: process.cwd() });
      const row = snapshot?.prs.find(p => p.number === Number(pr) && p.headRefOid.toLowerCase() === head.toLowerCase());
      return typeof row?.body === 'string' ? row.body : null;
    } });
    console.log(`${verdict.ok ? 'OK' : 'REFUSE'} ${verdict.message}`);
    if (!verdict.ok) process.exitCode = 1;
  } catch (e) { console.error(`REFUSE shared guard reach: unknown — ${String(e)}`); process.exitCode = 1; }
}
