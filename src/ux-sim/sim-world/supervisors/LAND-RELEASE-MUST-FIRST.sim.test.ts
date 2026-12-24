import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { formatMustLandValue, parseMustLandValue, readMustLandList } from '../../../land-graph/train/must-land.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pickTrain, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-RELEASE-MUST-FIRST.js';

const REPO = join(import.meta.dir, '../../../..');

test('LAND-RELEASE-MUST-FIRST scene is green twice in the same folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-must-first-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'LAND-RELEASE-MUST-FIRST',
      seed: 1,
      engine: 'legacy',
      universeRoot: root,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a changed must-land list is reread on the next pick and retains order and parents', async () => {
  let lines: QueueLine[] = [
    { pr: 99, note: '' }, { pr: 20, note: 'p0' }, { pr: 11, note: 'stack-parent:#10' },
    { pr: 12, note: '' }, { pr: 10, note: '' },
  ];
  let must = [99];
  const landed = new Set<number>();
  const base = parseLandTrainPolicy(await Bun.file(join(REPO, 'graphs/policies/land-train.yaml')).text());
  const policy = { ...base, train: { ...base.train, minCars: must.length, maxCars: must.length } };
  const deps: ServeDeps = {
    queue: {
      read: () => lines,
      take: (prs) => { lines = lines.filter(q => !prs.includes(q.pr)); },
      requeue: (back) => { lines = [...back, ...lines]; },
    },
    mustLandList: () => must, landed: pr => landed.has(pr),
    resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `receipt-${pr}` })), skipped: [] }),
    runTrain: async () => { throw new Error('unused'); }, wait: async () => {}, ledger: () => {},
  };
  const pick = async () => {
    const prs = (await pickTrain(deps, policy, new Set(), new Set())).map(car => car.pr);
    prs.forEach(pr => landed.add(pr));
    return prs;
  };
  expect(await pick()).toEqual([99]);
  must = [12, 11];
  expect(await pick()).toEqual([12]);
  expect(await pick()).toEqual([10]);
  expect(await pick()).toEqual([11]);
  expect(await pick()).toEqual([20]);
});

test('must-land parse/format validates release and PR numbers and rejects malformed values', () => {
  expect(parseMustLandValue('')).toBeNull();
  expect(parseMustLandValue('0.4.25:102,101,102')).toEqual({ release: '0.4.25', prs: [102, 101] });
  expect(formatMustLandValue('0.4.25', [102, 101, 102])).toBe('0.4.25:102,101');
  for (const [release, prs] of [['', [1]], ['0.4 25', [1]], ['0.4.25:1', [2]], ['0.4.25', []], ['0.4.25', [0]]] as const) expect(() => formatMustLandValue(release, prs)).toThrow();
  expect(() => parseMustLandValue('no-colon')).toThrow();
  expect(() => parseMustLandValue('0.4.25:abc')).toThrow();
});

test('restart preserves must-land list and avoids duplicate boarding; concurrent writes serialize', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-must-restart-'));
  try {
    resetOpsValuesMemo();
    const run = async (args: string[]) => {
      const out: string[] = [];
      const land = new Command('land');
      registerLandTrainCommand(land, {
        paths: () => ({ stateRoot: root, ledgerFile: join(root, 'train.jsonl'), repo: REPO, seatState: root }) as never,
        print: (l) => { out.push(l); },
      });
      await land.parseAsync(['train', ...args], { from: 'user' });
      return out;
    };
    await Promise.all([
      run(['must', 'set', '--release', '0.4.25', '101', '102', '--by', 'OP', '--why', 'race-1']),
      run(['must', 'set', '--release', '0.4.25', '102', '101', '--by', 'OP', '--why', 'race-2']),
    ]);
    resetOpsValuesMemo();
    const list = readMustLandList(root, '0.4.25');
    expect(list?.prs).toHaveLength(2);

    // Simulate restart: #102 already landed (gone from queue), #101 remains -> #101 boards before P0 #201, #102 not boarded twice.
    await run(['must', 'set', '--release', '0.4.25', '102', '101', '--by', 'OP', '--why', 'restart']);
    resetOpsValuesMemo();
    let lines: QueueLine[] = [{ pr: 201, note: 'p0' }, { pr: 101, note: '' }];
    const policy = parseLandTrainPolicy(await Bun.file(join(REPO, 'graphs/policies/land-train.yaml')).text());
    const deps: ServeDeps = {
      queue: {
        read: () => lines,
        take: (prs) => { lines = lines.filter((q) => !prs.includes(q.pr)); },
        requeue: (back) => { lines = [...back, ...lines]; },
      },
      mustLandList: () => readMustLandList(root, '0.4.25')?.prs ?? null,
      resolve: async (prs) => ({
        cars: prs.map((pr): Car => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `r-${pr}` })),
        skipped: [],
      }),
      runTrain: async () => { throw new Error('unused'); },
      wait: async () => {},
      ledger: () => {},
    };
    const picked = await pickTrain(deps, policy, new Set(), new Set());
    expect(picked.map((c) => c.pr)).toEqual([101, 201]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
