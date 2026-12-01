import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateTaPreflight, type TaPreflightEvidence } from './ta-preflight.js';
import {
  evaluatePrelaunchDeadlineGate,
  loadPrelaunchDeadlinePolicy,
  readPrelaunchRefusalLedger,
} from './preflight-prelaunch-deadline.js';

const SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;

function baseEvidenceMissingWoLimits(): TaPreflightEvidence {
  return {
    cardId: 'card-wo-1',
    source: { requestedPin: SHA, childHead: SHA, privateRepo: true },
    image: { expectedDigest: DIGEST, observedDigest: DIGEST },
    workOrder: {
      cellId: 'TA-PREFLIGHT-PRELAUNCH-DEADLINE',
      boundary: 'src/task-agent/',
      budget: 'default-code-cap',
      contract: 'prelaunch deadline cap',
      escalation: 'OP',
      unknownFields: [],
      owner: 'TC',
      card: 'card-wo-1',
      noAutoMerge: true,
    },
    launchArgv: ['harness', 'say', '--no-auto-merge', '--', 'run task'],
    mergePolicy: { taLandEnv: false, liveMovesProposeLand: false },
    owner: { card: 'TC', lease: 'TC', pod: 'TC' },
    launch: { cardClaimed: false, activeSameGoalRuns: 0, opHoldActive: false },
    entrance: {
      name: 'hand',
      targetPathsValid: true,
      targetHostBound: true,
      groundingConfigured: false,
      groundingPolicy: { off: true, reason: 'policy-off in unit test' },
    },
  };
}

describe('TA-PREFLIGHT-PRELAUNCH-DEADLINE', () => {
  test('loads declarative YAML policy defaults and hard caps', () => {
    const policy = loadPrelaunchDeadlinePolicy();
    expect(policy.cellId).toBe('TA-PREFLIGHT-PRELAUNCH-DEADLINE');
    expect(policy.rejectOnCapExceeded).toBe(true);
    expect(policy.recordRefusalLedger).toBe(true);
    expect(policy.defaultJobDeadlineSec - policy.defaultWallClockSec).toBeGreaterThanOrEqual(
      policy.minJobGraceSec,
    );
  });

  test('resolves NOT_READY condition 4 using code defaults when WO omits numeric budgetLimits', () => {
    const raw = baseEvidenceMissingWoLimits();
    // Without prelaunch defaults, raw preflight stays UNMEASURED on condition 4.
    const rawReport = evaluateTaPreflight(raw);
    expect(rawReport.overall).toBe('NOT_READY');
    expect(rawReport.conditions[3]?.status).toBe('UNMEASURED');

    const gate = evaluatePrelaunchDeadlineGate(raw, { nowMs: 1_700_000_000_000 });
    expect(gate.decision).toBe('ADMITTED');
    expect(gate.report.overall).toBe('READY');
    expect(gate.report.conditions[3]?.status).toBe('PASS');
    expect(gate.resolution.appliedDefaults).toContain('workOrder.budgetLimits.timeSec');
    expect(gate.resolution.appliedDefaults).toContain('workOrder.budgetLimits.usdCap');
    expect(gate.refusalEntry).toBeUndefined();
  });

  test('refuses launch and records durable reason ledger entry when WO exceeds wallClock or USD cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ta-prelaunch-refusal-'));
    const ledgerPath = join(dir, 'refusals.jsonl');
    const policy = loadPrelaunchDeadlinePolicy();
    try {
      const overTime: TaPreflightEvidence = {
        ...baseEvidenceMissingWoLimits(),
        workOrder: {
          ...baseEvidenceMissingWoLimits().workOrder!,
          budgetLimits: { timeSec: policy.maxWallClockSec + 600, usdCap: policy.defaultUsdCap },
        },
      };
      const res1 = evaluatePrelaunchDeadlineGate(overTime, {
        policy,
        ledgerPath,
        nowMs: 1_700_000_001_000,
      });
      expect(res1.decision).toBe('REFUSED');
      expect(res1.resolution.capExceeded).toBe(true);
      expect(res1.refusalEntry?.reasonCodes).toContain('wo_time_exceeds_max');

      const overUsd: TaPreflightEvidence = {
        ...baseEvidenceMissingWoLimits(),
        workOrder: {
          ...baseEvidenceMissingWoLimits().workOrder!,
          budgetLimits: { timeSec: policy.defaultWallClockSec, usdCap: policy.maxUsdCap + 50 },
        },
      };
      const res2 = evaluatePrelaunchDeadlineGate(overUsd, {
        policy,
        ledgerPath,
        nowMs: 1_700_000_002_000,
      });
      expect(res2.decision).toBe('REFUSED');
      expect(res2.refusalEntry?.reasonCodes).toContain('wo_usd_exceeds_max');

      const rows = readPrelaunchRefusalLedger(ledgerPath);
      expect(rows).toHaveLength(2);
      expect(rows[0]?.decision).toBe('REFUSED');
      expect(rows[0]?.reasonCodes).toContain('wo_time_exceeds_max');
      expect(rows[1]?.reasonCodes).toContain('wo_usd_exceeds_max');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('refuses launch when job grace margin falls below policy minJobGraceSec', () => {
    const policy = loadPrelaunchDeadlinePolicy();
    const tightGrace: TaPreflightEvidence = {
      ...baseEvidenceMissingWoLimits(),
      workOrder: {
        ...baseEvidenceMissingWoLimits().workOrder!,
        budgetLimits: { timeSec: policy.defaultWallClockSec, usdCap: policy.defaultUsdCap },
      },
      limits: {
        wallClockSec: policy.defaultWallClockSec,
        jobDeadlineSec: policy.defaultWallClockSec + 60,
        usdCap: policy.defaultUsdCap,
      },
    };
    const res = evaluatePrelaunchDeadlineGate(tightGrace, { policy, nowMs: 1_700_000_003_000 });
    expect(res.decision).toBe('REFUSED');
    expect(res.refusalEntry?.reasonCodes).toContain('insufficient_job_grace_margin');
  });
});
