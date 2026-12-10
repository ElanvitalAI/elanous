// SUPPLY-REQUISITION-SPEC — 6 work kinds receive matched body+brain receipts, missing fields refuse cleanly,
// over-budget suggests downgrade, goal contract auto-generates requisition, and usage variance calibrates ledger.
import { join } from 'node:path';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import {
  appendSupplyLedgerRow,
  guardSupplyLaunch,
  issueSupplyReceipt,
  loadSupplyContracts,
  readSupplyLedger,
  recordSupplyUsage,
  requisitionFromGoalContract,
  supplyLedgerPath,
  type SupplyRequisition,
  type SupplyWorkKind,
} from '../../../kit/supply-requisition/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUPPLY-REQUISITION',
    title:
      '6 work kinds receive matched body+brain receipts, missing fields refuse cleanly, over-budget suggests downgrade, goal contract auto-generates requisition, and usage variance calibrates ledger',
    async run(ctx) {
      const contracts = loadSupplyContracts();
      const stateRoot = join(ctx.universeRoot, `supply-s${ctx.seed}`);
      const ledgerFile = supplyLedgerPath(stateRoot);
      const issuedAt = new Date(Date.UTC(2026, 11, 9, 4, ctx.seed, 0)).toISOString();

      // 1) 6 distinct work kinds -> matched body+brain receipts
      const workKinds: readonly SupplyWorkKind[] = [
        'implement',
        'review',
        'judge',
        'sim',
        'immune',
        'pwa-build',
      ];
      const matches: Record<string, { body: string; brain: string }> = {};
      for (const wk of workKinds) {
        const spec = contracts.workKinds[wk];
        const req: SupplyRequisition = {
          schemaVersion: 'supply-requisition@1',
          requisitionId: `sim-req-${wk}-s${ctx.seed}`,
          requester: 'DSP',
          purpose: `Sim execute ${wk}`,
          goalId: `GOAL-SIM-${ctx.seed}`,
          workKind: wk,
          body: {
            kinds: [...spec.preferredBodies],
            resources: { cpu: spec.defaultCpu, memoryMb: spec.defaultMemoryMb, diskMb: spec.defaultDiskMb },
            workspace: { repoRequired: spec.repoRequired, worktreeRequired: spec.worktreeRequired },
            capabilities: { network: spec.network, gpu: false, isolatedUniverse: spec.isolatedUniverse },
          },
          brain: {
            capabilities: {
              toolCalling: spec.toolCalling,
              longContext: spec.longContext,
              codingTier: spec.defaultCodingTier,
            },
            forbid: [],
            budgetCapUsd: 25,
            estimatedCalls: spec.defaultCalls,
            estimatedTokens: spec.defaultTokens,
          },
          credentials: ['gh'],
          schedule: { maxDurationMin: spec.defaultDurationMin, interruptible: false },
          concurrency: 1, // 출처: sim fixture serial unit
          tier: wk === 'immune' ? 'immune' : wk === 'review' || wk === 'judge' ? 'supervisor' : 'supply',
        };
        const decision = issueSupplyReceipt(req, contracts, { issuedAt });
        if (decision.status !== 'issued') {
          return fail('expected-issued-receipt', `${wk}: ${decision.status} (${decision.reason})`);
        }
        matches[wk] = { body: decision.receipt.body, brain: decision.receipt.brain };
        appendSupplyLedgerRow(ledgerFile, () => ({
          kind: 'receipt',
          at: issuedAt,
          requisitionId: decision.receipt.requisitionId,
          receiptId: decision.receipt.receiptId,
          goalId: decision.receipt.goalId,
          workKind: decision.receipt.workKind,
          body: decision.receipt.body,
          brain: decision.receipt.brain,
          estimatedCalls: decision.receipt.estimatedCalls,
          estimatedTokens: decision.receipt.estimatedTokens,
          estimatedCostUsd: decision.receipt.estimatedCostUsd,
        }));
      }

      // 2) Missing field requisition -> crisp one-line refusal naming missing fields
      const missingOut = issueSupplyReceipt(
        { schemaVersion: 'supply-requisition@1', requisitionId: `sim-missing-s${ctx.seed}`, requester: 'OP' },
        contracts,
      );
      const launchBlocked = guardSupplyLaunch({ door: 'fleet-batch', requisitionId: '' });

      // 3) Over-budget requisition -> downgrade suggestion
      const overBudgetReq: SupplyRequisition = {
        schemaVersion: 'supply-requisition@1',
        requisitionId: `sim-overbudget-s${ctx.seed}`,
        requester: 'DSP',
        purpose: 'Tight budget run',
        goalId: `GOAL-SIM-BUDGET-${ctx.seed}`,
        workKind: 'implement',
        body: {
          kinds: ['pod', 'subagent'],
          resources: { cpu: 1, memoryMb: 512, diskMb: 512 },
          workspace: { repoRequired: true, worktreeRequired: false },
          capabilities: { network: true, gpu: false, isolatedUniverse: true },
        },
        brain: {
          capabilities: { toolCalling: true, longContext: true, codingTier: 'frontier' },
          forbid: [],
          budgetCapUsd: 0.4,
          estimatedCalls: 20,
          estimatedTokens: 120_000,
        },
        credentials: ['gh'],
        schedule: { maxDurationMin: 15, interruptible: true },
        concurrency: 1, // 출처: sim fixture serial unit
        tier: 'supply',
      };
      const overOut = issueSupplyReceipt(overBudgetReq, contracts, { issuedAt });

      // 4) Auto-generation from GoalContract
      const contract: GoalContract = {
        contract: 'goal-contract@1',
        goal: `AUTO-CELL-${ctx.seed}`,
        sim: { device: 'elan', status: 'exists' },
        core: [
          {
            id: 'C1',
            claim: 'Supply auto-generates requisition',
            security4: 'authz',
            proof: { kind: 'sim', ref: 'elan/SUPPLY-REQUISITION', status: 'exists' },
          },
        ],
        edges: [
          {
            id: 'E1',
            case: 'missing requisition',
            expect: 'fixed',
            proof: { kind: 'sim', ref: 'elan/SUPPLY-REQUISITION', status: 'exists' },
          },
        ],
        universe: [
          {
            id: 'U1',
            universe: 'test',
            event: 'auto generate from goal contract',
            proof: { kind: 'sim', ref: 'elan/SUPPLY-REQUISITION', status: 'exists' },
          },
        ],
        proof_budget: { scenes_max: 2, seeds: 2 },
      };
      const autoReq = requisitionFromGoalContract(
        { goalId: `AUTO-CELL-${ctx.seed}`, cellId: `AUTO-CELL-${ctx.seed}`, contract },
        contracts,
      );
      const autoOut = issueSupplyReceipt(autoReq, contracts, { issuedAt });

      // 5) Actual usage vs estimate variance row written to ledger & learned by next receipt
      const simSpec = contracts.workKinds.sim;
      const simReq: SupplyRequisition = {
        schemaVersion: 'supply-requisition@1',
        requisitionId: `sim-var-base-s${ctx.seed}`,
        requester: 'GUARDIAN',
        purpose: 'Measure actual variance',
        goalId: `GOAL-VAR-${ctx.seed}`,
        workKind: 'sim',
        body: {
          kinds: ['capsule'],
          resources: { cpu: 1, memoryMb: 512, diskMb: 512 },
          workspace: { repoRequired: true, worktreeRequired: false },
          capabilities: { network: false, gpu: false, isolatedUniverse: true },
        },
        brain: {
          capabilities: { toolCalling: true, longContext: false, codingTier: 'standard' },
          forbid: [],
          budgetCapUsd: 20,
          estimatedCalls: simSpec.defaultCalls,
          estimatedTokens: 40_000,
        },
        credentials: [],
        schedule: { maxDurationMin: 15, interruptible: true },
        concurrency: 1, // 출처: sim fixture serial unit
        tier: 'supply',
      };
      const simReceipt = issueSupplyReceipt(simReq, contracts, { issuedAt });
      if (simReceipt.status !== 'issued') {
        return fail('sim-variance-base-failed', simReceipt.reason);
      }
      recordSupplyUsage(ledgerFile, {
        receipt: simReceipt.receipt,
        actualCalls: simSpec.defaultCalls * 2,
        actualTokens: 80_000,
        actualCostUsd: simReceipt.receipt.estimatedCostUsd * 2,
        at: issuedAt,
      });
      const ledgerRows = readSupplyLedger(ledgerFile);
      const nextReceipt = issueSupplyReceipt(
        { ...simReq, requisitionId: `sim-var-next-s${ctx.seed}` },
        contracts,
        { history: ledgerRows, issuedAt },
      );

      const obs = {
        matches,
        missingStatus: missingOut.status,
        missingHasGoalId: missingOut.status === 'refused' && missingOut.missing.includes('goalId'),
        launchBlockedOk: launchBlocked.ok,
        overBudgetStatus: overOut.status,
        downgradeBrain: overOut.status === 'downgrade-suggested' ? overOut.suggestion.brain : null,
        autoGenStatus: autoOut.status,
        autoGenWorkKind: autoReq.workKind,
        autoGenLaunchOk:
          autoOut.status === 'issued'
            ? guardSupplyLaunch({
                door: 'fleet-batch',
                requisitionId: autoOut.receipt.requisitionId,
                receipt: autoOut.receipt,
              }).ok
            : false,
        ledgerRowCount: ledgerRows.length,
        calibratedFactor: nextReceipt.status === 'issued' ? nextReceipt.receipt.calibrationFactor : null,
      };
      ctx.recorder.event('supply-requisition.scene', obs);

      const want = {
        matches: {
          implement: { body: 'child-harness', brain: 'brain-high' },
          review: { body: 'subagent', brain: 'brain-high' },
          judge: { body: 'subagent', brain: 'brain-high' },
          sim: { body: 'capsule', brain: 'brain-standard' },
          immune: { body: 'subagent', brain: 'brain-standard' },
          'pwa-build': { body: 'pod', brain: 'brain-standard' },
        },
        missingStatus: 'refused',
        missingHasGoalId: true,
        launchBlockedOk: false,
        overBudgetStatus: 'downgrade-suggested',
        downgradeBrain: 'brain-basic',
        autoGenStatus: 'issued',
        autoGenWorkKind: 'sim',
        autoGenLaunchOk: true,
        ledgerRowCount: 7,
        calibratedFactor: 2,
      };
      if (JSON.stringify(obs) !== JSON.stringify(want)) {
        return fail('supply-requisition-mismatch', JSON.stringify({ obs, want }));
      }
      return { ok: true };
    },
  },
];
