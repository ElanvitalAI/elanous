// HEAL-FIX-OPEN-PR-GROWTH-2612230059 — the open-PR signal is visible, but one bad PR cannot stop the line.
// The scene uses the production train intake and land-graph wake writer. Only the queue, resolver,
// clock, and landing runner are fake outside devices.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { prInventory, parsePrInventoryPolicy, type InventoryPr } from '../../../kit/pr-aging/inventory.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import { serveQueue, type QueueLine, type QueueStore, type ServeDeps } from '../../../land-graph/train/queue.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = 'a'.repeat(40);
const HEAD_BAD = 'b'.repeat(40);
const HEAD_OK_1 = 'c'.repeat(40);
const HEAD_OK_2 = 'd'.repeat(40);
const BAD = 1001;
const REST = [2001, 2002] as const;
const NOW = Date.parse('2026-12-23T04:59:37.506Z');

const inventoryRows = (count: number): InventoryPr[] => Array.from({ length: count }, (_, i) => ({
  pr: i + 1, draft: false, headAt: { at: NOW - 60_000, source: 'updatedAt' }, createdAt: NOW - 60_000,
  redSteps: [], reviewFail: false, sameHeadRed: false,
} as unknown as InventoryPr));

function queueWorld(): { store: QueueStore; lines: () => QueueLine[]; takes: number[][] } {
  let current: QueueLine[] = [
    { pr: BAD, note: 'p0 head=bbbbbbbbbbbb' },
    { pr: REST[0], note: 'head=cccccccccccc' },
    { pr: REST[1], note: 'head=dddddddddddd' },
  ];
  const takes: number[][] = [];
  const store: QueueStore = {
    read: () => current.map(row => ({ ...row })),
    take: prs => { takes.push([...prs]); current = current.filter(row => !prs.includes(row.pr)); },
    requeue: rows => { current = [...rows.map(row => ({ ...row })), ...current]; },
  };
  return { store, lines: () => current, takes };
}

const car = (pr: number, head: string): Car => ({ pr, head, files: [`src/line/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `receipt-${pr}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-OPEN-PR-GROWTH-2612230059',
  title: 'Open PR growth stays visible while one failing PR expires and the rest of the line lands',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };

    // C1: replay the observed 1000 → 1033 signal and keep it observable as a literal measurement.
    const inventoryPolicy = parsePrInventoryPolicy(readFileSync('graphs/policies/pr-aging.yaml', 'utf8'));
    const before = prInventory(inventoryRows(1000), inventoryPolicy, NOW);
    const after = prInventory(inventoryRows(1033), inventoryPolicy, NOW);
    check('C1 growth signal', [before.open_pr_inventory, after.open_pr_inventory, after.open_pr_inventory - before.open_pr_inventory], [1000, 1033, 33]);

    // C1: the real land-graph ledger writer wakes landing-repair for the new failing PR head.
    const root = ctx.universeRoot;
    appendLedger(root, { at: new Date(NOW).toISOString(), pr: BAD, head: HEAD_BAD, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'the failing pull request conflicts with main' } as never);
    const wake = readRepairWake(root);
    check('C1 WATCH landing-repair wake', wake?.prs.map(row => [row.pr, row.head]), [[BAD, HEAD_BAD]]);

    // C1: production train intake parks only the failing PR. A timed regate hold is used so its expiry
    // is automatic; unrelated cars are admitted and landed before the held PR is retried.
    const world = queueWorld();
    const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
    const timedPolicy: LandTrainPolicy = { ...policy, intake: { ...policy.intake, holdBackoffSec: 1, idleSec: 1, workers: 1, window: 3, runDeadlineSec: 0, stallSec: 0 } };
    let now = NOW;
    let resolveCount = 0;
    const events: Record<string, unknown>[] = [];
    const landed: number[] = [];
    const deps: ServeDeps = {
      queue: world.store,
      now: () => now,
      wait: async ms => { now += Math.max(ms, 1_001); },
      resolve: async prs => {
        resolveCount++;
        if (resolveCount === 1) return {
          cars: [car(REST[0], HEAD_OK_1), car(REST[1], HEAD_OK_2)],
          skipped: [{ pr: BAD, why: 'pregate job failed on this head', hold: { head: HEAD_BAD } }],
        };
        return { cars: prs.filter(pr => pr === BAD).map(pr => car(pr, HEAD_BAD)), skipped: [] };
      },
      runTrain: async cars => {
        landed.push(...cars.map(row => row.pr));
        return {
          status: 'done', path: [], runId: undefined,
          landed: cars.map(row => ({ pr: row.pr, head: row.head, train: 1 })), refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [],
          adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} as TrainRunResult['kpis'],
        } satisfies TrainRunResult;
      },
      ledger: event => events.push(event),
      stop: () => landed.includes(BAD),
    };
    await serveQueue(deps, timedPolicy);

    const held = events.filter(row => row.event === 'train.parked' && row.pr === BAD);
    const unparked = events.filter(row => row.event === 'train.unpark' && row.pr === BAD);
    const holdUntil = typeof held[0]?.until === 'string' ? Date.parse(held[0].until) : NaN;
    check('C1 held identity', [...new Set(held.map(row => row.pr))], [BAD]);
    check('C1 automatic expiry', [Number.isFinite(holdUntil), unparked.length > 0, now > NOW], [true, true, true]);
    check('C1 unrelated work progresses', [REST.every(pr => landed.includes(pr)), landed.includes(BAD), world.lines().length], [true, true, 0]);
    check('C1 no manual release', world.takes.some(prs => prs.includes(BAD)), true);
    check('C1 no fleet-wide hold', events.some(row => row.event === 'train.composition-hold'), false);

    ctx.recorder.event('open-pr-growth.replay', {
      readings: [1000, 1033], delta: 33, failingPr: BAD, heldPrs: [...new Set(held.map(row => row.pr))],
      landed, automaticExpiry: holdUntil, watchWake: wake?.prs.map(row => row.pr) ?? [], manualRelease: false,
    });
    return failures.length ? { ok: false as const, reason: 'Open PR growth replay did not keep the line moving', diff: failures.join(' · ') } : { ok: true as const };
  },
}, {
  id: 'GOAL-LAND-REPAIR-57423-PROOF',
  title: 'PR #57423 merges origin/main, hardens readRepairWake in repair-lane.ts, keeps HEAL-FIX-OPEN-PR-GROWTH-2612230059 green, and clears proofOnly',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const worlds = resolve(import.meta.dir, '../../worlds');
    const pr = 57423;
    const oldHead = '8db0d830b6b40924686849e8c9bcdc8105b3e675';
    const repairedHead = '57423deadbeef'.padEnd(40, 'a');
    const cell = 'HEAL-FIX-OPEN-PR-GROWTH-2612230059';
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    const facts: ProofFacts = {
      ...policy.proofOnly!,
      kinds: policy.systemLands!.kinds,
      body: `칸: ${cell}`,
      names: [cell],
      cells: [{ id: cell, kind: 'code', owner: 'TC' }],
    };
    const oldPrFiles = [
      { path: 'src/ux-sim/sim-world/supervisors/heal-fix-open-pr-growth-2612230059.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/supervisors/heal-fix-open-pr-growth-2612230059.json', removed: '0' },
      { path: 'src/ux-sim/worlds/packs/supervisors/heal-fix-open-pr-growth-2612230059.yaml', removed: '0' },
    ];
    const repairedPrFiles = [
      ...oldPrFiles,
      { path: 'src/kit/smart-merge/repair-lane.ts', removed: '2' },
      { path: 'src/kit/smart-merge/repair-lane.test.ts', removed: '0' },
    ];

    // C1: old proof-only file set is refused; repaired file set with repair-lane.ts clears proofOnly without body edit.
    const refused = proofOnly(oldPrFiles, facts);
    const expectedRefusal = `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
    if (!refused || refused.cell !== cell || refused.reason !== expectedRefusal) {
      return simWorldFailure(JSON.stringify(refused), 'PR #57423 without product repair must be refused by proofOnly');
    }
    const cleared = proofOnly(repairedPrFiles, facts);
    if (cleared !== null) {
      return simWorldFailure(JSON.stringify(cleared), 'PR #57423 with src/kit/smart-merge/repair-lane.ts must pass proofOnly');
    }

    // E1: the merged head still passes supervisors/HEAL-FIX-OPEN-PR-GROWTH-2612230059.
    const proofRun = await runSimWorldPackInProcess({
      world: 'supervisors',
      seed: ctx.seed,
      engine: 'legacy',
      only: cell,
      runDir: join(ctx.universeRoot, 'proof-run'),
      packRoot: worlds,
      expectFile: join(worlds, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    if (proofRun.rows.length !== 1 || proofRun.rows[0]?.verdict !== 'pass') {
      return simWorldFailure(JSON.stringify(proofRun.rows), `supervisors/${cell} must pass on merged head`);
    }

    // U1: landOwned refuses the old proof-only head and lands the repaired head once on a green same-head receipt.
    let landCalls = 0;
    const oldLand = await landOwned(
      {
        ledger: () => {},
        systemSharePct: () => 100,
        unnamedKinds: () => [],
        landsLeft: () => 1,
        headVerdict: () => 'green',
        proofOnly: () => refused,
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr, head: oldHead } as never,
      { checks: 'fast', head: oldHead } as never,
    );
    const newLand = await landOwned(
      {
        ledger: () => {},
        systemSharePct: () => 100,
        unnamedKinds: () => [],
        landsLeft: () => 1,
        headVerdict: () => 'green',
        proofOnly: () => cleared,
        land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
      },
      { pr, head: repairedHead } as never,
      { checks: 'fast', head: repairedHead } as never,
    );
    if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
      return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only head and land repaired head once');
    }

    ctx.recorder.event('land-repair-57423', {
      pr,
      oldRefused: oldLand.detail,
      repairedLanded: newLand.landed,
      landCalls,
    });
    return { ok: true };
  },
}];
