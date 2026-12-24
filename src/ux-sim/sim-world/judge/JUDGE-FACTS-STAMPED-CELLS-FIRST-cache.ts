import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { factsReadOrder, orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';

/** A real persisted cache and reader, with a local git remote standing in for the external repository. */
export async function measureEmptiedCache(root: string, cells: CellIn[], priority: number[]): Promise<string | null> {
  const origin = join(root, 'origin'), home = join(root, 'home');
  for (const dir of [origin, home, join(root, 'memory')]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(origin, 'src'), { recursive: true });
  writeFileSync(join(origin, 'src', 'change.ts'), 'change\n');
  git('add', 'src/change.ts'); git('commit', '-qm', 'change');
  const head = git('rev-parse', 'HEAD');
  const all = cells.filter(c => c.id !== 'shared').map(c => Number(c.evidence!.slice(1)));
  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], { input: all.map(pr => `update refs/pull/${pr}/head ${head}\n`).join('') });
  const metaFile = join(home, 'pr-meta.json'), cacheFile = join(home, 'sign-cache.json');
  writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head, files: ['src/change.ts'], title: `PR ${pr}`, body: '', headRef: `branch-${pr}` }]))));
  let opens = 0, clock = 0;
  const open = () => {
    if (++opens > 1) clock = 1;
    const cache = signingCache(home, () => undefined, () => {}, { file: cacheFile, epoch: () => 'rules', inactiveRefreshTicks: 100 });
    const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: () => null, mergedHead: () => head,
      prMeta: pr => ({ head, files: ['src/change.ts'], title: `PR ${pr}`, body: '', headRef: `branch-${pr}` }),
      receipt: () => null, security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }) };
    return { cache, sources };
  };
  const seed = open();
  collectPrFacts(priority, seed.sources);
  seed.cache.flush(true);
  const saved = JSON.parse(readFileSync(cacheFile, 'utf8')) as { rows: Record<string, unknown> };
  const before = Object.keys(saved.rows).length;
  if (before !== priority.length) return `U1 saved facts before clearing expected ${priority.length} persisted facts, observed ${before}`;
  saved.rows = {};
  writeFileSync(cacheFile, JSON.stringify(saved));
  const fresh = open();
  const active = all.filter(pr => fresh.cache.tier(pr, fresh.sources) === 'active');
  if (active.length !== all.length) return `U1 emptied saved facts expected ${all.length} active landed PRs, observed ${active.length}`;
  const baseline = factsReadOrder(cells, new Set(all), () => 0);
  for (const pr of priority) if (baseline.indexOf(pr) < 3000) return `U1 far behind line expected PR ${pr} after 3000 waiting PRs, observed position ${baseline.indexOf(pr)}`;
  const store = fileDeskStore(join(root, 'desk')), pending = new Set<number>();
  const batch = () => ({ store, open, metaFile, repo: origin, budgetMs: 1, restMax: 0, chunk: 3, mirror: (prs: number[]) => judgeMirror(origin, prs, origin), now: () => clock });
  const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(all), sign: () => { throw new Error('facts are not ready'); },
    readCell: id => cells.find(c => c.id === id) ?? null, freshFacts: () => new Map(), pendingFacts: pr => pending.has(pr),
    enqueueFacts: orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources: fresh.sources, batch }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
  const view: ButlerView = { now: new Date('2026-12-22T09:29:00Z'), version: '0.4.27', cells: [], factsWaiting: cells, prFacts: new Map(), holds: [], blocks: [], hands: [] };
  opens = 0; clock = 0;
  const tick = await runTick(view, ports);
  if (tick.factsMissDeferred !== cells.length) return `U1 landed PRs waiting expected ${cells.length} waiting cells, observed ${tick.factsMissDeferred}`;
  const after = open();
  for (const pr of priority) if (after.cache.tier(pr, after.sources) !== 'reuse') return `U1 stamped cell facts read expected PR ${pr} saved in first pass, observed ${after.cache.tier(pr, after.sources)}`;
  return null;
}
