import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { terminateMissionProcessTree } from '../../../agent-mission/driver.js';
import { withHandActionLease } from '../../../kit/elan-resident/hand-action-lease.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { terminateGraceMs } from '../../../shell-primitive/terminate-tree.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { driveRealTick } from './run-doctor-act-zero.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/loop-agent/run-doctor-act-zero.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/loop-agent/run-doctor-act-zero.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('RUN-DOCTOR-ACT-ZERO-1 sim-world conformance', () => {
  test('seed 1 passes on legacy and graph engines', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-rd-act-zero-s1-'));
    temps.push(runDir);
    const out = await runSimWorldPackInProcess({
      world: 'loop-agent',
      packRoot: PACK_ROOT,
      only: 'RUN-DOCTOR-ACT-ZERO',
      seed: 1,
      engine: 'both',
      expectFile: SHARD_EXPECT,
      expectBaseFile: null,
      runDir,
    });
    if (out.rows.some((r) => r.actual !== 'pass')) throw new Error(JSON.stringify(out.rows, null, 2));
    expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
      'legacy:pass:pass',
      'graph:pass:pass',
    ]);
  }, 30_000);

  test('RUN-DOCTOR-ACT-ZERO is registered green in its own pack and expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('RUN-DOCTOR-ACT-ZERO');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['loop-agent/RUN-DOCTOR-ACT-ZERO']?.expect).toBe('green');
  });

  test.each([1, 3, 5])('overlapping re-tick bursts of size %i all skip via real CLI without writing state or last-tick', async (burstSize) => {
    const root = mkdtempSync(join(tmpdir(), `sim-rd-burst-${burstSize}-`));
    temps.push(root);
    const home = agentHome(root, 'run-doctor');
    mkdirSync(home, { recursive: true });
    const stateBefore = JSON.stringify({ ticks: burstSize, marker: `burst-${burstSize}` });
    writeFileSync(join(home, 'state.json'), stateBefore);

    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const holderStartedAt = new Date();
    const holder = runLockedTick(home, async () => {
      started.resolve();
      await held.promise;
      return { at: 'holder' };
    }, () => holderStartedAt);
    await started.promise;

    try {
      for (let i = 0; i < burstSize; i += 1) {
        const res = await driveRealTick(root);
        expect(res.code).toBe(0);
        // fd7eceb72e: a skipped tick identifies the live holder instead of reporting an opaque skip.
        const skipped = JSON.parse(res.out) as { skipped: string; holder: { pid: number; startedAt: string; ageSec: number } };
        expect(skipped).toEqual({
          skipped: 'tick-running',
          holder: { pid: process.pid, startedAt: holderStartedAt.toISOString(), ageSec: expect.any(Number) },
        });
        expect(Number.isInteger(skipped.holder.ageSec)).toBe(true);
        expect(skipped.holder.ageSec).toBeGreaterThanOrEqual(0);
        expect(existsSync(join(home, 'last-tick.json'))).toBe(false);
        expect(readFileSync(join(home, 'state.json'), 'utf8')).toBe(stateBefore);
      }
    } finally {
      held.resolve();
      await holder;
    }
  }, 30_000);

  test.each<{ name: string; table: string; stubborn: number[]; expectedOrder: number[]; expectedGrace: number }>([
    {
      name: 'single root exits on SIGTERM (0 stubborn)',
      table: '10 1\n',
      stubborn: [],
      expectedOrder: [10],
      expectedGrace: 0,
    },
    {
      name: '3-node fanout with 1 stubborn leaf',
      table: '10 1\n11 10\n12 10\n',
      stubborn: [11],
      expectedOrder: [11, 12, 10],
      expectedGrace: terminateGraceMs('agent-mission'),
    },
    {
      name: '5-node nested tree with multiple stubborn descendants',
      table: '10 1\n11 10\n12 10\n13 11\n14 13\n',
      stubborn: [14, 12],
      expectedOrder: [14, 13, 11, 12, 10],
      expectedGrace: terminateGraceMs('agent-mission'),
    },
  ])('hung-PID ladder scales across independent process tree sizes: $name', async ({ table, stubborn, expectedOrder, expectedGrace }) => {
    const stubbornSet = new Set(stubborn);
    const alive = new Set(expectedOrder);
    const sent: Array<[number, string | number]> = [];
    let waited = 0;
    let clock = 0;

    const pids = await terminateMissionProcessTree(10, {
      processTable: () => table,
      signal: (pid, signal) => {
        sent.push([pid, signal]);
        if (signal === 0) {
          if (!alive.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
          return;
        }
        if (signal === 'SIGKILL' || (signal === 'SIGTERM' && !stubbornSet.has(pid))) alive.delete(pid);
      },
      now: () => clock,
      wait: async (ms) => { waited += ms; clock += ms; },
    });

    expect(pids).toEqual(expectedOrder);
    expect(sent.filter(([, s]) => s === 'SIGTERM').map(([pid]) => pid)).toEqual(expectedOrder);
    expect(sent.filter(([, s]) => s === 'SIGKILL').map(([pid]) => pid)).toEqual(stubborn);
    expect(waited).toBe(expectedGrace);
  });

  test('hand lease contention blocks the held seat across quiet window while another seat proceeds, then allows re-acquisition after expiry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-rd-lease-'));
    temps.push(root);
    const t0 = new Date('2026-12-11T00:00:00Z');
    let innerHeldReason: string | undefined;
    let otherSeatRan = false;
    let reacquiredAfterExpiry = false;

    const outer = await withHandActionLease(root, 'HAND-T8', t0, async () => {
      const contended = await withHandActionLease(root, 'HAND-T8', t0, async () => {});
      if (!contended.acquired) innerHeldReason = contended.reason;
      const other = await withHandActionLease(root, 'HAND-T9', t0, async () => { otherSeatRan = true; });
      expect(other.acquired).toBe(true);
    });
    expect(outer.acquired).toBe(true);
    expect(innerHeldReason).toBe('HAND-T8: hand action lease is held');
    expect(otherSeatRan).toBe(true);

    const duringQuiet = await withHandActionLease(root, 'HAND-T8', new Date(t0.getTime() + 1000), async () => {});
    expect(duringQuiet).toEqual({ acquired: false, reason: 'HAND-T8: hand action lease is held' });

    const afterExpiry = await withHandActionLease(root, 'HAND-T8', new Date(t0.getTime() + 600_000), async () => { reacquiredAfterExpiry = true; });
    expect(afterExpiry.acquired).toBe(true);
    expect(reacquiredAfterExpiry).toBe(true);
  });
});
