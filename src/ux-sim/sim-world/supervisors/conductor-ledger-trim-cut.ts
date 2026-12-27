import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  readLedger,
  saveLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { goalTextFile } from '../../../kit/fleet-conductor/goal-text-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONDUCTOR-LEDGER-TRIM-CUT',
    title: 'The process dies between the text file and the ledger write: nothing is lost',
    async run(ctx) {
      try {
        const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const ledgerFile = join(dir, 'ledger.json');
        const policy = loadFleetConductorPolicy();

        const g1: GoalRow = {
          id: 'DONE-1',
          version: '0.4.27',
          kind: 'implement',
          world: 'supervisors',
          priority: 'P1',
          title: 'Done 1',
          done: 'Done 1 works',
          route: 'goal',
          why: 'done',
          status: 'done',
          attempts: 1,
          at: '2026-12-24T11:00:00.000Z',
          triedHosts: [],
          pr: 101,
          goal: 'Prompt for DONE-1',
          summary: 'Answer for DONE-1',
          contract: { contract: 'goal-contract@1', goal: 'DONE-1', core: [{ id: 'C1', claim: 'ok', security4: 'none', proof: { kind: 'test', ref: 'a.test.ts', status: 'new' } }], edges: [] },
        };
        const g2: GoalRow = {
          ...g1,
          id: 'FAILED-2',
          title: 'Failed 2',
          done: 'Failed 2 works',
          why: 'failed',
          status: 'failed',
          pr: null,
          goal: 'Prompt for FAILED-2',
          summary: 'Answer for FAILED-2',
          contract: { contract: 'goal-contract@1', goal: 'FAILED-2', core: [{ id: 'C1', claim: 'ok', security4: 'none', proof: { kind: 'test', ref: 'b.test.ts', status: 'new' } }], edges: [] },
        };

        writeFileSync(ledgerFile, `${JSON.stringify({ goals: { 'DONE-1': g1, 'FAILED-2': g2 }, batches: {}, pregates: {} }, null, 1)}\n`);
        const deps: ConductorDeps = { dir, now: NOW, policy, ports: {} as ConductorPorts, runId: 'sim-cut' };

        // Simulate process crash/write-failure right after external goal files are written into goal-text/, before ledger.json is written in dir
        mkdirSync(join(dir, 'goal-text'), { recursive: true });
        chmodSync(dir, 0o555);
        try {
          assert.throws(() => saveLedger(deps, readLedger(deps)));
        } finally {
          chmodSync(dir, 0o755);
        }

        // After the cut: external text file was written, AND ledger.json still holds both goals whole (nothing lost!)
        assert.equal(existsSync(join(dir, goalTextFile('DONE-1'))), true);
        const afterCut = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
        assert.equal(afterCut.goals['DONE-1']!.goal, 'Prompt for DONE-1');
        assert.equal(afterCut.goals['FAILED-2']!.goal, 'Prompt for FAILED-2');

        // Recovery: next saveLedger completes cleanly and trims both goals with all text intact
        saveLedger(deps, readLedger(deps));
        const afterRecover = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
        assert.equal(afterRecover.goals['DONE-1']!.textFile, goalTextFile('DONE-1'));
        assert.equal(afterRecover.goals['FAILED-2']!.textFile, goalTextFile('FAILED-2'));
        assert.equal(JSON.parse(readFileSync(join(dir, goalTextFile('DONE-1')), 'utf8')).goal, 'Prompt for DONE-1');
        assert.equal(JSON.parse(readFileSync(join(dir, goalTextFile('FAILED-2')), 'utf8')).goal, 'Prompt for FAILED-2');

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
