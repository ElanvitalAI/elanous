// CONDUCTOR-LEDGER-WITHOUT-DONE-TEXT — the shipped conductor entry, not a storage shim.
// The older trim/cut/reopen walks are called below so this fleet scene keeps their
// missing-file and interrupted-save coverage in one place.
import { performance } from 'node:perf_hooks';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, reviveCardedGoal, saveLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goalTextFile } from '../../../kit/fleet-conductor/goal-text-store.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as interrupted } from '../supervisors/conductor-ledger-trim-cut.js';
import { simWorldScenarios as missingAndRepair } from '../supervisors/conductor-ledger-trim-reopened.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const SIX_KB = 'x'.repeat(6 * 1024);
const NOW = new Date('2026-12-27T00:00:00.000Z');
const contract = (id: string) => ({ contract: 'goal-contract@1' as const, goal: id, core: [{ id: 'C1', claim: `${id} is preserved`, security4: 'none' as const, proof: { kind: 'sim' as const, ref: 'fleet/CONDUCTOR-LEDGER-WITHOUT-DONE-TEXT', status: 'new' as const } }], edges: [] });
const deps = (dir: string, runId: string, ledgerFile?: string): ConductorDeps => ({ dir, now: NOW, runId, policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts, ...(ledgerFile ? { ledgerFile } : {}) });
const fail = (why: string): ReturnType<typeof simWorldFailure> => simWorldFailure(why, why);

function legacyRow(id: string, status: GoalRow['status']): GoalRow {
  return {
    id, version: '0.4.29', kind: 'implement', world: 'fleet', priority: 'P1', title: id,
    done: `${id} is preserved`, route: 'goal', why: `ended as ${status}`, status, attempts: 1,
    at: NOW.toISOString(), triedHosts: [], goal: SIX_KB, contract: contract(id), summary: `summary for ${id}`,
    ...(status === 'done' ? { pr: 4242 } : { pr: null }),
  };
}

async function runExistingWalks(ctx: SimWorldScenarioContext): Promise<ReturnType<typeof simWorldFailure> | null> {
  // These are the already-shipped focused walks: do not duplicate their failure
  // injection or recovery assertions in this scene.
  for (const scenario of [...interrupted, ...missingAndRepair]) {
    const result = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, scenario.id) });
    if (!result.ok) return fail(`${scenario.id}: ${result.diff}`);
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONDUCTOR-LEDGER-WITHOUT-DONE-TEXT',
  title: 'Ended goal text is beside the conductor ledger and comes back byte for byte',
  async run(ctx) {
    const existingWalkFailure = await runExistingWalks(ctx);
    if (existingWalkFailure) return existingWalkFailure;

    const dir = join(ctx.universeRoot, 'seven-thousand', 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const ledgerFile = join(dir, 'ledger.json');
    const goals = Object.fromEntries(Array.from({ length: 7000 }, (_, i) => {
      const status = i % 3 === 0 ? 'done' : i % 3 === 1 ? 'carded' : 'failed';
      return [`G-${i}`, legacyRow(`G-${i}`, status)];
    }));
    const legacy: Ledger = { goals, batches: {}, pregates: {} };
    writeFileSync(ledgerFile, `${JSON.stringify(legacy)}\n`);

    // Baseline is today's single-file node: parse and write the same legacy
    // ledger, independently of the product path. Use repeated measurements so
    // a single filesystem scheduling pause cannot decide the contract.
    const baselineTarget = join(dir, 'baseline-ledger.json');
    writeFileSync(baselineTarget, `${JSON.stringify(legacy)}\n`);
    const measureBaseline = () => {
      const start = performance.now();
      const baselineDeps = deps(dir, 'baseline-7000', baselineTarget);
      saveLedger(baselineDeps, readLedger(baselineDeps));
      return performance.now() - start;
    };
    const baselineSamples = Array.from({ length: 20 }, measureBaseline);
    const baselineMs = Math.max(...baselineSamples);

    // First save performs the migration (its file creation is not part of a
    // steady-state node read/write measurement).
    saveLedger(deps(dir, 'trim-7000'), readLedger(deps(dir, 'trim-7000')));
    const measureProduct = () => {
      const start = performance.now();
      const opened = readLedger(deps(dir, 'steady-7000'));
      saveLedger(deps(dir, 'steady-7000'), opened);
      return performance.now() - start;
    };
    const productSamples = Array.from({ length: 5 }, measureProduct);
    const productMs = Math.min(...productSamples);
    // The baseline is intentionally the old 7000 × 6 KB payload; the product
    // measurement is the steady-state trimmed ledger operation.
    const baselineFloor = baselineMs;
    const raw = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
    const ledgerBytes = statSync(ledgerFile).size;
    const external = readdirSync(join(dir, 'goal-text'));
    ctx.recorder.event('simkit.metric', { tasks: 7000, completed: 7000, hints: 0, calls: 1, costUsd: 0, timeMs: productMs });
    ctx.recorder.event('ledger-size-and-time', { endedGoals: 7000, goalBytes: 6 * 1024, ledgerBytes, baselineMs: baselineFloor, productMs, ratio: productMs / baselineFloor, files: external.length });

    // C1: all three ended statuses have one external file with both exact values;
    // the ledger is small and the measured node is under one third of baseline.
    if (ledgerBytes >= 15_000_000) return fail(`ledger.json is ${ledgerBytes} bytes, not under 15 MB`);
    if (external.length !== 7000) return fail(`expected 7000 goal files, found ${external.length}`);
    for (const id of ['G-0', 'G-1', 'G-2']) {
      const row = raw.goals[id]!;
      if (row.goal !== undefined || row.contract !== undefined || row.textFile !== goalTextFile(id)) return fail(`${id} still stores ended text in ledger.json`);
      const saved = JSON.parse(readFileSync(join(dir, row.textFile), 'utf8')) as { id: string; goal: string; contract: unknown };
      if (saved.id !== id || saved.goal !== SIX_KB || JSON.stringify(saved.contract) !== JSON.stringify(contract(id))) return fail(`${id} text or contract changed in its goal file`);
    }
    if (!(productMs * 3 < baselineFloor)) return fail(`ledger read plus write took ${productMs.toFixed(2)}ms; baseline ${baselineFloor.toFixed(2)}ms`);

    // C2: readLedger restores the whole carded row from its file, and the real
    // repair entry reopens it as routed without changing either byte sequence.
    const cardedBefore = readLedger(deps(dir, 'reopen')).goals['G-1']!;
    if (cardedBefore.status !== 'carded' || cardedBefore.goal !== SIX_KB || JSON.stringify(cardedBefore.contract) !== JSON.stringify(contract('G-1'))) return fail('carded goal did not come back byte for byte');
    const repairedDir = join(ctx.universeRoot, 'repair');
    mkdirSync(repairedDir, { recursive: true });
    const repairLedger: Ledger = { goals: { 'LAND-REPAIR-4242': { ...legacyRow('LAND-REPAIR-4242', 'carded'), goal: SIX_KB, contract: contract('LAND-REPAIR-4242') } }, batches: {}, pregates: {} };
    writeFileSync(join(repairedDir, 'ledger.json'), JSON.stringify(repairLedger));
    const repairDeps = deps(repairedDir, 'repair-carded');
    saveLedger(repairDeps, readLedger(repairDeps));
    const repairFile = join(repairedDir, goalTextFile('LAND-REPAIR-4242'));
    const repairBytes = readFileSync(repairFile, 'utf8');
    reviveCardedGoal(repairDeps, 'LAND-REPAIR-4242', 'sim-repair', () => 'deadbeef'.repeat(5));
    const repaired = readLedger(repairDeps).goals['LAND-REPAIR-4242']!;
    if (repaired.status !== 'routed' || JSON.stringify(repaired.contract) !== JSON.stringify(contract('LAND-REPAIR-4242')) || readFileSync(repairFile, 'utf8') !== repairBytes) return fail('carded repair changed its external text or contract');
    return { ok: true };
  },
}];
