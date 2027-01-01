import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';
import { measureRows } from './JUDGE-FACTS-READY-FIRST-rows.js';
import { measureLiveEntry } from './JUDGE-FACTS-READY-FIRST-live.js';

/** 출처: 12-22 18:29 KST — 527 cells waited for PR facts, the newest PR numbers were read first, and cells that lacked only their
 *  facts were old. Here a real tick finds 34 unread PRs and its read stops after the first chunk of 15: the old cell that lacks only
 *  its facts (two PRs) must be complete in it, and the eight cells with one finished PR of two must not pass for ready. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-READY-FIRST', title: 'A judge tick reads the PRs of cells that lack only their facts first',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'facts-order'), origin = join(root, 'origin'), home = join(root, 'home');
    mkdirSync(origin, { recursive: true }); mkdirSync(join(root, 'review-results'), { recursive: true }); mkdirSync(join(root, 'memory'), { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const file = 'src/change.ts';
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
    const base = git('rev-parse', 'HEAD');
    const ready = [40001, 40777], half = Array.from({ length: 16 }, (_, i) => 41000 + i), newer = Array.from({ length: 16 }, (_, i) => 49000 + i + ctx.seed), all = [...ready, ...half, ...newer];
    const heads = new Map<number, string>();
    for (const pr of all) {
      git('checkout', '-q', '--detach', base);
      mkdirSync(dirname(join(origin, file)), { recursive: true }); writeFileSync(join(origin, file), `change ${pr}`);
      git('add', file); git('commit', '-qm', `change ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD')); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    const metaFile = join(home, 'pr-meta.json');
    writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head: heads.get(pr), files: [file], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` }]))));
    const finished = new Set([...ready, ...half.filter(pr => pr % 2 === 0)]);
    for (const pr of finished) writeFileSync(join(root, 'review-results', `pr-${pr}-${heads.get(pr)!.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, headCommit: heads.get(pr), verdict: 'pass', coreClear: true, mustFix: [], findings: [] }) + '\n');

    const cell = (id: string, prs: number[], day: number): CellIn => ({ id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: prs.map(pr => `#${pr} merged`).join('\n'),
      doneCriterion: 'done', updatedAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`, updatedBy: 'SIM-H-01' });
    const cells = [...newer.map(pr => cell(`NEW-${pr}`, [pr], 20)), ...half.filter(pr => pr % 2 === 0).map(pr => cell(`HALF-${pr}`, [pr, pr + 1], 5)), cell('READY', ready, 10)];
    let clock = 0, opens = 0;
    const open = () => {
      if (++opens > 1) clock = 1; // the first call lists the PRs, the second publishes a chunk; then the time is up
      const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
      const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: () => null, mergedHead: pr => heads.get(pr) ?? null,
        prMeta: () => { throw new Error('a tick never reads metadata itself'); }, cells: cells.map(c => ({ id: c.id })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
        receipt: (pr, head) => (finished.has(pr) ? { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [file] } : null) };
      return { cache, sources };
    };
    const pending = new Set<number>(), store = fileDeskStore(join(root, 'desk')), { sources } = open();
    opens = 0; clock = 0;
    const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(all), sign: () => { throw new Error('nothing can be signed without facts'); },
      readCell: id => cells.find(c => c.id === id) ?? null, freshFacts: () => new Map(), pendingFacts: pr => pending.has(pr),
      enqueueFacts: orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources,
        batch: () => ({ store, open, metaFile, repo: origin, budgetMs: 1, restMax: 0, mirror: prs => judgeMirror(origin, prs, origin), now: () => clock }) }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const view: ButlerView = { now: new Date('2026-12-22T09:29:00.000Z'), version: '0.4.24', cells: [], factsWaiting: cells, prFacts: new Map(), holds: [], blocks: [], hands: [] };
    const tick = await runTick(view, ports), after = open(), read = all.filter(pr => after.cache.tier(pr, after.sources) === 'reuse');
    const newestFirst = [...all].sort((a, b) => b - a).slice(0, read.length);
    ctx.recorder.event('judge.facts.order', { waiting: tick.factsMissDeferred, read, newestFirst });
    if (tick.factsMissDeferred !== cells.length || !read.length || read.length >= all.length) return { ok: false, diff: `the pass was not bounded: waiting ${tick.factsMissDeferred}, read ${read.length}` };
    if (!ready.every(pr => read.includes(pr))) return { ok: false, diff: `the ready cell was not read in the first pass: ${read}` };
    if (newestFirst.some(pr => ready.includes(pr))) return { ok: false, diff: 'newest first would read the ready cell too' };
    for (const capacity of [150, 340]) {
      const diff = await measureRows(join(root, `rows-${capacity}`), capacity);
      if (diff) return { ok: false, diff };
    }
    const liveDiff = measureLiveEntry(join(root, 'live-entry'), ctx.seed);
    if (liveDiff) return { ok: false, diff: liveDiff };
    return { ok: true };
  },
}];
