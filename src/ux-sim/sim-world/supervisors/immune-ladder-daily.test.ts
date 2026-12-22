import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { dailyDrillPath, runDailyLadder } from '../../../kit/chaos-drill/daily.js';
import { runSimWorlds } from '../kernel.js';

const scene = 'GOAL-IMMUNE-LADDER-L1-L5-DRILL-DAILY-PROOF';
test('daily ladder scene runs the actual kit entry with pinned expectations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-daily-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root, runId: 'immune-daily', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(2);
    expect(result.ok).toBe(true);
    for (const row of result.scenarios) expect(row.verdict).toBe('pass');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('a broken injector remains red while the remaining daily levels run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-daily-fault-'));
  try {
    const catalog = loadChaosCatalog();
    const broken = { ...catalog, monkeys: catalog.monkeys.map(m => m.id === 'trigger.stale-marker'
      ? { ...m, door: 'none' as const, gap: 'Synthetic missing healer' } : m) };
    const result = await runDailyLadder(broken, root, new Date('2026-12-21T06:20:00Z'));
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe('fail');
    expect(result.result.rows).toHaveLength(5);
    expect(result.result.rows[0]!.result?.reason).toBe('no-healer-door');
    expect(result.result.rows[4]!.result?.monkey).toBe('memory.wrong-lesson-discarded');
    expect(JSON.parse(readFileSync(dailyDrillPath(root), 'utf8'))).toEqual(result.result);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
