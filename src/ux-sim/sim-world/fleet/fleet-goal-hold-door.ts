// FLEET-GOAL-HOLD-DOOR — Explicit goal hold door excludes held goals, reports reason/owner, rejects missing expiry, and auto-releases when condition or expiry is met
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addGoalHold,
  GOAL_HOLDS_FILE,
  loadFleetConductorPolicy,
  nodePlace,
  placeHolds,
  readLedger,
  type ConductorDeps,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-22T00:00:00.000Z');
const iso = (min: number) => new Date(AT + min * 60_000).toISOString();

function makeGoal(id: string, extra: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    title: id,
    done: 'done',
    version: '0.0.7',
    kind: 'implement',
    world: 'fleet',
    priority: 'P0',
    route: 'goal',
    why: '',
    status: 'verified',
    at: iso(0),
    attempts: 0,
    triedHosts: [],
    files: [`docs/${id}.md`],
    goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`,
    ...extra,
  } as unknown as GoalRow;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-GOAL-HOLD-DOOR',
    title: 'Explicit goal hold door excludes held goals, reports reason/owner, rejects missing expiry, and auto-releases when condition or expiry is met',
    async run(ctx) {
      try {
        const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const p = loadFleetConductorPolicy();
        const sent: string[] = [];
        let landedFix = false;
        let installedSha = '000000000000';

        const goals: Record<string, GoalRow> = {
          'CELL-UNRELATED': makeGoal('CELL-UNRELATED'),
          'CELL-HELD-BY-ID': makeGoal('CELL-HELD-BY-ID'),
          'CELL-HELD-BY-CLASS': makeGoal('CELL-HELD-BY-CLASS', { cls: 'environment' }),
          'CELL-HELD-BY-TIME': makeGoal('CELL-HELD-BY-TIME'),
          'CELL-HELD-BY-EXPIRY': makeGoal('CELL-HELD-BY-EXPIRY'),
        };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
        writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

        const d = {
          dir,
          runId: 'sim',
          now: new Date(AT),
          policy: {
            ...p,
            placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 },
            yield: { ...p.yield, explorationShare: 0, subagentShare: 0 },
          },
          ports: {
            hosts: () => ['sim-host'],
            preemptible: () => false,
            batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
            accountPin: () => ({ account: null, host: '', why: 'sim' }),
            prView: () => null,
            crossStatus: () => new Map(landedFix ? [['CELL-FIX-PREREQ', 'green']] : []),
            mainSubjectsRead: () => [],
            installedVersions: (_host: string) => ({
              good: null,
              current: { sha: installedSha, root: '/opt/elanous', home: '/opt' },
              other: null,
            }),
            launch: (_h: string, _b: string, rows: readonly { id: string }[]) => {
              sent.push(...rows.map(g => g.id));
              return { ok: true, detail: 'sim' };
            },
          },
        } as unknown as ConductorDeps;

        // 1. Holds without an expiry are rejected.
        const rejected = addGoalHold(d, {
          cell: 'CELL-UNRELATED',
          why: 'should be rejected',
          owner: 'TC',
          release: { kind: 'at', at: iso(10) },
          expiresAt: '',
        });
        assert.equal(rejected.ok, false, 'hold without expiry must be rejected');

        // Also verify a malformed hold written directly to goal-holds.json is rejected on tick.
        writeFileSync(join(dir, GOAL_HOLDS_FILE), JSON.stringify({
          holds: [{ id: 'bad-no-expiry', cell: 'CELL-UNRELATED', why: 'raw missing expiry', owner: 'TC', release: { kind: 'at', at: iso(10) } }],
        }));

        // 2. Register valid holds: by cell id (cell-landed), by failureClass (installed-commit), by time (at), and by expiry.
        const h1 = addGoalHold(d, {
          id: 'hold-cell-id',
          cell: 'CELL-HELD-BY-ID',
          why: 'waiting for CELL-FIX-PREREQ to land',
          owner: 'TRAIN-MANAGER',
          release: { kind: 'cell-landed', cell: 'CELL-FIX-PREREQ' },
          expiresAt: iso(120),
        });
        const h2 = addGoalHold(d, {
          id: 'hold-failure-class',
          failureClass: 'environment',
          why: 'waiting for missing dependency fix commit',
          owner: 'TC',
          release: { kind: 'installed-commit', sha: 'deadbeef1234' },
          expiresAt: iso(120),
        });
        const h3 = addGoalHold(d, {
          id: 'hold-time',
          cell: 'CELL-HELD-BY-TIME',
          why: 'scheduled maintenance window',
          owner: 'DSP',
          release: { kind: 'at', at: iso(20) },
          expiresAt: iso(120),
        });
        const h4 = addGoalHold(d, {
          id: 'hold-expiry',
          cell: 'CELL-HELD-BY-EXPIRY',
          why: 'temporary hold until expiry',
          owner: 'GUARDIAN',
          release: { kind: 'cell-landed', cell: 'NEVER-LANDS' },
          expiresAt: iso(30),
        });
        assert.equal(h1.ok && h2.ok && h3.ok && h4.ok, true, 'valid holds with expiry must be accepted');

        const tick = (min: number) => nodePlace({ ...d, now: new Date(AT + min * 60_000) });
        const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; holds?: ReturnType<typeof placeHolds> });

        // Tick 1 (min 1): only CELL-UNRELATED is placed; all 4 held goals remain verified; place-tick holds reports each reason and owner.
        tick(1);
        assert.deepEqual(sent, ['CELL-UNRELATED'], 'only unrelated goal is placed while holds are active');
        const tick1Holds = events().filter(e => e.kind === 'place-tick').at(-1)?.holds ?? [];
        ctx.recorder.event('tick1', { sent: [...sent], holds: tick1Holds });
        assert.deepEqual(
          tick1Holds.filter(h => h.code === 'goal-hold').map(h => [h.why, h.owner, h.goals]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          [
            ['scheduled maintenance window', 'DSP', 1],
            ['temporary hold until expiry', 'GUARDIAN', 1],
            ['waiting for CELL-FIX-PREREQ to land', 'TRAIN-MANAGER', 1],
            ['waiting for missing dependency fix commit', 'TC', 1],
          ],
          'place-tick holds reports reason and owner for every held goal',
        );
        assert.equal(readLedger(d).goals['CELL-HELD-BY-ID']!.status, 'verified');

        // Tick 2 (min 5): cell-landed condition met -> CELL-HELD-BY-ID returns and is placed.
        landedFix = true;
        tick(5);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID'], 'cell-landed hold releases on next tick');

        // Tick 3 (min 10): installed-commit condition met -> CELL-HELD-BY-CLASS returns and is placed.
        installedSha = 'deadbeef1234567890';
        tick(10);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS'], 'installed-commit hold releases on next tick');

        // Tick 4 (min 20): time release condition met -> CELL-HELD-BY-TIME returns and is placed.
        tick(20);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS', 'CELL-HELD-BY-TIME'], 'time hold releases on next tick');

        // Tick 5 (min 30): expiry met -> CELL-HELD-BY-EXPIRY returns and is placed.
        tick(30);
        assert.deepEqual(sent, ['CELL-UNRELATED', 'CELL-HELD-BY-ID', 'CELL-HELD-BY-CLASS', 'CELL-HELD-BY-TIME', 'CELL-HELD-BY-EXPIRY'], 'expired hold releases on next tick');

        ctx.recorder.event('simkit.metric', { tasks: 5, completed: sent.length, hints: 0, calls: 5, costUsd: 0, timeMs: 5 });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e), e instanceof Error ? e.message : String(e));
      }
    },
  },
];
