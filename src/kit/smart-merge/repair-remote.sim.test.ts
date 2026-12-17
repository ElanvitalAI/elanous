import { describe, expect, test } from 'bun:test';
import { inParallel, loadRepairPolicy, remoteRepairArgv, repairPlacement } from './repair-lane.js';

const remote = { dir: 'repo', seat: 'OP', capacity: () => 1 };
const target = { pr: 1, branch: 'topic', head: 'a'.repeat(40) };
const ok = { status: 0, stdout: JSON.stringify({ ...target, result: 'up-to-date', why: 'current' }) };

describe('remote repair dispatch', () => {
  test('shipped policy defers without room and never starts a local repair', async () => {
    expect(loadRepairPolicy()?.mergeOn).toBe('remote');
    let calls = 0;
    const pool = repairPlacement([], { ...remote, run: async () => { calls++; return ok; } });
    expect([pool.parallel, (await pool.repair(target)).result, calls]).toEqual([0, 'transient', 0]);
  });

  test('unequal room, duplicate hosts and out-of-order completion', async () => {
    const active = new Map<string, number>();
    const peak = new Map<string, number>();
    const pool = repairPlacement(['a', 'b', 'b'], { ...remote, capacity: h => h === 'a' ? 1 : 2, run: async argv => {
      const h = argv[5]!;
      const n = (active.get(h) ?? 0) + 1;
      active.set(h, n);
      peak.set(h, Math.max(peak.get(h) ?? 0, n));
      await Bun.sleep(h === 'a' ? 10 : 1);
      active.set(h, active.get(h)! - 1);
      return ok;
    } });
    const rows = await inParallel(Array(12).fill(target), pool.parallel, t => pool.repair(t));
    expect([pool.parallel, peak.get('a'), peak.get('b'), rows.filter(r => r.result === 'up-to-date').length]).toEqual([3, 1, 2, 12]);
  });

  test('all hosts lost releases waiting jobs with transient outcomes', async () => {
    const pool = repairPlacement(['a', 'b'], { ...remote, run: async () => { throw new Error('lost'); } });
    const rows = await Promise.all([pool.repair(target), pool.repair(target), pool.repair(target)]);
    expect(rows.map(r => r.result)).toEqual(['transient', 'transient', 'transient']);
  });

  test('reject receipts for another PR or another head before redecision', async () => {
    for (const mismatch of [{ pr: 2 }, { head: 'b'.repeat(40) }]) {
      const pool = repairPlacement(['a'], { ...remote, run: async () => ({
        status: 0, stdout: JSON.stringify({ ...target, result: 'repaired', why: 'ok', newHead: 'c'.repeat(40), receipt: { kept: true }, ...mismatch }),
      }) });
      const row = await pool.repair(target);
      expect([row.pr, row.head, row.result, row.newHead, row.receipt]).toEqual([1, 'a'.repeat(40), 'transient', undefined, undefined]);
    }
  });

  test('③ ssh argv: the host checkout · the lane seat · `--here` · quoted', () => {
    const argv = remoteRepairArgv('msb1', 'source/elanous-agent', 'TRAIN-MANAGER', ['land', 'repair', 'one', '44010', '--branch', "it's", '--here'], 10);
    expect(argv.slice(0, 6)).toEqual(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'msb1']);
    expect(argv[6]).toBe(`zsh -lc 'cd '\\''source/elanous-agent'\\'' && ELANOUS_TRACK='\\''TRAIN-MANAGER'\\'' elanous '\\''land'\\'' '\\''repair'\\'' '\\''one'\\'' '\\''44010'\\'' '\\''--branch'\\'' '\\''it'\\''\\'\\'''\\''s'\\'' '\\''--here'\\'''`);
  });
});
