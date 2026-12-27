import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { sealRecord } from '../../../kit/undo-records/seal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measureRows } from './JUDGE-FACTS-READY-FIRST-rows.js';

async function measurePromiseKept(root: string, capacity: number, seed: number): Promise<string[]> {
  const origin = join(root, 'origin'), home = join(root, 'home');
  for (const dir of [origin, home, join(root, 'review-results'), join(root, 'memory'), join(root, 'undo-records')]) {
    mkdirSync(dir, { recursive: true });
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('remote', 'add', 'origin', origin);
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(origin, 'src'), { recursive: true });
  writeFileSync(join(origin, 'src/change.ts'), 'change\n');
  git('add', 'src/change.ts');
  git('commit', '-qm', 'change');
  const head = git('rev-parse', 'HEAD');

  const offset = seed * 1000;
  const ready = Array.from({ length: 24 }, (_, i) => 10001 + offset + i);
  const stamped = Array.from({ length: 140 }, (_, i) => 20001 + offset + i);
  const refresh = Array.from({ length: 20 }, (_, i) => 30001 + offset + i);
  const other = Array.from({ length: 176 }, (_, i) => 40001 + offset + i);
  const all = [...ready, ...stamped, ...refresh, ...other];

  execFileSync('git', ['-C', origin, 'update-ref', '--stdin'], {
    input: all.map(pr => `update refs/pull/${pr}/head ${head}\n`).join(''),
  });

  const metaFile = join(home, 'pr-meta.json');
  writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [
    pr,
    {
      head,
      files: ['src/change.ts'],
      title: `C-${pr}`,
      body: refresh.includes(pr) ? '칸: UNRELATED' : `칸: C-${pr}`,
      headRef: `b${pr}`,
      textReadAt: refresh.includes(pr) ? 0 : 1_000_000_000,
    },
  ]))));

  // Previous attempt timestamps on ready PRs must not demote them behind untried less-ready PRs.
  writeFileSync(join(home, 'facts-tried.json'), JSON.stringify(Object.fromEntries(ready.map(pr => [pr, 1_000_000]))));

  for (const pr of ready) {
    writeFileSync(
      join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`),
      JSON.stringify({ reviewed: true, headCommit: head, verdict: 'pass', coreClear: true, mustFix: [], findings: [] }) + '\n',
    );
  }

  const proof = { kind: 'sim', ref: 'supervisors/PROMISE-KEPT-JUDGE-FACTS-READY-FIRST', status: 'exists' } as const;
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: 'core', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'edge', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'universe', proof }],
  };
  const cell = (id: string, prs: number[], day: number): CellIn => ({
    id,
    title: id,
    status: 'yellow',
    owner: 'SIM-H-01',
    evidence: prs.map(pr => `#${pr} merged`).join('\n'),
    doneCriterion: 'done',
    updatedAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    updatedBy: 'SIM-H-01',
    contract,
  });

  // Less-ready cells have earlier updatedAt, stamped status, or refresh due; ready cells have newer updatedAt and prior attempts.
  const cells: CellIn[] = [
    ...stamped.map(pr => cell(`STAMPED-${pr}`, [pr], 1)),
    ...refresh.map(pr => cell(`REFRESH-${pr}`, [pr], 2)),
    ...other.map(pr => cell(`OTHER-${pr}`, [pr], 3)),
    ...ready.map(pr => cell(`READY-${pr}`, [pr], 20)),
    cell('SHARED', [ready[0]!, ready[1]!], 21),
  ];

  // Stamp all less-ready `stamped` cells with sealed red undo records.
  const records: Measurement[] = stamped.flatMap(pr =>
    ['C1', 'E1', 'U1'].map(row => ({
      cell: `STAMPED-${pr}`,
      row,
      part: 'part',
      rowHash: '',
      scene: '',
      sceneFiles: {},
      productFiles: {},
      commit: '',
      patch: '',
      firstRedLine: '',
      greenSeeds: [],
      without: 'red' as const,
      server: '',
      time: '',
    })),
  );
  writeFileSync(join(root, 'undo-records', 'records.jsonl'), records.map(r => JSON.stringify(sealRecord(root, r))).join('\n') + '\n');

  let clock = 1_000_000_000, opens = 0;
  const open = () => {
    if (++opens > 2) clock = 1_000_000_001;
    const cache = signingCache(home, () => undefined, () => {}, {
      file: join(home, 'sign-cache.json'),
      epoch: () => 'rules',
      scenes: () => new Map([[proof.ref, 'exists']]),
      inactiveRefreshTicks: 2,
    });
    const sources: CollectorDeps = {
      signingCache: cache,
      cacheDir: home,
      merged: new Map(all.map(pr => [pr, base])),
      landedHead: pr => (refresh.includes(pr) ? head : null),
      mergedHead: () => head,
      prMeta: () => { throw new Error('a tick never reads metadata itself'); },
      cells: cells.map(c => ({ id: c.id, status: c.status, evidence: c.evidence })),
      security: () => [],
      contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
      receipt: (pr, h) => ready.includes(pr)
        ? { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/change.ts'] }
        : null,
    };
    return { cache, sources };
  };

  const store = fileDeskStore(join(root, 'desk')), pending = new Set<number>(), { sources } = open();
  clock = 1_000_000_000;
  opens = 0;
  let requests: number[] = [];
  const mirrored: number[] = [];
  const batch = () => ({
    store,
    open,
    metaFile,
    repo: origin,
    budgetMs: 1,
    restMax: 0,
    chunk: capacity,
    mirror: (prs: number[]) => { mirrored.push(...prs); return judgeMirror(origin, prs, origin); },
    now: () => clock,
  });
  const ports: ButlerPorts = {
    memory: fileMemory(join(root, 'memory')),
    merged: new Set(all),
    sign: () => { throw new Error('nothing can be signed without facts'); },
    readCell: id => cells.find(c => c.id === id) ?? null,
    freshFacts: () => new Map(),
    pendingFacts: pr => pending.has(pr),
    enqueueFacts: orderedFactsRead({
      cells,
      pending,
      due: new Set(),
      stateRoot: root,
      sources,
      batch,
      handOff: jobs => {
        requests = [...jobs];
        return collectLocalFacts(batch(), jobs);
      },
    }),
    expireHolds: () => [],
    post: () => null,
    answerHand: () => null,
    escalateHand: () => null,
  };
  const view: ButlerView = {
    now: new Date('2026-12-22T09:29:00.000Z'),
    version: '0.4.28',
    cells: [],
    factsWaiting: cells,
    prFacts: new Map(),
    holds: [],
    blocks: [],
    hands: [],
  };
  const tick = await runTick(view, ports);
  const after = open();
  const read = all.filter(pr => after.cache.tier(pr, after.sources) === 'reuse');
  const filled = ready.filter(pr => read.includes(pr)).length;
  const once = requests.length === 360 && new Set(requests).size === 360 && all.every(pr => requests.filter(n => n === pr).length === 1);
  const errors: string[] = [];

  const firstReads = mirrored.slice(0, ready.length);
  if (firstReads.length !== ready.length || new Set(firstReads).size !== ready.length || firstReads.some(pr => !ready.includes(pr))) {
    errors.push(`C1 expected the first ${ready.length} mirror reads to be exactly the ready PRs ${JSON.stringify(ready)}, observed ${JSON.stringify(firstReads)}`);
  }
  if (!once || filled !== 24 || read.length !== capacity) {
    errors.push(`C1 expected 24 ready PRs read first in ${capacity} reads and each of 360 PRs requested once, observed ${filled} ready in ${read.length} reads and ${requests.length} requests (${new Set(requests).size} unique)`);
  }
  if (filled !== 24 || tick.factsMissDeferred !== cells.length) {
    errors.push(`U1 expected 24 ready cells filled despite stamped/refresh/tried competition among ${cells.length} waiting, observed ${filled} filled and ${tick.factsMissDeferred} waiting`);
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-JUDGE-FACTS-READY-FIRST',
    title: 'Ready cells get PR facts before stamped, refreshed, and previously-tried less-ready cells',
    async run(ctx) {
      const errors: string[] = [];
      for (const capacity of [150, 340]) {
        errors.push(...await measurePromiseKept(join(ctx.universeRoot, `promise-kept-${capacity}`), capacity, ctx.seed));
        const e1Diff = await measureRows(join(ctx.universeRoot, `e1-rows-${capacity}`), capacity);
        if (e1Diff) errors.push(`E1(${capacity}): ${e1Diff}`);
      }
      ctx.recorder.event('promise.kept.judge.facts.ready.first', { seed: ctx.seed, errors });
      return errors.length ? simWorldFailure(errors.join('; ')) : { ok: true };
    },
  },
];
