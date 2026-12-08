// WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-1 — Baseline reproduction on origin/main before fix:
// Demonstrates that the real exported watch evaluator (`evaluateWaker` + `defaultWaitProbes`) incorrectly accepts a
// PREGATE-GREEN receipt issued 1 hour before watch creation (`armedAt`).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import {
  armWaker,
  defaultWaitProbes,
  evaluateWaker,
  measurePredicate,
  type SelfTimerDeps,
} from '../../../msg/self-timer-watch.js';

const scratchRoots: string[] = [];
afterEach(() => {
  for (const dir of scratchRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-1: baseline stale-receipt reproduction', () => {
  test('origin/main falsely satisfies pregate-receipt watch on a GREEN receipt issued 1h before armedAt', async () => {
    const scratchBase = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
    const root = mkdtempSync(join(scratchBase, 'watch-stale-repro-'));
    scratchRoots.push(root);

    const greenDir = join(root, 'PREGATE-GREEN');
    const laneName = '42886-d2c695d1abcd-gcp3';
    const laneDir = join(greenDir, laneName);
    mkdirSync(laneDir, { recursive: true });

    const watchArmedMs = Date.parse('2026-12-06T12:00:00.000Z');
    const staleReceiptMs = watchArmedMs - 60 * 60_000; // 1 hour before watch creation
    const staleDate = new Date(staleReceiptMs);
    const receiptPath = join(laneDir, 'receipt.json');
    writeFileSync(
      receiptPath,
      JSON.stringify({
        status: 'PASS',
        pr: 42886,
        head: 'd2c695d1abcd0000000000000000000000000000',
        host: 'gcp3',
        finishedAt: staleDate.toISOString(),
      }),
      'utf8',
    );
    utimesSync(receiptPath, staleDate, staleDate);
    utimesSync(laneDir, staleDate, staleDate);

    let nowMs = watchArmedMs;
    const notices: { seat: string; body: string }[] = [];
    const ledger = new CommitmentLedger({
      root: join(root, 'commitments'),
      now: () => new Date(nowMs),
      newId: () => 'c-stale-1',
    });

    const prevGreenEnv = process.env.ELANOUS_PREGATE_GREEN_DIR;
    try {
      process.env.ELANOUS_PREGATE_GREEN_DIR = greenDir;
      const deps: SelfTimerDeps = {
        root: join(root, 'wakers'),
        ledger,
        now: () => new Date(nowMs),
        newId: () => 'w-stale-1',
        probes: defaultWaitProbes(root),
        postNotice: async (seat, body) => {
          notices.push({ seat, body });
          return notices.length;
        },
        pid: 77,
        isPidAlive: () => false,
      };

      const entry = ledger.add({
        seat: 'TC',
        sessionId: 'msg:repro-42886',
        text: 'Watch pregate-receipt:42886',
        evidence: 'MsgPost #repro',
      }).entry;

      const armed = armWaker(
        {
          seat: 'TC',
          commitmentId: entry.id,
          condition: 'pregate-receipt:42886',
          withinMs: 2 * 60 * 60_000,
          autoClose: true,
        },
        deps,
      );

      // Advance 1 minute after watch creation; only the 1h-older GREEN receipt exists.
      nowMs = watchArmedMs + 60_000;
      const predicate = await measurePredicate(
        'pregate-receipt:42886',
        { seat: 'TC', sinceIso: armed.waker.armedAt },
        deps,
      );
      const tick = await evaluateWaker('TC', armed.waker.id, deps);
      const stored = ledger.get('TC', entry.id)!;

      // WATCH-PREGATE-RECEIPT-STALE-HOST-FALSE-DONE-2: stale 1h-older receipt is rejected as unsatisfied.
      expect(predicate).toEqual({
        kind: 'not-met',
        reason: 'stale-receipt',
        evidence: expect.stringContaining('stale-receipt'),
      });
      expect(tick.outcome).toBe('pending');
      expect(stored.status).toBe('open');
      expect(notices).toHaveLength(0);
    } finally {
      if (prevGreenEnv === undefined) delete process.env.ELANOUS_PREGATE_GREEN_DIR;
      else process.env.ELANOUS_PREGATE_GREEN_DIR = prevGreenEnv;
    }
  });
});
