import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  LANDING_CALIBRATION_GRAPH_PATH,
  appendCalibrationLedger,
  computeCalibrationPlan,
  evaluatePriorCalibrationEffect,
  formatOpCalibrationSummary,
  isLowerOnlyCutWindow,
  readCalibrationLedger,
  runLandingCalibration,
  type CalibrationDecisionRaise,
  type LandingKnobBounds,
  type LandingKnobs,
  type LandingSensorObservation,
} from './landing-calibration.js';

const lowBatch = 1;
const highBatch = 4;
const farFromCut = 90;
const insideCutGuard = 25;
const publishHoldLead = 60;
const outsideCutGuard = 45;

const DEFAULT_BOUNDS: LandingKnobBounds = {
  minBatchCap: lowBatch,
  maxBatchCap: highBatch,
  allowedPreflightHosts: ['host-a', 'host-b'],
  allowedPriorityModes: ['balanced', 'p0-first', 'throughput'],
};

const BASE_KNOBS: LandingKnobs = {
  batchCap: 2,
  preflightHost: 'host-a',
  directChainEnabled: true,
  priorityMode: 'balanced',
};

function makeObservation(overrides: Partial<LandingSensorObservation> = {}): LandingSensorObservation {
  return {
    asOf: '2026-12-02T01:40:00.000Z',
    queueDepth: 6,
    mergedPerHour: 12,
    infraRefusals: 0,
    gateMedianMinutes: 4,
    hostLoad: { 'host-a': 0.5, 'host-b': 0.4 },
    minutesUntilCut: farFromCut,
    publishPending: false,
    ...overrides,
  };
}

describe('LAND20-HOURLY-GRAPH (graphs/landing/landing-calibration.yaml)', () => {
  test('graphs/landing/landing-calibration.yaml parses cleanly with :40 cron trigger and train-manager supervisor', () => {
    const raw = readFileSync(LANDING_CALIBRATION_GRAPH_PATH, 'utf8');
    const parsed = parseGraphTemplateYaml(raw, LANDING_CALIBRATION_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template).toBeDefined();
    if (!parsed.template) return;

    expect(parsed.template.graphId).toBe('landing-calibration');
    expect(parsed.template.entryNode).toBe('sense');
    expect(parsed.template.terminalNodes).toEqual(['done', 'failed']);
    expect(parsed.template.loop?.trigger?.cron).toBe('40 * * * *');
    expect(parsed.template.supervisors?.[0]?.ref).toBe('loop:train-manager@1');
  });

  test('auto-applies in-bounds knob adjustments and raises decisions for out-of-bounds requests', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land20-calib-bounds-'));
    const ledgerPath = join(root, 'calib-ledger.jsonl');
    const raised: CalibrationDecisionRaise[] = [];
    const applied: LandingKnobs[] = [];
    try {
      const result = await runLandingCalibration({
        runId: 'calib-run-1',
        stateRoot: root,
        ledgerPath,
        now: new Date('2026-12-02T01:40:00.000Z'),
        currentKnobs: BASE_KNOBS,
        bounds: DEFAULT_BOUNDS,
        observe: () => makeObservation({ queueDepth: 10 }),
        proposeKnobs: () => ({
          batchCap: 3,
          preflightHost: 'host-c',
          directChainEnabled: false,
        }),
        applyKnobs: (knobs) => { applied.push(knobs); },
        raiseDecision: (decision) => { raised.push(decision); },
      });

      expect(result.ok).toBe(true);
      expect(result.path).toEqual(['sense', 'evaluate-prior', 'compute-knobs', 'apply-and-record', 'done']);
      expect(applied).toHaveLength(1);
      expect(applied[0]?.batchCap).toBe(3);
      expect(applied[0]?.preflightHost).toBe('host-a');
      expect(applied[0]?.directChainEnabled).toBe(false);
      expect(raised).toHaveLength(1);
      expect(raised[0]?.knob).toBe('preflightHost');
      expect(raised[0]?.outOfBounds).toBe(true);
      expect(result.opSummaryLine).toBe('자동 조정 1 · 되돌림 0');
      expect(readCalibrationLedger(ledgerPath)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('enforces lower-only policy from 30 minutes before cut until publish clears', () => {
    const obsCutWindow = makeObservation({ minutesUntilCut: insideCutGuard, publishPending: false });
    expect(isLowerOnlyCutWindow(obsCutWindow)).toBe(true);
    expect(isLowerOnlyCutWindow(makeObservation({ minutesUntilCut: publishHoldLead, publishPending: true }))).toBe(true);
    expect(isLowerOnlyCutWindow(makeObservation({ minutesUntilCut: outsideCutGuard, publishPending: false }))).toBe(false);

    const plan = computeCalibrationPlan(
      { ...BASE_KNOBS, directChainEnabled: false },
      { batchCap: 3, directChainEnabled: true, priorityMode: 'throughput' },
      DEFAULT_BOUNDS,
      obsCutWindow,
      { status: 'none', recentRevertCount: 0, frozenUntil: null, reason: 'clean' },
    );

    expect(plan.lowerOnlyWindow).toBe(true);
    expect(plan.adjustments).toHaveLength(0);
    expect(plan.raisedDecisions.map((d) => d.knob)).toEqual([
      'batchCap',
      'directChainEnabled',
      'priorityMode',
    ]);

    const lowerPlan = computeCalibrationPlan(
      BASE_KNOBS,
      { batchCap: 1, directChainEnabled: false, priorityMode: 'p0-first' },
      DEFAULT_BOUNDS,
      obsCutWindow,
      { status: 'none', recentRevertCount: 0, frozenUntil: null, reason: 'clean' },
    );
    expect(lowerPlan.nextKnobs.batchCap).toBe(1);
    expect(lowerPlan.nextKnobs.directChainEnabled).toBe(false);
    expect(lowerPlan.nextKnobs.priorityMode).toBe('p0-first');
    expect(lowerPlan.raisedDecisions).toHaveLength(0);
  });

  test('auto-reverts degraded prior adjustment and freezes calibration for 6 hours after 2 reverts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land20-calib-revert-'));
    const ledgerPath = join(root, 'calib-ledger.jsonl');
    const applied: LandingKnobs[] = [];
    try {
      appendCalibrationLedger(ledgerPath, {
        id: 'prior-revert-1',
        at: '2026-12-02T00:40:00.000Z',
        kind: 'revert',
        previousKnobs: { ...BASE_KNOBS, batchCap: 3 },
        nextKnobs: BASE_KNOBS,
        adjustments: [],
        raisedDecisions: [],
        metrics: { mergedPerHour: 8, infraRefusals: 1, gateMedianMinutes: 6, queueDepth: 6 },
        revertedEntryId: 'prior-adjust-0',
      });
      appendCalibrationLedger(ledgerPath, {
        id: 'prior-adjust-1',
        at: '2026-12-02T01:40:00.000Z',
        kind: 'auto-adjust',
        previousKnobs: BASE_KNOBS,
        nextKnobs: { ...BASE_KNOBS, batchCap: 3 },
        adjustments: [{ knob: 'batchCap', from: 2, to: 3, reason: 'queue growth' }],
        raisedDecisions: [],
        metrics: { mergedPerHour: 12, infraRefusals: 0, gateMedianMinutes: 4, queueDepth: 9 },
      });

      const result = await runLandingCalibration({
        runId: 'calib-run-2',
        stateRoot: root,
        ledgerPath,
        now: new Date('2026-12-02T02:40:00.000Z'),
        currentKnobs: { ...BASE_KNOBS, batchCap: 3 },
        bounds: DEFAULT_BOUNDS,
        observe: () => makeObservation({ mergedPerHour: 7, infraRefusals: 2 }),
        applyKnobs: (knobs) => { applied.push(knobs); },
      });

      expect(result.ok).toBe(true);
      expect(result.priorEvaluation?.status).toBe('reverted');
      expect(result.priorEvaluation?.recentRevertCount).toBe(2);
      expect(result.priorEvaluation?.frozenUntil).toBe('2026-12-02T08:40:00.000Z');
      expect(applied).toHaveLength(1);
      expect(applied[0]?.batchCap).toBe(2);
      expect(result.opSummaryLine).toBe('자동 조정 1 · 되돌림 2');

      const duringFreeze = evaluatePriorCalibrationEffect(
        readCalibrationLedger(ledgerPath),
        makeObservation(),
        new Date('2026-12-02T05:40:00.000Z'),
      );
      expect(duringFreeze.status).toBe('frozen');
      expect(duringFreeze.frozenUntil).toBe('2026-12-02T08:40:00.000Z');
      expect(formatOpCalibrationSummary(readCalibrationLedger(ledgerPath), 24, new Date('2026-12-02T05:40:00.000Z'))).toBe(
        '자동 조정 1 · 되돌림 2',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
