// GOAL-CASE-REPAIR-4BFBF8FE-212-1-PROOF — Classify outside-target repair-diff-refused as repair-scope-limit
// Drives the real causeOf / nameFailures / nodeHarvest path against fake devices in ctx.universeRoot.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CASE_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside tar';
const FULL_OUTSIDE_TARGET_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside target 4/3: a.ts, b.ts, c.ts, d.ts';
const ANCESTRY_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: Command failed: git merge-base --is-ancestor 1111111111111111111111111111111111111111 d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f';

const EXPECTED_SCOPE_ACTION =
  'Inspect the named outside files and bring the repair within scope, or arrange a scope change';
const EXPECTED_BASE_MOVED_ACTION =
  'Compare the repair with the main it was built on; send it out again';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-4BFBF8FE-212-1-PROOF',
    title: 'Classify outside-target repair-diff-refused as repair-scope-limit',
    async run(ctx) {
      const causePolicy = loadCausePolicy();
      const caseCause = causeOf({ class: 'agent-fail', reason: CASE_MESSAGE }, causePolicy);
      const fullCause = causeOf({ class: 'agent-fail', reason: FULL_OUTSIDE_TARGET_MESSAGE }, causePolicy);
      const ancestryCause = causeOf({ class: 'agent-fail', reason: ANCESTRY_MESSAGE }, causePolicy);

      ctx.recorder.event('causeOf.checked', {
        caseCause: caseCause.cause,
        fullCause: fullCause.cause,
        ancestryCause: ancestryCause.cause,
      });

      if (caseCause.cause !== 'repair-scope-limit') {
        return simWorldFailure(
          `expected case message cause repair-scope-limit, got ${caseCause.cause}`,
          JSON.stringify(caseCause),
        );
      }
      if (caseCause.action !== EXPECTED_SCOPE_ACTION) {
        return simWorldFailure(
          `expected scope-limit action, got ${caseCause.action}`,
          JSON.stringify(caseCause),
        );
      }
      if (fullCause.cause !== 'repair-scope-limit' || fullCause.action !== EXPECTED_SCOPE_ACTION) {
        return simWorldFailure(
          `expected full outside-target message to classify as repair-scope-limit, got ${fullCause.cause}`,
          JSON.stringify(fullCause),
        );
      }
      if (ancestryCause.cause !== 'repair-base-moved' || ancestryCause.action !== EXPECTED_BASE_MOVED_ACTION) {
        return simWorldFailure(
          `expected ancestry refusal to remain repair-base-moved, got ${ancestryCause.cause}`,
          JSON.stringify(ancestryCause),
        );
      }

      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'case-repair-4bfbf8fe-'));
      try {
        const dir = join(root, 'agents', 'fleet');
        mkdirSync(dir, { recursive: true });
        const policy = loadFleetConductorPolicy();
        writeFileSync(
          join(dir, 'ledger.json'),
          JSON.stringify({
            goals: {
              '4BFBF8FE35D20141316B-212': { id: '4BFBF8FE35D20141316B-212', batch: 'b-scope', status: 'placed', attempts: 0 },
              'G-ANCESTRY': { id: 'G-ANCESTRY', batch: 'b-anc', status: 'placed', attempts: 0 },
            },
            batches: {
              'b-scope': { id: 'b-scope', goals: ['4BFBF8FE35D20141316B-212'], executionPath: 'mission', state: 'placed', host: 'spot-1' },
              'b-anc': { id: 'b-anc', goals: ['G-ANCESTRY'], executionPath: 'mission', state: 'placed', host: 'spot-2' },
            },
          }),
        );
        const summaries: Record<string, string> = {
          'b-scope': CASE_MESSAGE,
          'b-anc': ANCESTRY_MESSAGE,
        };
        const ports: Partial<ConductorPorts> = {
          hosts: () => ['spot-1', 'spot-2'],
          proposalSnapshot: () => [],
          readMission: (_host, batchId) => ({ status: 'failed', summary: summaries[batchId]! }),
        };
        nodeHarvest({ dir, policy, runId: 'sim', now: new Date('2026-12-28T00:00:00Z'), ports: ports as ConductorPorts });
        const ledger = readLedger({ dir });
        const scopeOutcome = ledger.batches['b-scope']?.outcomes?.[0];
        const ancOutcome = ledger.batches['b-anc']?.outcomes?.[0];

        ctx.recorder.event('harvest.outcomes', {
          scopeCause: scopeOutcome?.cause,
          ancCause: ancOutcome?.cause,
        });

        if (scopeOutcome?.cause !== 'repair-scope-limit' || scopeOutcome?.action !== EXPECTED_SCOPE_ACTION) {
          return simWorldFailure(
            `harvested scope outcome mismatch: ${scopeOutcome?.cause ?? 'none'}`,
            JSON.stringify(scopeOutcome),
          );
        }
        if (ancOutcome?.cause !== 'repair-base-moved' || ancOutcome?.action !== EXPECTED_BASE_MOVED_ACTION) {
          return simWorldFailure(
            `harvested ancestry outcome mismatch: ${ancOutcome?.cause ?? 'none'}`,
            JSON.stringify(ancOutcome),
          );
        }
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
