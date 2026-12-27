import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertControlPlaneWriteFenced,
  ControlPlaneFenceError,
  controlPlaneFencePath,
  fenceControlPlaneWrite,
  readControlPlaneFence,
} from './fence.js';
import { appendLedger, readLedger } from '../land-graph/land-graph.js';
import { enqueueCanonical, fileQueueStore } from '../land-graph/train/queue.js';

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'cp-fence-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('CONTROL-PLANE-FENCED-WRITES', () => {
  test('enforces monotonic HQ lease generation across ledger-row, merge, and queue-file writes', () => {
    withTempDir(dir => {
      const first = fenceControlPlaneWrite({ kind: 'ledger-row', generation: 1, stateRoot: dir, holder: 'leader-a' });
      expect(first).toEqual({ ok: true, kind: 'ledger-row', generation: 1, latestGeneration: 1 });

      const repeat = fenceControlPlaneWrite({ kind: 'queue-file', generation: 1, stateRoot: dir, holder: 'leader-a' });
      expect(repeat).toEqual({ ok: true, kind: 'queue-file', generation: 1, latestGeneration: 1 });

      const promoted = fenceControlPlaneWrite({ kind: 'merge', generation: 2, stateRoot: dir, holder: 'leader-b' });
      expect(promoted).toEqual({ ok: true, kind: 'merge', generation: 2, latestGeneration: 2 });

      const stale = fenceControlPlaneWrite({ kind: 'ledger-row', generation: 1, stateRoot: dir, holder: 'leader-a' });
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.reason).toContain('stale generation 1 < latest 2');
      }
      expect(readControlPlaneFence(controlPlaneFencePath(dir))).toMatchObject({
        ok: true,
        state: { latestGeneration: 2, holder: 'leader-b' },
      });
    });
  });

  test('fails closed on missing, zero, negative, or corrupt fence state without mutating state', () => {
    withTempDir(dir => {
      for (const badGen of [undefined, null, 0, -1, 1.5, Number.NaN]) {
        const res = fenceControlPlaneWrite({ kind: 'merge', generation: badGen as number | null | undefined, stateRoot: dir });
        expect(res.ok).toBe(false);
      }

      const fenceFile = controlPlaneFencePath(dir);
      mkdirSync(join(dir, 'hq'), { recursive: true });
      writeFileSync(fenceFile, '{broken');
      const corrupt = fenceControlPlaneWrite({ kind: 'queue-file', generation: 3, stateRoot: dir });
      expect(corrupt.ok).toBe(false);
      if (!corrupt.ok) expect(corrupt.reason).toContain('corrupt JSON');
      expect(readFileSync(fenceFile, 'utf8')).toBe('{broken');

      writeFileSync(fenceFile, '');
      const empty = fenceControlPlaneWrite({ kind: 'ledger-row', generation: 3, stateRoot: dir });
      expect(empty.ok).toBe(false);
      if (!empty.ok) expect(empty.reason).toContain('empty');
    });
  });

  test('appendLedger and fileQueueStore carry generation and reject lower generations', () => {
    withTempDir(dir => {
      const queueFile = join(dir, 'hq-lane.queue');
      writeFileSync(queueFile, '');
      writeFileSync(`${queueFile}.lk`, '');
      writeFileSync(`${queueFile}.lock`, '');

      expect(enqueueCanonical(queueFile, { pr: 101, note: 'gen-2' }, { stateRoot: dir, generation: 2 }).ok).toBe(true);
      expect(readFileSync(queueFile, 'utf8')).toContain('# hq-lease-generation: 2\n101|gen-2\n');
      expect(fileQueueStore(queueFile, `${queueFile}.lk`, { stateRoot: dir }).read()).toEqual([{ pr: 101, note: 'gen-2' }]);

      const staleQueue = enqueueCanonical(queueFile, { pr: 102, note: 'gen-1' }, { stateRoot: dir, generation: 1 });
      expect(staleQueue.ok).toBe(false);
      expect(readFileSync(queueFile, 'utf8')).not.toContain('102|gen-1');

      appendLedger(dir, { at: '2026-12-25T00:00:00Z', pr: 101, head: 'a'.repeat(40), mode: 'live', event: 'landed', generation: 2 });
      expect(() => appendLedger(dir, {
        at: '2026-12-25T00:00:01Z', pr: 101, head: 'a'.repeat(40), mode: 'live', event: 'landed', generation: 1,
      })).toThrow(ControlPlaneFenceError);
      expect(readLedger(dir)).toHaveLength(1);
    });
  });

  test('assertControlPlaneWriteFenced throws ControlPlaneFenceError on rejection', () => {
    withTempDir(dir => {
      assertControlPlaneWriteFenced({ kind: 'merge', generation: 4, stateRoot: dir });
      expect(() => assertControlPlaneWriteFenced({ kind: 'merge', generation: 3, stateRoot: dir })).toThrow(ControlPlaneFenceError);
    });
  });
});
