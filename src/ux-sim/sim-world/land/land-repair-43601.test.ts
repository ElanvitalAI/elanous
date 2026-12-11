import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, tickLand, type Facts, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { runLandTrain, type LandReceipt, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';

test('merge conflict is refused and an old receipt cannot authorize the repaired head', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-'));
  try {
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const oldHead = 'old-head';
    const pr: PrInfo = { number: 43601, head: oldHead, base: 'main', draft: false, state: 'OPEN', title: 'synthetic', author: 'OP', files: [], headRef: 'synthetic', createdAt: '2026-12-01T00:00:00Z' };
    const receipt: Receipt = { dir: root, head: oldHead, host: 'synthetic', focused: ['synthetic.test.ts'], rawDir: '', focusedExit: 0, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } };
    const facts: Facts = { org: { path: org }, pr, receipt, olderReceiptHead: null, focused: 'unreadable', hold: null, security: [], landedBefore: false };
    expect(decide(facts)).toMatchObject({ action: 'refuse', cls: 'merge-conflict', why: 'pregate merge-main conflict (refresh needed)' });
    const next = { ...pr, head: 'repaired-head' };
    expect(decide({ ...facts, pr: next, olderReceiptHead: oldHead })).toMatchObject({ action: 'refuse', cls: 'stale-head' });
    const greenReceipt = { ...receipt, head: next.head, red: undefined };
    expect(decide({ ...facts, pr: next, receipt: greenReceipt, focused: { pass: 1, fail: 0 } })).toMatchObject({ action: 'land' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('land tick routes a merge conflict to the finisher without landing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-tick-'));
  try {
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr: PrInfo = { number: 43601, head: 'old-head', base: 'main', draft: false, state: 'OPEN', title: 'synthetic', author: 'OP', files: [], headRef: 'synthetic', createdAt: '2026-12-01T00:00:00Z' };
    const receipt: Receipt = { dir: root, head: pr.head, host: root, focused: [import.meta.path], rawDir: '', focusedExit: 0, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } };
    const refreshed: string[] = [];
    let landed = false;
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const deps: LandDeps = {
      now: () => new Date(), stateRoot: root, mode: 'live', slots: policy.intake.workers, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
      olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => { landed = true; return { rc: 1, text: 'external landing disabled' }; },
      post: () => {}, record: () => {},
      finisher: {
        launchPregate: () => ({ ok: false }), alive: () => false,
        refresh: p => { refreshed.push(p.head); return { result: 'merged', newHead: 'repaired-head' }; },
      },
    };
    const tick = await tickLand(deps);
    expect(tick.decisions[0]).toMatchObject({ action: 'refuse', cls: 'merge-conflict', next: { owner: 'land-graph', action: 'finisher refresh' } });
    expect(refreshed).toEqual([pr.head]);
    expect(landed).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('train graph executes configured shards and carries the car head in its batch receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-train-'));
  try {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const head = 'repaired-head';
    const car = { pr: 43601, head, files: ['src/land-graph/train/body.ts'], changedLines: 0, priorRefusals: 0, receipt: root };
    const events: Record<string, unknown>[] = [];
    const firstHost = join(root, 'first');
    const secondHost = join(root, 'second');
    const unmeasured = new Set<string>();
    let batch: LandReceipt | undefined;
    const ports: TrainPorts = {
      main: async () => 'main-head',
      build: async (_base, cars) => ({ commit: 'combined-tree', merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'red', detail: 'unexpected combined check' }),
      shards: {
        pool: async () => [{ host: firstHost, spot: false }, { host: secondHost, spot: false }],
        run: async kind => {
          if (!unmeasured.has(kind)) {
            unmeasured.add(kind);
            return { verdict: 'unmeasured', detail: 'transient' };
          }
          return { verdict: 'green', detail: 'measured' };
        },
      },
      land: async (_car, receipt) => { batch = receipt; return { landed: false, held: true, detail: 'external landing disabled' }; },
      now: () => Date.now(),
      ledger: event => events.push(event),
    };
    const result = await runLandTrain([car], ports, policy, { root });
    expect(result.status).toBe('done');
    expect(events.filter(event => event.event === 'train.shard-rehost').map(event => event.shard).sort()).toEqual([...policy.check.shards].sort());
    expect(batch?.prs[String(car.pr)]).toBe(head);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
