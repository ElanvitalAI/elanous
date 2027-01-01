import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import {
  claimSharedWork,
  initSharedJob,
  readSharedJob,
  recordSharedExecution,
  registerSharedCaptain,
  reportSharedPiece,
  runSharedCaptain,
  settleSharedJobReceipt,
  stopSharedCaptain,
} from './shared-job.js';

function env(id: string, write: string[]): WorkEnvelope {
  return {
    schema: 'grid-envelope@1',
    kind: 'work',
    do: `Implement ${id}`,
    verb: 'make',
    gives: 'code',
    done: [{ id: 'D1', text: `${id} passes` }],
    inputs: [],
    write,
    skills: [],
    brain: 'standard',
    limits: { minutes: 30, gb: 4, tries: 2 },
    result: 'commit',
    never: [],
    ask: 'captain',
  };
}

describe('shared-job (GRID-OF-GRIDS)', () => {
  test('three captains share a job with no duplicate work, survive a stopped captain, and write one receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'grid-of-grids-'));
    try {
      const envelopes = [
        env('piece-1', ['src/a.ts']),
        env('piece-2', ['src/b.ts']),
        env('piece-3', ['src/c.ts']),
        env('piece-4', ['src/d.ts']),
        env('piece-5', ['src/e.ts']),
        env('piece-6', ['src/f.ts']),
      ];
      let now = 1_000_000;
      initSharedJob(root, {
        jobId: 'job-alpha',
        base: 'a'.repeat(40),
        until: now + 600_000,
        tries: 2,
        minHosts: 3,
        minSubscriptions: 3,
        envelopes,
      });
      // Idempotent re-init does not reset state.
      initSharedJob(root, {
        jobId: 'job-alpha',
        base: 'a'.repeat(40),
        until: now + 600_000,
        tries: 2,
        minHosts: 3,
        minSubscriptions: 3,
        envelopes,
      });

      registerSharedCaptain(root, 'job-alpha', { captain: 'cap-1', host: 'srv-1', subscription: 'claude:acct-1' });
      registerSharedCaptain(root, 'job-alpha', { captain: 'cap-2', host: 'srv-2', subscription: 'codex:acct-2' });
      registerSharedCaptain(root, 'job-alpha', { captain: 'cap-3', host: 'srv-3', subscription: 'gemini:acct-3' });

      // Duplicate host for an active captain is refused.
      expect(() => registerSharedCaptain(root, 'job-alpha', { captain: 'cap-4', host: 'srv-1', subscription: 'grok:acct-4' })).toThrow();

      const executions = new Map<string, number>();
      let stopCap2 = false;
      let cap2FinishedFirst = false;

      const execFor = (cap: string) => async (group: readonly WorkEnvelope[]) => {
        const answers = [];
        for (const e of group) {
          const id = envelopeId(e);
          executions.set(id, (executions.get(id) ?? 0) + 1);
          if (cap === 'cap-2') {
            if (!cap2FinishedFirst) {
              cap2FinishedFirst = true;
            } else {
              // Deliberately stop cap-2 mid-job before it completes its second piece.
              stopCap2 = true;
              stopSharedCaptain(root, 'job-alpha', 'cap-2', now, 'deliberate stop');
              return [];
            }
          }
          answers.push({ envelope: id, reply: `GRID_RECEIPT ${id}\nD1 proven test-ok\nGRID_END` });
        }
        return answers;
      };

      const [r1, r2, r3] = await Promise.all([
        runSharedCaptain({ root, jobId: 'job-alpha', captain: 'cap-1', places: 1, leaseMs: 60_000, now: () => now, wait: async () => { now += 5; }, execute: execFor('cap-1') }),
        runSharedCaptain({ root, jobId: 'job-alpha', captain: 'cap-2', places: 1, leaseMs: 60_000, now: () => now, wait: async () => { now += 5; }, execute: execFor('cap-2'), shouldStop: () => stopCap2 }),
        runSharedCaptain({ root, jobId: 'job-alpha', captain: 'cap-3', places: 1, leaseMs: 60_000, now: () => now, wait: async () => { now += 5; }, execute: execFor('cap-3') }),
      ]);

      expect(r2.stopped).toBe(true);
      expect(r1.done + r2.done + r3.done).toBe(6);

      // Every piece was completed exactly once; cap-2's unfinished work was finished by cap-1 / cap-3.
      const job = readSharedJob(root, 'job-alpha')!;
      expect(Object.values(job.pieces).every(p => p.status === 'done')).toBe(true);
      expect(Object.values(job.pieces).every(p => p.completions === 1)).toBe(true);

      // Settle receipt twice — HQ writes exactly one receipt.
      const first = settleSharedJobReceipt(root, 'job-alpha', now);
      const second = settleSharedJobReceipt(root, 'job-alpha', now + 10);
      expect(first.written).toBe(true);
      expect(second.written).toBe(false);
      expect(second.alreadyWritten).toBe(true);

      const rows = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      expect(rows.length).toBe(1);
      expect(rows[0].kind).toBe('grid.shared-job');
      expect(rows[0].status).toBe('PASS');
      expect(rows[0].piecesDone).toBe(6);
      expect(rows[0].duplicateWork).toBe(0);
      expect(rows[0].hosts.sort()).toEqual(['srv-1', 'srv-2', 'srv-3']);
      expect(rows[0].subscriptions.sort()).toEqual(['claude:acct-1', 'codex:acct-2', 'gemini:acct-3']);
      expect(rows[0].stoppedCaptains).toEqual(['cap-2']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('same-file groups, lease expiry, late reports, and fail-closed diversity checks', () => {
    const root = mkdtempSync(join(tmpdir(), 'grid-of-grids-edges-'));
    try {
      const e1 = env('shared-1', ['src/shared.ts']);
      const e2 = env('shared-2', ['src/shared.ts']);
      const e3 = env('other-3', ['src/other.ts']);
      const now = 10_000;
      initSharedJob(root, {
        jobId: 'job-edges',
        base: 'b'.repeat(40),
        until: now + 100_000,
        tries: 2,
        minHosts: 3,
        minSubscriptions: 3,
        envelopes: [e1, e2, e3],
      });
      registerSharedCaptain(root, 'job-edges', { captain: 'c1', host: 'h1', subscription: 's1' });
      registerSharedCaptain(root, 'job-edges', { captain: 'c2', host: 'h2', subscription: 's2' });

      // Same-file group [e1, e2] is claimed together by c1; c2 gets only e3.
      const claim1 = claimSharedWork(root, 'job-edges', 'c1', { now, leaseMs: 1_000, maxGroups: 1 });
      expect(claim1.claimed.map(e => envelopeId(e))).toEqual([envelopeId(e1), envelopeId(e2)]);

      const claim2 = claimSharedWork(root, 'job-edges', 'c2', { now, leaseMs: 5_000, maxGroups: 1 });
      expect(claim2.claimed.map(e => envelopeId(e))).toEqual([envelopeId(e3)]);

      // After lease expiry, c2 can reclaim [e1, e2]; c1's late report is rejected.
      const claim2b = claimSharedWork(root, 'job-edges', 'c2', { now: now + 2_000, leaseMs: 5_000, maxGroups: 1 });
      expect(claim2b.claimed.length).toBe(2);
      expect(reportSharedPiece(root, 'job-edges', {
        captain: 'c1',
        envelopeId: envelopeId(e1),
        leaseEpoch: claim1.leaseEpoch,
        settled: 'taken',
      })).toBe('late');

      // Complete all pieces using only 2 hosts/subscriptions: receipt must NOT be written (minHosts=3, minSubscriptions=3).
      for (const e of [e1, e2]) {
        expect(recordSharedExecution(root, 'job-edges', 'c2', envelopeId(e), claim2b.leaseEpoch)).toBe(true);
        expect(reportSharedPiece(root, 'job-edges', { captain: 'c2', envelopeId: envelopeId(e), leaseEpoch: claim2b.leaseEpoch, settled: 'taken' })).toBe('accepted');
      }
      expect(recordSharedExecution(root, 'job-edges', 'c2', envelopeId(e3), claim2.leaseEpoch)).toBe(true);
      expect(reportSharedPiece(root, 'job-edges', { captain: 'c2', envelopeId: envelopeId(e3), leaseEpoch: claim2.leaseEpoch, settled: 'taken' })).toBe('accepted');

      // Duplicate report on already-done piece returns 'already-done'.
      expect(reportSharedPiece(root, 'job-edges', { captain: 'c2', envelopeId: envelopeId(e3), leaseEpoch: claim2.leaseEpoch, settled: 'taken' })).toBe('already-done');

      const settled = settleSharedJobReceipt(root, 'job-edges', now + 3_000);
      expect(settled.written).toBe(false);
      expect(settled.reason).toContain('insufficient diversity');

      // Incomplete job fails closed.
      initSharedJob(root, {
        jobId: 'job-incomplete',
        base: 'c'.repeat(40),
        until: now + 100_000,
        tries: 1,
        minHosts: 1,
        minSubscriptions: 1,
        envelopes: [e1],
      });
      expect(settleSharedJobReceipt(root, 'job-incomplete', now).reason).toBe('incomplete');

      // Stuck piece fails closed.
      registerSharedCaptain(root, 'job-incomplete', { captain: 'c1', host: 'h1', subscription: 's1' });
      const stuckClaim = claimSharedWork(root, 'job-incomplete', 'c1', { now, leaseMs: 5_000, maxGroups: 1 });
      expect(reportSharedPiece(root, 'job-incomplete', { captain: 'c1', envelopeId: envelopeId(e1), leaseEpoch: stuckClaim.leaseEpoch, settled: 'again' })).toBe('stuck');
      const stuckSettle = settleSharedJobReceipt(root, 'job-incomplete', now + 10);
      expect(stuckSettle.written).toBe(false);
      expect(stuckSettle.reason).toBe('has stuck pieces');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
