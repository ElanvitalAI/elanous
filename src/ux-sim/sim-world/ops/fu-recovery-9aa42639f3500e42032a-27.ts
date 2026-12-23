// FU-RECOVERY-9AA42639F3500E42032A-27 — a recovery goal whose capsule failed came back verified with attempts left at 0,
// so every sweep placed it again. One failed capsule is placed again; at placement.retry_max the goal stays failed.
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const LINE = 'RECOVERY loop kept placing a failed capsule';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-RECOVERY-9AA42639F3500E42032A-27',
    title: 'A failed recovery capsule is placed again once, then kept failed at the placement budget',
    async run(ctx) {
      const root = ctx.universeRoot;
      await submitFailure(LINE, { kind: 'loop', ref: 'recovery', by: 'WATCH' }, root, NOW);
      await sweepFailures(root, NOW, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      const policy = loadFleetConductorPolicy();
      const launches: string[] = [];
      const ports: ConductorPorts = {
        boards: () => ['0.4.23'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => false,
        brain: async () => null, readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'unused' }), pregatePoll: () => null,
        prReady: () => false, mail: () => true, prView: () => null, hosts: () => ['hand-1'], preemptible: () => false,
        launch: (_host, batch) => { launches.push(batch); return { ok: true, detail: 'placed' }; },
        accountPin: () => ({ account: null, why: 'sim' }),
      };
      const place = (min: number) => nodePlace({ dir, now: new Date(NOW + min * 60_000), policy, ports, runId: 'tick-' + min });
      const goal = () => Object.values(readLedger({ dir }).goals)[0];
      const failOpen = (summary: string, attempts: number) => {
        const ledger = readLedger({ dir });
        for (const batch of Object.values(ledger.batches)) if (batch.state === 'placed') batch.state = 'harvested';
        const row = Object.values(ledger.goals)[0]!;
        ledger.goals[row.id] = { ...row, status: 'failed', attempts, summary, pr: null };
        writeJsonAtomic(join(dir, 'ledger.json'), ledger);
      };
      if (place(1).outcome !== 'placed' || launches.length !== 1) return simWorldFailure('First capsule was not placed', JSON.stringify(launches));
      failOpen('first capsule failed', 0);
      await sweepFailures(root, NOW + 2 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      if (failures(root)[0]?.status !== 'new' || goal()?.status !== 'failed')
        return simWorldFailure('Seeing the failure must only reopen the inbox row', JSON.stringify({ inbox: failures(root)[0]?.status, goal: goal()?.status }));
      await sweepFailures(root, NOW + 3 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      const again = goal() as { status: string; attempts: number; previousRepairs?: { summary?: string }[] } | undefined;
      if (again?.status !== 'verified' || again.attempts !== 1 || again.previousRepairs?.[0]?.summary !== 'first capsule failed')
        return simWorldFailure('The failed capsule must be placed again as attempt 1', JSON.stringify({ status: again?.status, attempts: again?.attempts }));
      const beforeSecond = launches.length;
      const second = place(4);
      if (second.outcome !== 'placed' || launches.length - beforeSecond !== 1)
        return simWorldFailure('The second placement did not launch', JSON.stringify(launches));
      const spent = policy.placement.retryMax;
      failOpen('retries spent', spent);
      await sweepFailures(root, NOW + 5 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      await sweepFailures(root, NOW + 6 * 60_000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
      const kept = goal();
      const error = failures(root)[0]?.error;
      if (kept?.status !== 'failed' || kept.attempts !== spent || kept.summary !== 'retries spent' || error !== 'Error: Repair attempts spent (' + (spent + 1) + ')')
        return simWorldFailure('A spent repair must stay failed', JSON.stringify({ status: kept?.status, attempts: kept?.attempts, error }));
      const beforeStop = launches.length;
      const stopped = place(7);
      if (stopped.outcome !== 'none' || launches.length !== beforeStop)
        return simWorldFailure('A spent repair was placed again', JSON.stringify({ launches }));
      ctx.recorder.event('recovery-loop', { placedAgain: 1, launches: launches.length, kept: 'failed' });
      return { ok: true };
    },
  },
];
