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
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

async function measure(root: string, capacity: number): Promise<string[]> {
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
  const unmerged = Array.from({ length: 24 }, (_, i) => 50001 + i);
  const all = [...ready, ...other];
  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], { input: all.map(pr => `update refs/pull/${pr}/head ${head}\n`).join('') });
  const metaFile = join(home, 'pr-meta.json');
  writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head, files: ['src/change.ts'], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` }]))));
  for (const pr of ready) writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, headCommit: head, verdict: 'pass', coreClear: true, mustFix: [], findings: [] }) + '\n');
  const cell = (id: string, prs: number[]): CellIn => ({ id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: prs.map(pr => `#${pr}`).join('\n'), doneCriterion: 'done', updatedAt: '2026-12-10T00:00:00.000Z', updatedBy: 'SIM-H-01' });
  const cells = [...other.map(pr => cell(`OTHER-${pr}`, [pr])), ...ready.map((pr, i) => cell(`READY-${pr}`, [pr, unmerged[i]!])), cell('SHARED', [ready[0]!, ready[1]!])];
  let clock = 0, opens = 0;
  const open = () => {
    if (++opens > 1) clock = 1;
    const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
    const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: () => null, mergedHead: pr => all.includes(pr) ? head : null,
      prMeta: () => { throw new Error('tick must not read metadata'); }, cells: cells.map(c => ({ id: c.id })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
      receipt: (pr, h) => all.includes(pr) ? { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/change.ts'] } : null };
    return { cache, sources };
  };
  const store = fileDeskStore(join(root, 'desk')), pending = new Set<number>(), { sources } = open();
  clock = 0; opens = 0;
  let requests: readonly number[] = [];
  const batch = () => ({ store, open, metaFile, repo: origin, budgetMs: 1, restMax: 0, chunk: capacity, mirror: (prs: number[]) => judgeMirror(origin, prs, origin), now: () => clock });
  const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(all), sign: () => { throw new Error('nothing can be signed without facts'); },
    readCell: id => cells.find(c => c.id === id) ?? null, freshFacts: () => new Map(), pendingFacts: pr => pending.has(pr),
    enqueueFacts: orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources, batch, handOff: jobs => { requests = [...jobs]; return collectLocalFacts(batch(), jobs); } }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
  const view: ButlerView = { now: new Date('2026-12-22T09:29:00.000Z'), version: '0.4.24', cells: [], factsWaiting: cells, prFacts: new Map(), holds: [], blocks: [], hands: [] };
  const tick = await runTick(view, ports);
  const after = open(), read = all.filter(pr => after.cache.tier(pr, after.sources) === 'reuse');
  const once = all.every(pr => requests.filter(n => n === pr).length === 1) && requests.length === all.length;
  const filled = ready.filter(pr => read.includes(pr)).length;
  const errors: string[] = [];
  if (filled !== 24 || !once) errors.push(`C1 expected 24 ready merged PRs read first and each of 360 requested once at capacity ${capacity}, observed ${filled} ready and ${requests.length} requests (unique ${new Set(requests).size})`);
  if (filled !== 24 || !once || read.length !== capacity || unmerged.some(pr => requests.includes(pr))) errors.push(`E1 expected ${capacity} reads including 24 ready, 360 unique merged requests and 0 unmerged requests, observed ${read.length} reads, ${filled} ready, ${requests.length} requests (${new Set(requests).size} unique) and ${unmerged.filter(pr => requests.includes(pr)).length} unmerged`);
  if (filled !== 24 || tick.factsMissDeferred !== cells.length) errors.push(`U1 expected 24 ready cells filled by the real tick among ${cells.length} waiting at capacity ${capacity}, observed ${filled} filled and ${tick.factsMissDeferred} waiting`);
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50835', title: 'A merged PR is not delayed by an unmerged reference',
  async run(ctx) {
    const errors: string[] = [];
    for (const capacity of [150, 340]) errors.push(...await measure(join(ctx.universeRoot, `corefix-50835-${capacity}`), capacity));
    ctx.recorder.event('corefix.50835', { errors });
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
