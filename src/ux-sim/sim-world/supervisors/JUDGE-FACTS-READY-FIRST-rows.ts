import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { liveOrderedFactsRead, orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';

/** A real tick and local reader; only the external git repository and time are fixtures. */
export async function measureRows(root: string, capacity: number): Promise<string | null> {
  const origin = join(root, 'origin'), home = join(root, 'home');
  for (const dir of [origin, home, join(root, 'review-results'), join(root, 'memory')]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(origin, 'src'), { recursive: true }); writeFileSync(join(origin, 'src/change.ts'), 'change\n');
  git('add', 'src/change.ts'); git('commit', '-qm', 'change');
  const head = git('rev-parse', 'HEAD');
  const ready = Array.from({ length: 24 }, (_, i) => 10001 + i);
  const other = Array.from({ length: 336 }, (_, i) => 30001 + i);
  const all = [...ready, ...other];
  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], { input: all.map(pr => `update refs/pull/${pr}/head ${head}\n`).join('') });
  const metaFile = join(home, 'pr-meta.json');
  writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head, files: ['src/change.ts'], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` }]))));
  for (const pr of ready) writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, headCommit: head, verdict: 'pass', coreClear: true, mustFix: [], findings: [] }) + '\n');
  const cell = (id: string, prs: number[]): CellIn => ({ id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: prs.map(pr => `#${pr} merged`).join('\n'), doneCriterion: 'done', updatedAt: '2026-12-10T00:00:00.000Z', updatedBy: 'SIM-H-01' });
  // The same PR is mentioned in more than one waiting cell; it must still be requested just once.
  const cells = [...other.map(pr => cell(`OTHER-${pr}`, [pr])), ...ready.map(pr => cell(`READY-${pr}`, [pr])), cell('SHARED', [ready[0]!, ready[1]!])];
  let clock = 0, opens = 0;
  const open = () => {
    if (++opens > 1) clock = 1;
    const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
    const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: () => null, mergedHead: () => head,
      prMeta: () => { throw new Error('a tick never reads metadata itself'); }, cells: cells.map(c => ({ id: c.id })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
      receipt: (pr, h) => ready.includes(pr) ? { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/change.ts'] } : null };
    return { cache, sources };
  };
  const store = fileDeskStore(join(root, 'desk')), pending = new Set<number>(), { sources } = open();
  clock = 0; opens = 0;
  let requests: number[] | null = null;
  const batch = () => ({ store, open, metaFile, repo: origin, budgetMs: 1, restMax: 0, chunk: capacity, mirror: (prs: number[]) => judgeMirror(origin, prs, origin), now: () => clock });
  const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(all), sign: () => { throw new Error('nothing can be signed without facts'); },
    readCell: id => cells.find(c => c.id === id) ?? null, freshFacts: () => new Map(), pendingFacts: pr => pending.has(pr),
    enqueueFacts: orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources, batch,
      handOff: jobs => { requests = [...jobs]; return collectLocalFacts(batch(), jobs); } }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
  const view: ButlerView = { now: new Date('2026-12-22T09:29:00.000Z'), version: '0.4.24', cells: [], factsWaiting: cells, prFacts: new Map(), holds: [], blocks: [], hands: [] };
  const tick = await runTick(view, ports);
  const asked: number[] = requests ?? [];
  const count = (pr: number) => asked.filter(n => n === pr).length;
  // C1: the actual tick must request every PR exactly once, even when cells share PRs.
  const badC1 = all.find(pr => count(pr) !== 1);
  if (badC1 !== undefined || asked.length !== all.length) return `C1 expected each of ${all.length} PRs requested once, observed PR ${badC1} ${badC1 === undefined ? 'unknown' : count(badC1)} times and ${asked.length} requests`;
  // Inspect the hand-off order, not the cache's unordered set of published facts.
  // Both PRs of SHARED are ready too; no non-ready job may precede any of them.
  const readySet = new Set(ready);
  const firstOther = asked.findIndex(pr => !readySet.has(pr));
  const lastReady = asked.reduce((last, pr, i) => readySet.has(pr) ? i : last, -1);
  if (firstOther !== -1 && firstOther < lastReady)
    return `C1 expected every ready PR before any other PR; observed other PR ${asked[firstOther]} at ${firstOther} before ready PR ${asked[lastReady]} at ${lastReady}`;
  const after = open(), read = all.filter(pr => after.cache.tier(pr, after.sources) === 'reuse');
  const missingC1 = ready.slice(0, 2).find(pr => !read.includes(pr));
  if (missingC1 !== undefined) return `C1 expected ready PR ${missingC1} read first, observed it unread in ${read.length} reads`;
  // U1: each of the 24 distinct ready cells has its own PR fact in the real cache after one tick.
  const unfilled = ready.filter(pr => !read.includes(pr));
  if (tick.factsMissDeferred !== cells.length || unfilled.length) return `U1 expected 24 ready cells filled in one tick with ${cells.length} waiting, observed ${24 - unfilled.length} filled and ${tick.factsMissDeferred} waiting`;
  // E1: both bounded examples request all PRs once and actually read exactly their capacity.
  const badE1 = all.find(pr => count(pr) !== 1);
  if (badE1 !== undefined || asked.length !== all.length || read.length !== capacity || capacity >= all.length || ready.some(pr => !read.includes(pr))) return `E1 expected ${capacity} of ${all.length} reads with ready PRs first and every PR requested once, observed ${read.length} reads, ${asked.length} requests, PR ${badE1 ?? 'none'} count ${badE1 === undefined ? 1 : count(badE1)}`;
  // Exercise the production-wired entry separately; the existing tick above keeps its own input.
  let liveJobs: readonly number[] = [];
  liveOrderedFactsRead({ cells, pending: new Set(), due: new Set(), stateRoot: root, sources, batch,
    handOff: jobs => { liveJobs = [...jobs]; } })(new Set(all));
  const prefix = liveJobs.slice(0, capacity);
  const missingLive = ready.filter(pr => !prefix.includes(pr));
  if (missingLive.length || liveJobs.length !== all.length || new Set(liveJobs).size !== all.length)
    return `live entry expected all 24 ready PRs in first ${capacity} and ${all.length} unique requests; observed ${24 - missingLive.length} ready, ${liveJobs.length} requests, ${new Set(liveJobs).size} unique`;
  return null;
}
