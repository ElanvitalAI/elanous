import { describe, expect, test, setDefaultTimeout } from 'bun:test';
// 출처: PREGATE-RED 44577·44564·44576 (12-09) — repo 전체 스캔 래칫이 부하 호스트에서 5.7~11s · bun 기본 5s 거짓 RED · 동작 무변경 · 상한만
setDefaultTimeout(60_000);
import { resolve } from 'node:path';
import {
  checkAbsorbTriggerHygiene,
  checkRealRepoAbsorbHygiene,
  type TriggerRetireReceipt,
} from './absorb-trigger-hygiene.js';

const REPO = resolve(import.meta.dir, '../..');

const FULL_RECEIPTS: readonly TriggerRetireReceipt[] = [
  { kind: 'launchd', target: 'legacy-stall-watch', command: 'launchctl bootout gui/501/ai.elanous.legacy-stall-watch', rc: 0 },
  { kind: 'cron', target: 'legacy-stall-watch', command: 'crontab -l | grep -v legacy-stall-watch | crontab -', rc: 0 },
  { kind: 'schedule', target: 'legacy-stall-watch', command: 'eln schedule disable legacy-stall-watch', rc: 0 },
];

const CLEAN_OP_CRON_FIRE_1_PROMPT =
  '[OP 30m check · land 10/h · green 10/h] Count landings with git log --since="1 hour ago" origin/main.';

describe('OPS-HYGIENE-AFTER-ABSORB — absorb and trigger ratchet', () => {
  test('real repo policy YAML and absorption PR template satisfy all hygiene invariants', () => {
    const check = checkRealRepoAbsorbHygiene(REPO);
    expect(check.failures).toEqual([]);
    expect(check.ok).toBe(true);
  });

  test('fails when any residual launchd, cron, or schedule trigger remains active after absorption', () => {
    for (const kind of ['launchd', 'cron', 'schedule'] as const) {
      const result = checkAbsorbTriggerHygiene({
        repoRoot: REPO,
        absorbedIds: ['legacy-stall-watch'],
        activeTriggers: [{ kind, target: 'legacy-stall-watch', active: true }],
        retireReceipts: FULL_RECEIPTS,
      });
      expect(result.ok).toBe(false);
      expect(result.verdict).toBe('FAIL');
      expect(result.failures).toContain(`residual-trigger:${kind}:legacy-stall-watch`);
    }
  });

  test('fails when any launchd, cron, or schedule retirement receipt is missing or has non-zero rc', () => {
    for (const omitted of ['launchd', 'cron', 'schedule'] as const) {
      const missing = checkAbsorbTriggerHygiene({
        repoRoot: REPO,
        absorbedIds: ['legacy-stall-watch'],
        activeTriggers: [],
        retireReceipts: FULL_RECEIPTS.filter((r) => r.kind !== omitted),
      });
      expect(missing.ok).toBe(false);
      expect(missing.verdict).toBe('FAIL');
      expect(missing.failures).toContain(`missing-retire-receipt:${omitted}:legacy-stall-watch`);

      const nonZero = checkAbsorbTriggerHygiene({
        repoRoot: REPO,
        absorbedIds: ['legacy-stall-watch'],
        activeTriggers: [],
        retireReceipts: FULL_RECEIPTS.map((r) => (r.kind === omitted ? { ...r, rc: 1 } : r)),
      });
      expect(nonZero.ok).toBe(false);
      expect(nonZero.verdict).toBe('FAIL');
      expect(nonZero.failures).toContain(`retire-receipt-nonzero-rc:${omitted}:legacy-stall-watch`);
    }
  });

  test('passes when all three legacy triggers have rc=0 retirement receipts, zero residuals, and op-cron-fire 1 applies 10/h threshold (resolving 20/h false red & stopped-VM false red)', () => {
    const result = checkAbsorbTriggerHygiene({
      repoRoot: REPO,
      absorbedIds: ['legacy-stall-watch'],
      activeTriggers: [
        { kind: 'launchd', target: 'legacy-stall-watch', active: false },
        { kind: 'cron', target: 'unrelated-healthy-job', active: true },
      ],
      retireReceipts: FULL_RECEIPTS,
      opCronFire1: {
        promptText: CLEAN_OP_CRON_FIRE_1_PROMPT,
        observedLandsPerHour: 12,
        vmStates: [
          { name: 'burst-vm-a', state: 'stopped' },
          { name: 'build-node-a', state: 'running' },
        ],
      },
    });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.verdict).toBe('PASS');
    expect(result.residuals).toEqual([]);
    expect(result.missingReceipts).toEqual([]);
    expect(result.opCronFire1?.landsTarget).toBe(10);
    expect(result.opCronFire1?.status).toBe('green');
    expect(result.opCronFire1?.falseRedResolved).toBe(true);
    expect(result.opCronFire1?.stoppedVmFalseReds).toBe(0);
  });

  test('rejects stale 20/h threshold or banned gh pr list / 직권 서브 prompt tokens in op-cron-fire 1', () => {
    const stale = checkAbsorbTriggerHygiene({
      repoRoot: REPO,
      absorbedIds: ['legacy-stall-watch'],
      activeTriggers: [],
      retireReceipts: FULL_RECEIPTS,
      opCronFire1: {
        promptText: '[OP 30m check · land 20/h] gh pr list --state merged · 직권 서브 확인',
        observedLandsPerHour: 12,
      },
    });
    expect(stale.ok).toBe(false);
    expect(stale.verdict).toBe('FAIL');
    expect(stale.failures).toContain('op-cron-fire-1:forbidden-prompt-token:20/h');
    expect(stale.failures).toContain('op-cron-fire-1:forbidden-prompt-token:gh pr list');
    expect(stale.failures).toContain('op-cron-fire-1:forbidden-prompt-token:직권 서브');
  });

  test('failure injection: rules input read failure (policy or inventory) records FAIL and never returns PASS', () => {
    const policyFail = checkAbsorbTriggerHygiene({
      repoRoot: REPO,
      absorbedIds: ['legacy-stall-watch'],
      readText: () => { throw new Error('ENOENT: injected policy read failure'); },
      retireReceipts: FULL_RECEIPTS,
    });
    expect(policyFail.ok).toBe(false);
    expect(policyFail.verdict).toBe('FAIL');
    expect(policyFail.failures.some((f) => f.startsWith('input-read-failed:policy:'))).toBe(true);

    const inventoryFail = checkAbsorbTriggerHygiene({
      repoRoot: REPO,
      absorbedIds: ['legacy-stall-watch'],
      readInventory: () => { throw new Error('EACCES: injected trigger inventory read failure'); },
      retireReceipts: FULL_RECEIPTS,
    });
    expect(inventoryFail.ok).toBe(false);
    expect(inventoryFail.verdict).toBe('FAIL');
    expect(inventoryFail.failures.some((f) => f.startsWith('input-read-failed:inventory:'))).toBe(true);
  });
});
