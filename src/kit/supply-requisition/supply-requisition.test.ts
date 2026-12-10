import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import type { WorkerFleet } from '../../worker/fleet.js';
import { parseFleetBatchPolicy, runFleetBatch } from '../../worker/fleet-batch.js';
import {
  appendSupplyLedgerRow,
  guardSupplyLaunch,
  issueSupplyReceipt,
  loadSupplyContracts,
  parseSupplyRequisition,
  readSupplyLedger,
  recordSupplyUsage,
  requisitionFromGoalContract,
  supplyLedgerPath,
  type SupplyRequisition,
  type SupplyWorkKind,
} from './index.js';

const tempDirs: string[] = [];

function makeTempStateRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'supply-req-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const contracts = loadSupplyContracts();

function baseReq(overrides: Partial<SupplyRequisition> = {}): SupplyRequisition {
  const impl = contracts.workKinds.implement;
  return {
    schemaVersion: 'supply-requisition@1',
    requisitionId: 'req-impl-1',
    requester: 'DSP',
    purpose: 'Ship feature PR',
    goalId: 'GOAL-SUPPLY-1',
    workKind: 'implement',
    body: {
      kinds: ['child-harness', 'capsule', 'subagent'],
      resources: { cpu: impl.defaultCpu, memoryMb: impl.defaultMemoryMb, diskMb: impl.defaultDiskMb },
      workspace: { repoRequired: true, worktreeRequired: false },
      capabilities: { network: true, gpu: false, isolatedUniverse: true },
    },
    brain: {
      capabilities: { toolCalling: true, longContext: false, codingTier: 'standard' },
      forbid: [],
      budgetCapUsd: impl.defaultDurationMin,
      estimatedCalls: impl.defaultCalls,
      estimatedTokens: impl.defaultTokens,
    },
    credentials: ['gh'],
    schedule: { maxDurationMin: impl.defaultDurationMin, interruptible: false },
    concurrency: contracts.calibration.minSamples,
    tier: 'supply',
    ...overrides,
  };
}

describe('supply-requisition schema, quartermaster, launch gate, and ledger', () => {

  test('validates JSON schema file matches contract structure and parses YAML/JSON requisitions', () => {
    const schemaJson = JSON.parse(
      readFileSync(resolve(import.meta.dir, '../../../schemas/supply-requisition.json'), 'utf8'),
    ) as { required?: string[]; properties?: { schemaVersion?: { const?: string } } };
    expect(schemaJson.properties?.schemaVersion?.const).toBe('supply-requisition@1');
    expect(schemaJson.required).toEqual([
      'schemaVersion',
      'requisitionId',
      'requester',
      'purpose',
      'goalId',
      'workKind',
      'body',
      'brain',
      'credentials',
      'schedule',
      'concurrency',
      'tier',
    ]);

    const yamlParsed = parseSupplyRequisition(`
schemaVersion: supply-requisition@1
requisitionId: req-yaml-1
requester: OP
purpose: Review diff
goalId: GOAL-YAML
workKind: review
body:
  kinds: [subagent, capsule]
  resources: { cpu: 1, memoryMb: 512, diskMb: 256 }
  workspace: { repoRequired: true, worktreeRequired: false }
  capabilities: { network: false, gpu: false, isolatedUniverse: false }
brain:
  capabilities: { toolCalling: true, longContext: true, codingTier: high }
  forbid: []
  budgetCapUsd: 8
  estimatedCalls: 8
  estimatedTokens: 60000
credentials: [gh]
schedule: { maxDurationMin: 15, interruptible: true }
concurrency: 1
tier: supervisor
`);
    expect(yamlParsed.ok).toBe(true);
  });

  test('issues matched body+brain receipts for all 6+ work kinds', () => {
    const cases: Array<{ workKind: SupplyWorkKind; wantBody: string; wantBrain: string }> = [
      { workKind: 'implement', wantBody: 'child-harness', wantBrain: 'brain-high' },
      { workKind: 'review', wantBody: 'subagent', wantBrain: 'brain-high' },
      { workKind: 'judge', wantBody: 'subagent', wantBrain: 'brain-high' },
      { workKind: 'sim', wantBody: 'capsule', wantBrain: 'brain-standard' },
      { workKind: 'immune', wantBody: 'subagent', wantBrain: 'brain-standard' },
      { workKind: 'pwa-build', wantBody: 'pod', wantBrain: 'brain-standard' },
      { workKind: 'browser', wantBody: 'pod', wantBrain: 'brain-basic' },
    ];

    for (const c of cases) {
      const wk = contracts.workKinds[c.workKind];
      const req = baseReq({
        requisitionId: `req-${c.workKind}`,
        workKind: c.workKind,
        body: {
          kinds: [...wk.preferredBodies],
          resources: { cpu: wk.defaultCpu, memoryMb: wk.defaultMemoryMb, diskMb: wk.defaultDiskMb },
          workspace: { repoRequired: wk.repoRequired, worktreeRequired: wk.worktreeRequired },
          capabilities: { network: wk.network, gpu: false, isolatedUniverse: wk.isolatedUniverse },
        },
        brain: {
          capabilities: { toolCalling: wk.toolCalling, longContext: wk.longContext, codingTier: wk.defaultCodingTier },
          forbid: [],
          budgetCapUsd: 25,
          estimatedCalls: wk.defaultCalls,
          estimatedTokens: wk.defaultTokens,
        },
      });
      const out = issueSupplyReceipt(req, contracts, { issuedAt: '2026-12-09T03:00:00.000Z' });
      expect(out.status).toBe('issued');
      if (out.status === 'issued') {
        expect(out.receipt.body).toBe(c.wantBody as SupplyRequisition['body']['kinds'][number]);
        expect(out.receipt.brain).toBe(c.wantBrain);
      }
    }
  });

  test('refuses missing fields and secret values with a single-line reason', () => {
    const missing = issueSupplyReceipt(
      {
        schemaVersion: 'supply-requisition@1',
        requisitionId: 'req-missing',
        requester: 'DSP',
      },
      contracts,
    );
    expect(missing.status).toBe('refused');
    if (missing.status === 'refused') {
      expect(missing.missing).toContain('purpose');
      expect(missing.missing).toContain('goalId');
      expect(missing.missing).toContain('workKind');
      expect(missing.reason).toContain('missing [');
      expect(missing.reason).not.toContain('\n');
    }

    const withSecret = parseSupplyRequisition(
      baseReq({ credentials: ['gh', 'token=secret123'] }),
    );
    expect(withSecret.ok).toBe(false);
    if (!withSecret.ok) {
      expect(withSecret.refusal).toContain('credentials: must name credentials only');
    }
  });

  test('suggests downgrade when requested pair exceeds budgetCapUsd', () => {
    const req = baseReq({
      requisitionId: 'req-over-budget',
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
      schedule: { maxDurationMin: 15, interruptible: true },
    });

    const out = issueSupplyReceipt(req, contracts);
    expect(out.status).toBe('downgrade-suggested');
    if (out.status === 'downgrade-suggested') {
      expect(out.requestedCostUsd).toBeGreaterThan(req.brain.budgetCapUsd);
      expect(out.suggestion.estimatedCostUsd).toBeLessThanOrEqual(req.brain.budgetCapUsd);
      expect(out.suggestion.brain).toBe('brain-basic');
      expect(out.suggestion.tradeoffs.some((t) => t.includes('frontier -> basic'))).toBe(true);
    }
  });

  test('auto-generates requisition from GoalContract and enforces launch gate on missing requisitionId', () => {
    const goalContract: GoalContract = {
      contract: 'goal-contract@1',
      goal: 'AUTO-GOAL-42',
      sim: { device: 'elan', status: 'new' },
      core: [
        {
          id: 'C1',
          claim: 'works',
          security4: 'authz',
          proof: { kind: 'sim', ref: 'elan/AUTO-GOAL-42', status: 'new' },
        },
      ],
      edges: [
        {
          id: 'E1',
          case: 'missing input',
          expect: 'fixed',
          proof: { kind: 'sim', ref: 'elan/AUTO-GOAL-42', status: 'new' },
        },
      ],
      universe: [
        {
          id: 'U1',
          universe: 'test',
          event: 'auto run',
          proof: { kind: 'sim', ref: 'elan/AUTO-GOAL-42', status: 'new' },
        },
      ],
      proof_budget: { scenes_max: 2, seeds: 3 },
    };

    const generated = requisitionFromGoalContract(
      { goalId: 'AUTO-GOAL-42', cellId: 'AUTO-GOAL-42', contract: goalContract },
      contracts,
    );
    const issued = issueSupplyReceipt(generated, contracts);
    expect(issued.status).toBe('issued');
    expect(generated.workKind).toBe('sim');
    expect(generated.credentials).toEqual(['gh']);
    expect(generated.concurrency).toBe(3);

    expect(guardSupplyLaunch({ door: 'fleet-batch', requisitionId: undefined })).toEqual({
      ok: false,
      refused: 'refused [fleet-batch]: missing supply requisitionId — every launch requires a supply requisition',
    });
    if (issued.status === 'issued') {
      expect(
        guardSupplyLaunch({
          door: 'fleet-batch',
          requisitionId: issued.receipt.requisitionId,
          receipt: issued.receipt,
        }),
      ).toEqual({
        ok: true,
        requisitionId: issued.receipt.requisitionId,
        receiptId: issued.receipt.receiptId,
      });
    }
  });

  test('records requisition/receipt/usage in one ledger and calibrates next receipt from variance', () => {
    const stateRoot = makeTempStateRoot();
    const ledgerFile = supplyLedgerPath(stateRoot);
    const req1 = baseReq({
      requisitionId: 'req-cal-1',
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
        estimatedCalls: 10,
        estimatedTokens: 40_000,
      },
    });
    const r1 = issueSupplyReceipt(req1, contracts, { issuedAt: '2026-12-09T03:10:00.000Z' });
    expect(r1.status).toBe('issued');
    if (r1.status !== 'issued') return;

    appendSupplyLedgerRow(ledgerFile, () => ({
      kind: 'requisition',
      at: '2026-12-09T03:09:59.000Z',
      requisitionId: req1.requisitionId,
      goalId: req1.goalId,
      workKind: req1.workKind,
    }));
    appendSupplyLedgerRow(ledgerFile, () => ({
      kind: 'receipt',
      at: r1.receipt.issuedAt,
      requisitionId: r1.receipt.requisitionId,
      receiptId: r1.receipt.receiptId,
      goalId: r1.receipt.goalId,
      workKind: r1.receipt.workKind,
      body: r1.receipt.body,
      brain: r1.receipt.brain,
      estimatedCalls: r1.receipt.estimatedCalls,
      estimatedTokens: r1.receipt.estimatedTokens,
      estimatedCostUsd: r1.receipt.estimatedCostUsd,
    }));
    const usageRow = recordSupplyUsage(ledgerFile, {
      receipt: r1.receipt,
      actualCalls: 20,
      actualTokens: 80_000,
      actualCostUsd: round2(r1.receipt.estimatedCostUsd * 2),
      at: '2026-12-09T03:20:00.000Z',
    });
    expect(usageRow.tokenVarianceRatio).toBe(2);

    const history = readSupplyLedger(ledgerFile);
    expect(history).toHaveLength(3);

    const req2 = baseReq({
      ...req1,
      requisitionId: 'req-cal-2',
    });
    const r2 = issueSupplyReceipt(req2, contracts, {
      history,
      issuedAt: '2026-12-09T03:30:00.000Z',
    });
    expect(r2.status).toBe('issued');
    if (r2.status === 'issued') {
      expect(r2.receipt.calibrationFactor).toBe(2);
      expect(r2.receipt.estimatedTokens).toBe(80_000);
      expect(r2.receipt.estimatedCalls).toBe(20);
    }
  });

  test('runFleetBatch auto-generates requisitionId from GoalContract and refuses spawn when gated without one', async () => {
    const policyText = readFileSync(resolve(import.meta.dir, '../../../graphs/policies/worker-fleet.yaml'), 'utf8');
    const batchPolicy = parseFleetBatchPolicy(policyText).policy!;
    const spawnParams: Array<Record<string, unknown> | undefined> = [];
    const mockFleet: Pick<WorkerFleet, 'spawn' | 'collect' | 'stop'> = {
      async spawn(req) {
        spawnParams.push(req.params);
        return { ok: true, workerId: 'w-supply-1', driver: 'child-harness', selection: null };
      },
      async collect(workerId) {
        return {
          workerId,
          driver: 'child-harness',
          state: 'done',
          final: true,
          result: { ok: true, summary: 'done' },
          tail: null,
          cleanup: null,
        };
      },
      async stop() {
        return { ok: true, detail: 'stopped' };
      },
    };
    const host = { hostname: 'worker-sim', totalRamMb: 65536, freeRamMb: 32768, cpus: 8, load1: 0 };

    const blocked = await runFleetBatch({
      goals: [{ id: 'G-NO-CONTRACT', goal: 'run without contract' }],
      kind: 'child-harness',
      fleet: mockFleet as WorkerFleet,
      host,
      policy: { ...batchPolicy, pollMs: 1 },
      params: { requireSupplyRequisition: true },
      sleep: async () => {},
    });
    expect(blocked.envelopes[0]?.state).toBe('refused');
    expect(blocked.envelopes[0]?.summary).toContain('missing supply requisitionId');
    expect(spawnParams).toHaveLength(0);

    const contract: GoalContract = {
      contract: 'goal-contract@1',
      goal: 'G-AUTO-SUPPLY',
      sim: { device: 'elan', status: 'exists' },
      core: [{ id: 'C1', claim: 'auto', security4: 'none', proof: { kind: 'sim', ref: 'elan/SUPPLY-REQUISITION', status: 'exists' } }],
      edges: [],
      proof_budget: { scenes_max: 1, seeds: 2 },
    };
    const allowed = await runFleetBatch({
      goals: [{ id: 'G-AUTO-SUPPLY', goal: 'run with contract', contract }],
      kind: 'child-harness',
      fleet: mockFleet as WorkerFleet,
      host,
      policy: { ...batchPolicy, pollMs: 1 },
      sleep: async () => {},
    });
    expect(allowed.envelopes[0]?.state).toBe('done');
    expect(spawnParams[0]?.requisitionId).toBe('req_G-AUTO-SUPPLY');
    expect(spawnParams[0]?.supplyReceiptId).toBe('rcpt_req_G-AUTO-SUPPLY');
  });
});

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
