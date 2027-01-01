// GOAL-FU-RECOVERY-E4713D6CEE1547275513-19972-PROOF — Done envelope mentioning repair-diff-refused does not file a failure
// Drives the real nodeHarvest + failure-inbox path against fake devices in ctx.universeRoot.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import {
  isRepairDiffRefused,
  loadFleetConductorPolicy,
  nodeHarvest,
  readLedger,
  type ConductorPorts,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RECORDED_DONE_REPLY =
  "started-from=ad0384a618c9ddc5b51864bcca25472166e8f36b Added and committed the SimKit proof scene 'supervisors/GOAL-FU-RECOVERY-ECC6F28B5356C7C94101-19849-PROOF' (commit '53bd53d5972b'). (2) Failure is not success: missing/non-ancestor 'repair-target' is refused with 'repair-diff-refused'.\n" +
  'CAPSULE_SHIP FU-RECOVERY-ECC6F28B5356C7C94101-19849 branch=capsule/94a5a002-7f9 head=d5140513cdac66dcda87f4f45ff60f21bf3e4223';

const REAL_REFUSAL_SUMMARY =
  'incomplete blocked · repair-diff-refused — push refused. Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside target 4/3: a.ts · turns 3 · session s-1';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-E4713D6CEE1547275513-19972-PROOF',
    title: 'Done envelope mentioning repair-diff-refused does not file a failure',
    async run(ctx) {
      if (isRepairDiffRefused('done', RECORDED_DONE_REPLY)) {
        return simWorldFailure('done envelope mentioning repair-diff-refused must not classify as refusal');
      }
      if (!isRepairDiffRefused('blocked', REAL_REFUSAL_SUMMARY)) {
        return simWorldFailure('real blocked repair-diff-refused must classify as refusal');
      }
      if (isRepairDiffRefused('blocked', 'incomplete blocked · max turns · turns 20 · session s-2 · last reply: repair-diff-refused')) {
        return simWorldFailure('prose mention in last reply must not classify as repair-diff-refused');
      }

      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'fu-recovery-e4713d6c-'));
      try {
        const dir = join(root, 'agents', 'fleet');
        mkdirSync(dir, { recursive: true });
        const policy = loadFleetConductorPolicy();
        writeFileSync(
          join(dir, 'ledger.json'),
          JSON.stringify({
            goals: {
              'FU-RECOVERY-ECC6F28B5356C7C94101-19849': {
                id: 'FU-RECOVERY-ECC6F28B5356C7C94101-19849',
                title: 'ECC6F28B5356C7C94101-19849',
                done: '',
                batch: 'b-done',
                status: 'placed',
                attempts: 0,
              },
              'G-REAL-REFUSAL': {
                id: 'G-REAL-REFUSAL',
                title: 'G-REAL-REFUSAL',
                done: '',
                batch: 'b-refused',
                status: 'placed',
                attempts: 0,
              },
              'G-MALFORMED': {
                id: 'G-MALFORMED',
                title: 'G-MALFORMED',
                done: '',
                batch: 'b-malformed',
                status: 'placed',
                attempts: 0,
              },
            },
            batches: {
              'b-done': {
                id: 'b-done',
                goals: ['FU-RECOVERY-ECC6F28B5356C7C94101-19849'],
                executionPath: 'subagent',
                ship: { env: policy.ship.env },
                state: 'placed',
                host: 'spot-1',
              },
              'b-refused': {
                id: 'b-refused',
                goals: ['G-REAL-REFUSAL'],
                executionPath: 'subagent',
                state: 'placed',
                host: 'spot-2',
              },
              'b-malformed': {
                id: 'b-malformed',
                goals: ['G-MALFORMED'],
                executionPath: 'subagent',
                state: 'placed',
                host: 'spot-3',
              },
            },
          }),
        );

        const batchResponses: Record<string, string> = {
          'b-done': JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: [
              { id: 'FU-RECOVERY-ECC6F28B5356C7C94101-19849', state: 'done', summary: RECORDED_DONE_REPLY },
            ],
          }),
          'b-refused': JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: [
              { id: 'G-REAL-REFUSAL', state: 'blocked', summary: REAL_REFUSAL_SUMMARY },
            ],
          }),
          'b-malformed': JSON.stringify({
            plan: { slots: { slots: 1 } },
            envelopes: [
              { id: 'G-MALFORMED', state: '', summary: '' },
            ],
          }),
        };

        const ports: Partial<ConductorPorts> = {
          hosts: () => ['spot-1', 'spot-2', 'spot-3'],
          proposalSnapshot: () => [],
          readBatch: (_host, batchId) => batchResponses[batchId] ?? null,
        };

        // A valid inbox row may have no reference; it must not crash the proof's filter.
        writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'legacy-unreferenced', kind: 'other', line: 'unrelated failure without reference', count: 1, submitted: 1, status: 'new' }) + '\n');
        if (!failures(root).some(r => r.line.includes('unrelated failure without reference') && r.ref === undefined)) {
          return simWorldFailure('unreferenced inbox fixture was not recorded');
        }
        // Harvest only the recorded envelope first; no unrelated refusal can hide its rows.
        nodeHarvest({ dir, policy, runId: 'sim-done', now: new Date('2026-12-30T00:00:00Z'), ports: ports as ConductorPorts }, 'spot-1');
        const doneRefusals = failures(root).filter(r => r.ref?.startsWith('repair-diff-refused:'));
        if (doneRefusals.length !== 0) {
          return simWorldFailure(`done envelope produced refusal rows: ${doneRefusals.map(r => r.ref).join(', ')}`);
        }
        nodeHarvest({ dir, policy, runId: 'sim', now: new Date('2026-12-30T00:00:00Z'), ports: ports as ConductorPorts });
        // Repeated harvest on the same settled state must not file a false failure.
        nodeHarvest({ dir, policy, runId: 'sim-2', now: new Date('2026-12-30T00:01:00Z'), ports: ports as ConductorPorts });

        const rows = failures(root);
        const falseDoneRows = rows.filter(r => r.line.includes('started-from=ad0384a618c9ddc5b51864bcca25472166e8f36b'));
        const realRefusalRows = rows.filter(r => r.ref === 'repair-diff-refused:outside target');
        const ledger = readLedger({ dir });
        const malformedStatus = ledger.goals['G-MALFORMED']?.status;

        ctx.recorder.event('harvest.failureInbox', {
          totalRows: rows.length,
          falseDoneCount: falseDoneRows.length,
          realRefusalCount: realRefusalRows.length,
          malformedStatus,
        });

        if (falseDoneRows.length > 0) {
          return simWorldFailure(`done envelope filed false repair-diff-refused failure: ${falseDoneRows[0]!.ref}`);
        }
        if (realRefusalRows.length !== 1) {
          return simWorldFailure(`expected 1 real repair-diff-refused row, got ${realRefusalRows.length}`);
        }
        if (!malformedStatus || malformedStatus === 'done') {
          return simWorldFailure(`malformed envelope must fail closed, got status=${String(malformedStatus)}`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 2 });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
