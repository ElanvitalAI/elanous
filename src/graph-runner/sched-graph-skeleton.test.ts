import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readReceiptRows } from '../kit/receipt/index.js';
import {
  defaultSchedGraphSkeletonPolicyPath,
  defaultSchedGraphSkeletonTemplatePath,
  loadSchedGraphSkeletonPolicy,
  runScheduledGraphSkeleton,
} from './sched-graph-skeleton.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_PATH = defaultSchedGraphSkeletonPolicyPath(REPO);
const TEMPLATE_PATH = defaultSchedGraphSkeletonTemplatePath(REPO);
const temps: string[] = [];

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SCHED-GRAPH-SKELETON', () => {
  test('loads standard 6-stage skeleton policy and template YAML', () => {
    const policy = loadSchedGraphSkeletonPolicy(POLICY_PATH);
    expect(policy.skeletonNodes).toEqual([
      'phase-guard',
      'preconditions',
      'run',
      'verify-effect',
      'record',
      'next',
    ]);
    expect(policy.zeroEffectRetryMax).toBe(1);
    expect(policy.effectAnomalyCardDays).toBe(3);

    const template = readFileSync(TEMPLATE_PATH, 'utf8');
    expect(template).toContain('phase-guard');
    expect(template).toContain('verify-effect');
    expect(template).toContain('effect-anomaly: hitl');
  });

  test('records receipts for skipped, hold, retry->ok, and 3-day consecutive effect-anomaly card branches', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sched-skeleton-'));
    temps.push(stateRoot);
    const ledgerPath = join(stateRoot, 'receipts.jsonl');
    const policy = loadSchedGraphSkeletonPolicy(POLICY_PATH);

    // 1) Denied phase -> skipped
    const skipped = await runScheduledGraphSkeleton({
      graphId: 'nightly-gc',
      runId: 'run-skip',
      stateRoot,
      policy,
      phase: 'hard-rehearsal',
      checkPreconditions: () => ({ met: true }),
      executeRun: () => ({ effectCount: 5 }),
      receiptLedgerPath: ledgerPath,
    });
    expect(skipped.branch).toBe('skipped');
    expect(skipped.path).toEqual(['phase-guard', 'next']);
    expect(skipped.attempts).toBe(0);

    // 2) Unmet preconditions -> hold
    const hold = await runScheduledGraphSkeleton({
      graphId: 'nightly-gc',
      runId: 'run-hold',
      stateRoot,
      policy,
      phase: 'dev-normal',
      checkPreconditions: () => ({ met: false, reason: 'disk-snapshot-missing' }),
      executeRun: () => ({ effectCount: 5 }),
      receiptLedgerPath: ledgerPath,
    });
    expect(hold.branch).toBe('hold');
    expect(hold.path).toEqual(['phase-guard', 'preconditions', 'next']);
    expect(hold.reason).toBe('disk-snapshot-missing');

    // 3) Zero effect on attempt 1 -> retry 1 succeeds on attempt 2 -> ok
    const recovered = await runScheduledGraphSkeleton({
      graphId: 'nightly-gc',
      runId: 'run-retry-ok',
      stateRoot,
      policy,
      phase: 'dev-normal',
      checkPreconditions: () => ({ met: true }),
      executeRun: (attempt) => ({ effectCount: attempt === 1 ? 0 : 3 }),
      receiptLedgerPath: ledgerPath,
    });
    expect(recovered.branch).toBe('ok');
    expect(recovered.attempts).toBe(2);
    expect(recovered.retries).toBe(1);
    expect(recovered.hitlRaised).toBe(false);

    // 4) Persistent zero effect across 3 consecutive days -> HITL each day, card raised on day 3
    let hitlCount = 0;
    const cards: number[] = [];
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      const res = await runScheduledGraphSkeleton({
        graphId: 'nightly-gc',
        runId: `run-anom-${day}`,
        stateRoot,
        policy,
        phase: 'dev-normal',
        checkPreconditions: () => ({ met: true }),
        executeRun: () => ({ effectCount: 0 }),
        onHitl: () => { hitlCount += 1; },
        onRaiseAnomalyCard: ({ consecutiveDays }) => { cards.push(consecutiveDays); },
        receiptLedgerPath: ledgerPath,
        now: () => new Date(`${day}T03:00:00.000Z`),
      });
      expect(res.branch).toBe('effect-anomaly');
      expect(res.retries).toBe(1);
      expect(res.hitlRaised).toBe(true);
      if (day === '2026-12-03') {
        expect(res.consecutiveAnomalyDays).toBe(3);
        expect(res.cardRaised).toBe(true);
      } else {
        expect(res.cardRaised).toBe(false);
      }
    }
    expect(hitlCount).toBe(3);
    expect(cards).toEqual([3]);

    // Verify all 3 done-when receipt branches exist in the durable ledger
    const branches = readReceiptRows(ledgerPath).map((r) => r.branch);
    expect(branches).toContain('skipped');
    expect(branches).toContain('hold');
    expect(branches).toContain('effect-anomaly');
  });
});
