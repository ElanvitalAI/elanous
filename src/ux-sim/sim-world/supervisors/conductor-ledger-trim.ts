import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCapsuleOutputKpi } from '../../../fed-state/capsule-output-kpi.js';
import {
  loadFleetConductorPolicy,
  nodeReport,
  readLedger,
  saveLedger,
  type BatchRow,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { readRunTable, writeRuns } from '../../../kit/run-table/index.js';
import { fleetHead } from '../../../land-graph/train/fleet-lands.js';
import { goalTextFile } from '../../../kit/fleet-conductor/goal-text-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const AT_RECENT = '2026-12-24T11:30:00.000Z';
const AT_OLD = '2026-12-20T08:00:00.000Z';
const BIG_PAD = 'x'.repeat(95_000);

function makeContract(id: string) {
  return {
    contract: 'goal-contract@1' as const,
    goal: id,
    core: [{ id: 'C1', claim: `${id} works`, security4: 'none' as const, proof: { kind: 'test' as const, ref: `src/${id}.test.ts`, status: 'new' as const } }],
    edges: [{ id: 'E1', case: `${id} edge`, expect: 'pinned' as const, proof: { kind: 'test' as const, ref: `src/${id}.test.ts`, status: 'new' as const } }],
  };
}

function makeGoal(id: string, status: GoalRow['status'], extra: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    version: '0.4.27',
    kind: id.startsWith('LAND-REPAIR-') ? 'land-repair' : 'implement',
    world: 'supervisors',
    priority: 'P1',
    title: `Title for ${id}`,
    done: `Done criterion for ${id}`,
    route: 'goal',
    why: `reason-${status}`,
    status,
    attempts: status === 'done' ? 1 : 2,
    at: AT_RECENT,
    progressAt: AT_RECENT,
    triedHosts: ['spot-1'],
    goal: `Goal prompt for ${id}\n${BIG_PAD}`,
    contract: makeContract(id),
    summary: `Answer summary for ${id}\n${BIG_PAD.slice(0, 5_000)}`,
    ...extra,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONDUCTOR-LEDGER-TRIM',
    title: 'The conductor ledger keeps the text of finished goals in their own files',
    async run(ctx) {
      try {
        const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const ledgerFile = join(dir, 'ledger.json');
        const policy = loadFleetConductorPolicy();

        const goals: Record<string, GoalRow> = {};
        const batches: Record<string, BatchRow> = {};
        for (let i = 0; i < 220; i++) {
          const id = `ENDED-${i}`;
          const status = i % 3 === 0 ? 'done' : i % 3 === 1 ? 'failed' : 'carded';
          const pr = status === 'done' ? 50000 + i : null;
          const bId = `batch-${id}`;
          goals[id] = makeGoal(id, status, {
            at: i < 10 ? AT_RECENT : AT_OLD,
            progressAt: i < 10 ? AT_RECENT : AT_OLD,
            pr,
            cls: status === 'done' ? undefined : 'test-red',
            batch: bId,
            ...(status === 'done' ? { ship: { host: 'spot-1', branch: `fleet/${id}`, tries: 1, pr: pr!, head: 'a'.repeat(40) } } : {}),
          });
          batches[bId] = {
            id: bId, host: 'spot-1', goals: [id], at: i < 10 ? AT_RECENT : AT_OLD, state: 'harvested',
            account: null, executionPath: 'subagent', finishedAt: i < 10 ? AT_RECENT : AT_OLD,
          };
        }

        // Open, waiting, and repair goals must stay whole
        goals['OPEN-ROUTED'] = makeGoal('OPEN-ROUTED', 'routed');
        goals['OPEN-VERIFIED'] = makeGoal('OPEN-VERIFIED', 'verified');
        goals['OPEN-PLACED'] = makeGoal('OPEN-PLACED', 'placed', { batch: 'batch-placed' });
        batches['batch-placed'] = { id: 'batch-placed', host: 'spot-1', goals: ['OPEN-PLACED'], at: AT_RECENT, state: 'placed', account: null, executionPath: 'subagent' };
        goals['LAND-REPAIR-9001'] = makeGoal('LAND-REPAIR-9001', 'verified', { pr: 9001 });

        const pregates: Ledger['pregates'] = {
          '50000': { pr: 50000, cell: 'ENDED-0', world: 'supervisors', version: '0.4.27', state: 'merged', tried: [], requeues: 0, at: AT_OLD, head: 'a'.repeat(40) },
        };

        const initial: Ledger = { goals, batches, pregates };
        writeFileSync(ledgerFile, `${JSON.stringify(initial, null, 1)}\n`);
        writeRuns(dir, initial, NOW);
        const beforeBytes = statSync(ledgerFile).size;
        assert.ok(beforeBytes > 15 * 1024 * 1024, `expected pre-trim ledger > 15 MB, got ${beforeBytes}`);

        const ports = {
          hosts: () => ['spot-1'],
          boards: () => [],
          boardList: () => [],
          resourceRoom: () => ({ slots: 2, reason: 'ok' }),
          endedBatches: async () => [],
          pregatePoll: () => null,
          prView: () => null,
          prReady: () => false,
          mail: () => false,
        } as unknown as ConductorPorts;
        const deps: ConductorDeps = { dir, now: NOW, policy, ports, runId: 'sim-trim-1' };

        const beforeReport = nodeReport({ ...deps, runId: 'sim-before' });
        // Restore untrimmed ledger after nodeReport? nodeReport doesn't call saveLedger, so beforeBytes is intact!
        const beforeRuns = readRunTable(ctx.universeRoot, NOW);
        const beforeKpi = readCapsuleOutputKpi(ctx.universeRoot, Date.parse(AT_OLD) - 1000, NOW.getTime());
        const beforeFleetHead = fleetHead(ctx.universeRoot, 50000, 'a'.repeat(40));

        // Drive real saveLedger path
        saveLedger(deps, readLedger(deps));

        const afterBytes = statSync(ledgerFile).size;
        ctx.recorder.event('ledger-trim-size', { beforeBytes, afterBytes });
        assert.ok(afterBytes < 15 * 1024 * 1024, `expected trimmed ledger < 15 MB, got ${afterBytes}`);

        const rawAfter = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
        // Ended un-awaited goals have textFile and no inline long text, while counts/reasons/times stay
        const ended0 = rawAfter.goals['ENDED-0']!;
        assert.equal(ended0.status, 'done');
        assert.equal(ended0.why, 'reason-done');
        assert.equal(ended0.attempts, 1);
        assert.equal(ended0.textFile, goalTextFile('ENDED-0'));
        assert.equal(ended0.goal, undefined);
        assert.equal(ended0.contract, undefined);
        assert.equal(ended0.summary, goals['ENDED-0']!.summary);
        const ext0 = JSON.parse(readFileSync(join(dir, ended0.textFile!), 'utf8')) as Record<string, unknown>;
        assert.equal(ext0.goal, goals['ENDED-0']!.goal);
        assert.deepEqual(ext0.contract, goals['ENDED-0']!.contract);

        // Open, waiting and repair goals stay whole
        for (const wholeId of [
          'OPEN-ROUTED', 'OPEN-VERIFIED', 'OPEN-PLACED', 'LAND-REPAIR-9001',
        ]) {
          const row = rawAfter.goals[wholeId]!;
          assert.equal(row.textFile, undefined, `${wholeId} must stay whole`);
          assert.equal(row.goal, goals[wholeId]!.goal, `${wholeId} goal must remain inline`);
          assert.deepEqual(row.contract, goals[wholeId]!.contract, `${wholeId} contract must remain inline`);
        }

        // Pages and counts remain unchanged
        const afterReport = nodeReport({ ...deps, runId: 'sim-after' });
        assert.deepEqual(afterReport.goals, beforeReport.goals);
        assert.deepEqual(afterReport.batches, beforeReport.batches);
        assert.deepEqual(afterReport.pregates, beforeReport.pregates);

        const afterRuns = readRunTable(ctx.universeRoot, NOW);
        assert.deepEqual(afterRuns.runs, beforeRuns.runs);
        assert.deepEqual(afterRuns.waits, beforeRuns.waits);
        assert.deepEqual(afterRuns.ended, beforeRuns.ended);

        const afterKpi = readCapsuleOutputKpi(ctx.universeRoot, Date.parse(AT_OLD) - 1000, NOW.getTime());
        assert.deepEqual(afterKpi, beforeKpi);
        assert.equal(fleetHead(ctx.universeRoot, 50000, 'a'.repeat(40)), beforeFleetHead);

        // Whoever reads the ledger through the conductor sees every goal as it was
        for (const [id, g] of Object.entries(readLedger(deps).goals)) {
          assert.equal(g.goal, goals[id]!.goal);
          assert.deepEqual(g.contract, goals[id]!.contract);
        }

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
