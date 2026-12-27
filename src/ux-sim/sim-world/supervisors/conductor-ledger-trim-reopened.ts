import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { goalTextFile } from '../../../kit/fleet-conductor/goal-text-store.js';
import {
  loadFleetConductorPolicy,
  readLedger,
  reviveCardedGoal,
  saveLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const HEAD = 'deadbeef'.repeat(5);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONDUCTOR-LEDGER-TRIM-REOPENED',
    title: 'A goal that ended is opened again for repair: its text is back, byte for byte',
    async run(ctx) {
      try {
        const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
        mkdirSync(dir, { recursive: true });
        const ledgerFile = join(dir, 'ledger.json');
        const policy = loadFleetConductorPolicy();

        const contract = {
          contract: 'goal-contract@1' as const,
          goal: 'LAND-REPAIR-4242',
          core: [{ id: 'C1', claim: 'Repair PR #4242 cleanly', security4: 'none' as const, proof: { kind: 'test' as const, ref: 'src/repair.test.ts', status: 'new' as const } }],
          edges: [{ id: 'E1', case: 'Byte-for-byte text preserved', expect: 'pinned' as const, proof: { kind: 'test' as const, ref: 'src/repair.test.ts', status: 'new' as const } }],
        };
        const originalPrompt = 'Goal: LAND-REPAIR-4242\nLine 2 with unicode: 한/글 & symbols — ok\n\n## CONTRACT\n```yaml\ncontract: goal-contract@1\ngoal: LAND-REPAIR-4242\n```\n';
        const originalSummary = 'Failed at step 2:\n  exact whitespace   preserved\n';
        const originalHistory = ['First failure\nline B', originalSummary];

        const goalRow: GoalRow = {
          id: 'LAND-REPAIR-4242',
          version: '0.4.27',
          kind: 'land-repair',
          world: 'supervisors',
          priority: 'P0',
          title: 'Repair PR #4242',
          done: 'PR #4242 is green',
          route: 'goal',
          why: 'test-red',
          status: 'carded',
          attempts: 2,
          at: '2026-12-24T10:00:00.000Z',
          progressAt: '2026-12-24T10:30:00.000Z',
          triedHosts: ['spot-1'],
          pr: 4242,
          goal: originalPrompt,
          contract,
          summary: originalSummary,
          failureHistory: [...originalHistory],
          failureHistoryComplete: true,
        };

        writeFileSync(ledgerFile, `${JSON.stringify({ goals: { 'LAND-REPAIR-4242': goalRow }, batches: {}, pregates: {} }, null, 1)}\n`);
        const deps: ConductorDeps = {
          dir,
          now: NOW,
          policy,
          ports: {} as ConductorPorts,
          runId: 'sim-reopen',
        };

        // Trim via saveLedger
        saveLedger(deps, readLedger(deps));
        const trimmed = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
        assert.equal(trimmed.goals['LAND-REPAIR-4242']!.textFile, goalTextFile('LAND-REPAIR-4242'));
        assert.equal(trimmed.goals['LAND-REPAIR-4242']!.goal, undefined);
        assert.equal(trimmed.goals['LAND-REPAIR-4242']!.contract, undefined);
        assert.equal(trimmed.goals['LAND-REPAIR-4242']!.summary, originalSummary);

        // 1) The conductor reads the row as if the text had never left, and a second save keeps the short row
        const read = readLedger(deps);
        assert.equal(read.goals['LAND-REPAIR-4242']!.goal, originalPrompt);
        assert.deepEqual(read.goals['LAND-REPAIR-4242']!.contract, contract);
        saveLedger(deps, read);
        assert.deepEqual(JSON.parse(readFileSync(ledgerFile, 'utf8')), trimmed);

        // The other writers of the ledger (questions, the doctor, supply) see it too, and leave the short row as it was
        const seen = withConductorLock(dir, 'sim-other-writer', NOW, 10, l => (l.goals['LAND-REPAIR-4242'] as unknown as GoalRow).goal);
        assert.deepEqual(seen, { ok: true, value: originalPrompt });
        assert.deepEqual(JSON.parse(readFileSync(ledgerFile, 'utf8')), trimmed);

        // 2) The same row opened again without the change of its text: whole in the ledger, byte for byte
        const whole = readLedger(deps);
        whole.goals['LAND-REPAIR-4242']!.status = 'verified';
        saveLedger(deps, whole);
        const opened = (JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger).goals['LAND-REPAIR-4242']!;
        assert.equal(opened.goal, originalPrompt);
        assert.deepEqual(opened.contract, contract);
        assert.equal(opened.textFile, undefined);

        // 3) Its file is lost: the row keeps the name, has no text, and never an empty one
        writeFileSync(ledgerFile, JSON.stringify(trimmed));
        const textPath = join(dir, goalTextFile('LAND-REPAIR-4242')), kept = readFileSync(textPath, 'utf8');
        rmSync(textPath);
        const lost = readLedger(deps);
        assert.equal(lost.goals['LAND-REPAIR-4242']!.goal, undefined);
        saveLedger(deps, lost);
        assert.deepEqual(JSON.parse(readFileSync(ledgerFile, 'utf8')), trimmed);
        writeFileSync(textPath, kept);

        // 4) Real repair reopening path (reviveCardedGoal) restores text/contract/history and keeps reopened row whole
        reviveCardedGoal(deps, 'LAND-REPAIR-4242', 'pregate-red', () => HEAD);
        const reopened = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Ledger;
        const row = reopened.goals['LAND-REPAIR-4242']!;
        assert.equal(row.status, 'routed');
        assert.equal(row.textFile, undefined);
        assert.deepEqual(row.contract, contract);
        assert.deepEqual(row.failureHistory, originalHistory);
        assert.equal(row.repairHead, HEAD);

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
