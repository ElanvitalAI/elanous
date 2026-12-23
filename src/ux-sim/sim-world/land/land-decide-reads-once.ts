// LAND-DECIDE-READS-ONCE — 12-23 06:00 KST: one landing tick asked the review gate 324 times for 98 s of its 180 s decide budget, and
// 33–42 PRs a tick were left «decide budget spent». Each ask started the same git processes again for commits that had not changed.
// Real: the receipt identity door, the auto-repair mark, git over a small repository, the shipped identity policy. Replaced: the clock.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { createRepairPushMark, repairPushMarkOf } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RULE = { trailer: 'Land-Repair', value: 'auto' };

function world(root: string) {
  const dir = mkdtempSync(join(root, 'decide-once-'));
  const sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (files: Record<string, string>, say: string) => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), text); }
    sh('add', '-A'); sh('commit', '-qm', say); return sh('rev-parse', 'HEAD');
  };
  sh('init', '-qb', 'main'); sh('config', 'user.name', 'SimKit'); sh('config', 'user.email', 'simkit@example.invalid');
  commit({ 'src/pr.ts': 'export const pr = 0;\n', 'docs/a.md': 'a\n' }, 'base');
  sh('checkout', '-qb', 'pr'); const reviewed = commit({ 'src/pr.ts': 'export const pr = 1;\n' }, 'pr');
  const main = (files: Record<string, string>) => { sh('checkout', '-q', 'main'); const m = commit(files, 'main moves'); sh('update-ref', 'refs/remotes/origin/main', m); return m; };
  main({ 'docs/a.md': 'b\n' });
  sh('checkout', '-q', 'pr'); sh('merge', '-q', '--no-edit', 'main'); const head = sh('rev-parse', 'HEAD');
  let calls: string[] = [], clock = 0, logDown = false;
  const git = (args: readonly string[], o?: { input?: string }) => {
    calls.push(args[0]!);
    if (logDown && args[0] === 'log') return { status: 128, stdout: '', stderr: 'sim' };
    const r = spawnSync('git', [...args], { cwd: dir, encoding: 'utf8', ...(o?.input !== undefined ? { input: o.input } : {}) });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const door = () => { const id = createReceiptIdentity({ git: git as never, policy: loadReceiptIdentityPolicy, now: () => clock });
    const mark = createRepairPushMark(git, h => { const o = id.of(h); return o.ok ? o.mergeBase : null; }, () => loadReceiptIdentityPolicy().mainRef);
    return { ask: (h = head) => ({ carried: id.carries('review-clear', reviewed, h).same, mark: mark(h, RULE) }) }; };
  return { sh, commit, main, git, door, head, count: () => { const n = calls; calls = []; return n; }, later: () => { clock += 60_000; }, logDown: (v: boolean) => { logDown = v; } };
}

const CASES: Record<string, (root: string) => unknown> = {
  // one read of main, nothing else: the tick asks at the decision, again at the hold gate, and again for the next PR of the same head
  'ASKED-AGAIN': root => { const w = world(root), d = w.door(), first = d.ask(); w.count(); const again = d.ask();
    return JSON.stringify([first, again, w.count()]) === JSON.stringify([{ carried: true, mark: false }, { carried: true, mark: false }, ['rev-parse']]) || { first, again }; },
  'MAIN-MOVES': root => { const w = world(root), d = w.door(); d.ask(); w.main({ 'docs/other.md': 'x\n' }); w.later(); w.count(); const now = d.ask(), n = w.count(), fresh = w.door().ask();
    // two heads: two processes each for who they are, two reads of main · the rest is what main changed
    return (n.filter(c => c === 'rev-parse').length <= 4 && JSON.stringify(now) === JSON.stringify(fresh) && now.carried) || { now, fresh, n }; },
  // edge: the remembered answer is for that main only — a main that now touches the PR's own file ends the carry
  'MAIN-TOUCHES-IT': root => { const w = world(root), d = w.door(), before = d.ask(); w.main({ 'src/pr.ts': 'export const pr = 9;\n' }); w.later(); const now = d.ask();
    return (before.carried && !now.carried) || { before, now }; },
  // edge: the same, a moment later — inside the 15 s for which the door trusts its last read of main
  'MAIN-TOUCHES-IT-AT-ONCE': root => { const w = world(root), d = w.door(), before = d.ask(); w.main({ 'src/pr.ts': 'export const pr = 9;\n' }); const now = d.ask();
    return (before.carried && !now.carried) || { before, now }; },
  // edge: an auto-repair commit on top is a new head · a log that could not be read is asked again, never remembered as «no mark»
  'REPAIR-ON-TOP': root => { const w = world(root), d = w.door(), before = d.ask().mark; w.sh('checkout', '-q', 'pr'); const h = w.commit({ 'src/fix.ts': 'export {};\n' }, 'fix\n\nLand-Repair: auto');
    w.logDown(true); const down = d.ask(h).mark; w.logDown(false); const up = d.ask(h).mark, plain = repairPushMarkOf(w.git, h, RULE, 'origin/main');
    return JSON.stringify([before, down, up, plain]) === '[false,null,true,true]' || { before, down, up, plain }; },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({
  id: `LAND-DECIDE-READS-ONCE-${name}`, title: `The landing tick reads each fixed commit once: ${name}`,
  async run(ctx) { const red = redOf(name, ctx.universeRoot); return red ? simWorldFailure(red) : { ok: true }; },
}));
