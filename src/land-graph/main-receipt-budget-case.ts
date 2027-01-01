import { collectLocalFacts } from '../kit/pr-facts/local-batch.js';
import { signingCache } from '../kit/pr-facts/sign-cache.js';
// Real immutable git reads; the clock alone is controlled by the scene.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../judge-butler/collector.js';
import { mainReceiptBudget } from './main-receipt-budget.js';
import { judgeCell } from '../judge-butler/done-when.js';
import type { GitRun } from '../git-fs/smart-run.js';

export function mainReceiptBudgetCase(root: string): string[] {
  const failures: string[] = [];
  const check = (name: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const git: GitRun = (args, opts) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: opts?.timeoutMs ?? 10_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
  };
  const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  run('init', '-q'); run('config', 'user.name', 'scene'); run('config', 'user.email', 'scene@invalid');
  run('commit', '--allow-empty', '-qm', 'base'); mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/part.ts'), 'export const part = 1;\n');
  run('add', '.'); run('commit', '-qm', 'landing'); const landing = run('rev-parse', 'HEAD');
  run('commit', '--allow-empty', '-qm', 'later'); const measuredOn = run('rev-parse', 'HEAD');
  const prs = [1527, 1528, 1529], cell = 'MAIN-RECEIPT-REQUIRED-SCENES';
  let now = 0, active = 0; const reads: number[] = [], receiptReads: number[] = [], security: number[] = [], timeouts: number[] = [];
  const deps: CollectorDeps = {
    cacheDir: root,
    budget: { budgetMs: 120_000, hardBudgetMs: 120_000, carryMaxMs: 120_000, clock: () => now },
    merged: new Map(prs.map(pr => [pr, landing])), landedHead: () => landing,
    prMeta: pr => { active = pr; return { head: landing, files: ['src/part.ts'], title: cell, body: `칸: ${cell}` }; },
    cells: [{ id: cell }],
    receipt: pr => { active = pr; receiptReads.push(pr); return { pr, head: landing, measuredOn, servers: ['a', 'b'], tests: [], scenes: [], dir: root, focusedFiles: 1, focused: { exit: 0 } }; },
    mainReceiptGit: (args, opts) => {
      reads.push(active); timeouts.push(opts?.timeoutMs ?? -1);
      const result = git(args, opts);
      if (active === 1528) now = 60_001; // SC-1527 point 8: the shared 60-second deadline, inside PR 2's first read.
      return result;
    },
    security: pr => { security.push(pr); if (pr === 1527) now = 59_500; return []; },
    securityPostLand: () => true,
  };
  const facts = collectPrFacts(prs, deps);
  check('first proof completes', true, !!facts.get(1527)?.mainReceiptProof);
  check('second proof is refused at the shared deadline', { accepted: false, reason: 'main-receipt-budget' }, facts.get(1528)?.mainReceiptCheck);
  check('third waits without a git read', false, reads.includes(1529));
  check('third wait reason', { accepted: false, reason: 'main-receipt-budget' }, facts.get(1529)?.mainReceiptCheck);
  check('other facts continue for every PR', prs, security);
  check('no facts dropped', prs, [...facts.keys()]);
  check('remaining shared time caps the second subprocess', 500, timeouts[reads.indexOf(1528)]);
  check('judge reports the next-tick reason', true, judgeCell({ id: cell, status: 'yellow', evidence: 'PR #1529' }, facts).why.includes('main-receipt-budget'));
  // A new pass has a new deadline, so the deferred tail is readable on the next tick.
  active = 1529; receiptReads.length = 0;
  const next = collectPrFacts(prs, { ...deps, mainReceiptBudget: mainReceiptBudget(() => now), security: () => [] });
  check('next tick completes the deferred proof', true, !!next.get(1529)?.mainReceiptProof);
  check('deferred proofs go first on the next budgeted pass', [1528, 1529], receiptReads.slice(0, 2));
  now = 0; reads.length = 0; security.length = 0;
  const local = join(root, 'local'); mkdirSync(local);
  const metaFile = join(local, 'pr-meta.json');
  writeFileSync(metaFile, JSON.stringify(Object.fromEntries(prs.map(pr => [pr, { head: landing, files: ['src/part.ts'], title: cell, body: `칸: ${cell}` }]))));
  const cache = signingCache(local, () => undefined, () => {}, { epoch: () => 'scene', file: join(local, 'sign-cache.json') });
  const sources = { ...deps, cacheDir: local };
  const firstPass = collectLocalFacts({ repo: root, metaFile, budgetMs: 120_000, restMax: 0, now: () => now, chunk: 1,
    open: () => ({ cache, sources }), store: { withLock: (_key, fn) => fn(), event: () => {} },
    mirror: () => ({ main: () => measuredOn, head: () => landing, paths: () => ['src/part.ts'], ownChange: () => '+export const part = 1;', delta: () => null }),
  }, prs);
  check('a saved proof is read for this round, a deferred one is not', { done: [1527], unread: 2 }, { done: firstPass.completed, unread: firstPass.unread });
  check('both go behind the PRs not tried since', prs.map(String), Object.keys(JSON.parse(readFileSync(join(local, 'facts-tried.json'), 'utf8')) as object));
  check('a saved proof is still read again in the next round', 'active', cache.tier(1527, sources));
  check('local publisher shares one deadline across its lock chunks', false, reads.includes(1529));
  check('local publisher still reads other facts after receipt budget', prs, security);
  check('local publisher keeps the deferred reason and other facts', { accepted: false, reason: 'main-receipt-budget' }, cache.cached(1529, sources)?.mainReceiptCheck);
  check('local publisher refreshes deferred facts next tick', 'active', cache.tier(1529, sources));
  const reopened = signingCache(local, () => undefined, () => {}, { epoch: () => 'scene', file: join(local, 'sign-cache.json') });
  check('deferred reason survives publication to the next process', { accepted: false, reason: 'main-receipt-budget' }, reopened.cached(1529, sources)?.mainReceiptCheck);
  reads.length = 0;
  collectLocalFacts({ repo: root, metaFile, budgetMs: 120_000, restMax: 0, now: () => now, chunk: 1,
    open: () => ({ cache: reopened, sources }), store: { withLock: (_key, fn) => fn(), event: () => {} },
    mirror: () => ({ main: () => measuredOn, head: () => landing, paths: () => ['src/part.ts'], ownChange: () => '+export const part = 1;', delta: () => null }),
  }, [1529]);
  check('next local pass rereads the deferred PR', true, reads.includes(1529));
  check('next local pass publishes a complete proof', { accepted: true, reason: 'accepted' }, reopened.cached(1529, sources)?.mainReceiptCheck);
  return failures;
}
