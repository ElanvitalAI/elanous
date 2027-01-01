// ENDED-BATCHES-LEAVE-THE-LEDGER: the batches of last week live beside the conductor's ledger, and every page that shows them still does.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCapsuleOutputKpi } from '../../../fed-state/capsule-output-kpi.js';
import { beforeFirstMove, endedRows } from '../../../kit/fleet-conductor/ended-batches.js';
import { loadFleetConductorPolicy, nodeReport, readLedger, saveLedger, type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readRunTable, writeRuns } from '../../../kit/run-table/index.js';
import { askedRowsOf } from '../../../self-dev/harness-ask-fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-29T12:00:00.000Z'), OLD = '2026-12-24T08:00:00.000Z', YOUNG = '2026-12-29T11:30:00.000Z';
const FEW = 40, MANY = 2_000, SHRINK = 5; // not-policy: how many batches of each age the scene has, and how much smaller the file must be

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-BATCHES-LEAVE-THE-LEDGER',
  title: 'Batches that ended days ago leave the ledger for a file beside it and are still found',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), file = join(dir, 'ledger.json');
      mkdirSync(dir, { recursive: true });
      const goals: Record<string, GoalRow> = {}, batches: Record<string, BatchRow> = {};
      const add = (n: number, at: string, status: GoalRow['status'], state: BatchRow['state']): void => {
        const id = `CELL-${n}`, batch = `fc-${at.replace(/[-:T]/g, '').slice(0, 12)}-1${n}`, ended = state !== 'placed';
        goals[id] = { id, version: '0.4.32', kind: 'implement', world: 'supervisors', priority: 'P1', title: id, done: 'it works', route: 'goal', why: status, status, attempts: 0, triedHosts: [], at, progressAt: at,
          ...(n % 2 ? { batch } : {}) } as GoalRow;
        batches[batch] = { id: batch, host: `spot-${n % 9}`, goals: [id], at, state, account: null, executionPath: n % 3 ? 'subagent' : 'mission', hostClass: 'spot', goalKinds: { [id]: 'implement' },
          ...(ended ? { finishedAt: at, outcomes: [{ goal: id, class: 'test-red', cause: 'test-red', reason: `test ${n} failed\n${'x'.repeat(300)}`, wallMin: 3, peakRssMb: 900, body: 'subagent' }] } : {}) } as BatchRow;
      };
      for (let n = 0; n < MANY; n++) add(n, OLD, n % 5 ? 'done' : 'failed', 'harvested');
      for (let n = MANY; n < MANY + FEW; n++) add(n, YOUNG, 'done', 'harvested');
      add(MANY + FEW + 1, YOUNG, 'placed', 'placed');
      add(MANY + FEW + 3, OLD, 'verified', 'harvested');   // it waits for its next try, and its last batch is an old one
      const initial = { goals, batches, pregates: {} } as unknown as Ledger, was = structuredClone(batches);
      writeFileSync(file, `${JSON.stringify(initial)}\n`); writeRuns(dir, initial, NOW);

      const policy = loadFleetConductorPolicy(), ports = { hosts: () => ['spot-1'], boards: () => [], boardList: () => [], resourceRoom: () => ({ slots: 2, reason: 'ok' }), endedBatches: async () => [],
        pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false } as unknown as ConductorPorts;
      const deps = (minutes: number): ConductorDeps => ({ dir, now: new Date(+NOW + minutes * 60_000), policy, ports, runId: `sim-ended-${minutes}` });
      const pages = (): unknown => { const table = readRunTable(ctx.universeRoot, NOW), report = nodeReport(deps(0));
        return { runs: table.runs, waits: table.waits, ended: table.ended, goals: report.goals, batches: report.batches, kpi: readCapsuleOutputKpi(ctx.universeRoot, Date.parse(OLD) - 1000, +NOW),
          asked: [0, 3, MANY, MANY + FEW + 1].map(n => askedRowsOf(dir, `ask-${n}`)) }; };
      const before = pages(), whole = readFileSync(file);

      saveLedger(deps(0), readLedger(deps(0)));
      const left = JSON.parse(readFileSync(file, 'utf8')) as Ledger;
      ctx.recorder.event('ledger-size', { before: whole.length, after: statSync(file).size, left: Object.keys(left.batches).length });
      assert.equal(Object.keys(left.batches).length, FEW + 2, 'the young ones, the running one and the one that a waiting goal names stay');
      assert.ok(JSON.stringify(left.batches).length * SHRINK < JSON.stringify(was).length);
      assert.deepEqual(readFileSync(beforeFirstMove(dir)), whole, 'one copy of the ledger as it was');

      // Nothing is lost, and nothing on the pages moved.
      const read = readLedger(deps(1));
      for (const [id, b] of Object.entries(was)) assert.deepEqual(read.batches[id], b, id);
      assert.equal(endedRows(dir).length, MANY);
      assert.deepEqual(pages(), before);

      // An old batch that is changed after all keeps its change.
      const late = readLedger(deps(2)), one = Object.keys(was)[0]!;
      late.batches[one]!.outcomes![0]!.told = true; saveLedger(deps(2), late);
      assert.equal(readLedger(deps(3)).batches[one]!.outcomes![0]!.told, true);
      assert.ok(Object.hasOwn((JSON.parse(readFileSync(file, 'utf8')) as Ledger).batches, one));

      // The policy can say no.
      const off = join(ctx.universeRoot, 'off'); mkdirSync(off, { recursive: true }); writeFileSync(join(off, 'ledger.json'), whole);
      const none: ConductorDeps = { ...deps(0), dir: off, policy: { ...policy, ledger: { endedBatchHours: 0 } } };
      saveLedger(none, readLedger(none));
      assert.equal(Object.keys((JSON.parse(readFileSync(join(off, 'ledger.json'), 'utf8')) as Ledger).batches).length, Object.keys(was).length);
      assert.ok(!existsSync(join(off, 'ended-batches')));

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), String(error)); }
  },
}];
