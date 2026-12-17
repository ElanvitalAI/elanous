// RUN-DOCTOR-ACT-ZERO (12-09): a second tick of the same agent (homeostasis inner re-tick at 10:26:11Z while the 10:23Z tick
// was still acting) read state before the first wrote it → false «acted-0» and «hand action lease is held» against itself.
// The CLI tick door now runs every agent through runLockedTick: a busy home skips the second tick instead of doubling it.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLockedTick, type TickHolder } from './locked-tick.js';

describe('runLockedTick — one tick per agent home', () => {
  test('a tick that starts while another runs is skipped; the first writes last-tick.json', async () => {
    const home = mkdtempSync(join(tmpdir(), 'locked-tick-'));
    let release!: () => void;
    const first = runLockedTick(home, () => new Promise<{ at: string; acted: string[] }>(res => { release = () => res({ at: 'x', acted: ['retarget-hand:stall:HAND-03'] }); }));
    const second = await runLockedTick(home, async () => ({ at: 'y', acted: ['restart-hand:stall:HAND-T8'] }));
    expect(second).toMatchObject({ skipped: 'tick-running', holder: { pid: process.pid } });
    expect('stale' in second).toBe(false);
    release();
    const done = await first;
    expect('skipped' in done).toBe(false);
    expect(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')).acted).toEqual(['retarget-hand:stall:HAND-03']);
    // the lock is released with the tick: the next one runs
    expect('skipped' in await runLockedTick(home, async () => ({ at: 'z' }))).toBe(false);
  });

  // TICK-RECORD-NO-CLOBBER (12-14 · judge-butler last-tick.json = {"at"} only → greens_per_hour · judge_queue_median_wait ·
  // frozen_hands · live_wait_cells «모름»): the judge-butler.tick runner saves its full report, the listed door returned {at}.
  test('a report the body wrote during this tick survives the wrapper return; an earlier tick file does not leak keys', async () => {
    const home = mkdtempSync(join(tmpdir(), 'locked-tick-own-'));
    const file = join(home, 'last-tick.json');
    writeFileSync(file, JSON.stringify({ at: '2026-12-14T09:00:00.000Z', kpi: { greensLastHour: 99 }, oldOnly: true }));
    utimesSync(file, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
    await runLockedTick(home, async () => {
      writeFileSync(file, JSON.stringify({ at: 'body', kpi: { greensLastHour: 3, judgeQueueMedianWaitMin: 12, liveWaitCells: 2 }, frozenHands: 0, budget: { tickSec: 52 } }));
      return { at: new Date().toISOString() };
    }, () => new Date('2026-12-14T09:55:18.075Z'));
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    expect(kept).toEqual({ at: '2026-12-14T09:55:18.075Z', kpi: { greensLastHour: 3, judgeQueueMedianWaitMin: 12, liveWaitCells: 2 }, frozenHands: 0, budget: { tickSec: 52 } });
    // review r1 must-fix: a rewrite that keeps the SAME mtime (atomic tmp + rename, mtime pinned back) is still this tick's report
    const pinned = new Date(Date.now() - 600_000);
    utimesSync(file, pinned, pinned);
    await runLockedTick(home, async () => {
      const tmp = `${file}.body.tmp`;
      writeFileSync(tmp, JSON.stringify({ at: 'body', kpi: { greensLastHour: 4 }, scaleQueue: [{ cell: 'CELL-A', reason: 'sign' }] }));
      utimesSync(tmp, pinned, pinned);
      renameSync(tmp, file);
      return { at: 'x' };
    }, () => new Date('2026-12-14T10:00:00.000Z'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ at: '2026-12-14T10:00:00.000Z', kpi: { greensLastHour: 4 }, scaleQueue: [{ cell: 'CELL-A', reason: 'sign' }] });
    // review r2: an IN-PLACE rewrite keeping inode · size · mtime (same-length bytes, mtime pinned back) is still this tick's report
    const same = JSON.stringify({ at: 'body', kpi: { greensLastHour: 5 } });
    writeFileSync(file, JSON.stringify({ at: 'body', kpi: { greensLastHour: 6 } }));
    utimesSync(file, pinned, pinned);
    await runLockedTick(home, async () => { writeFileSync(file, same); utimesSync(file, pinned, pinned); return { at: 'x' }; }, () => new Date('2026-12-14T10:01:00.000Z'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ at: '2026-12-14T10:01:00.000Z', kpi: { greensLastHour: 5 } });
    // review r4: an earlier file whose `at` lies in the FUTURE (clock skew) and a body that writes nothing → replaced, not merged
    writeFileSync(file, JSON.stringify({ at: new Date(Date.now() + 3_600_000).toISOString(), kpi: { greensLastHour: 9 }, scaleQueue: [{ cell: 'OLD' }] }));
    utimesSync(file, pinned, pinned);
    await runLockedTick(home, async () => ({ at: 'x' }), () => new Date('2026-12-14T10:02:00.000Z'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ at: '2026-12-14T10:02:00.000Z' });
    // a body that writes nothing this tick: the earlier report is replaced, not merged (no stale KPI carried forward)
    utimesSync(file, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
    await runLockedTick(home, async () => ({ at: 'x', acted: [] as string[] }), () => new Date('2026-12-14T10:05:00.000Z'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ at: '2026-12-14T10:05:00.000Z', acted: [] });
  });

  test('the loop-agent tick door locks every agent, not only train-manager', () => {
    const src = readFileSync(resolve(import.meta.dir, '../../loop-agent/tick-cli.ts'), 'utf8'); // ORGAN-TARGET r1d: the tick door body (cli.ts wraps it)
    // RUN-DOCTOR-ACT-ZERO-1 (#45016) moved the lock in front of the timeout-policy walk: one runLockedTick over the agent home for
    // the listed (v3) and the v2 door alike — the literal pinned the pre-#45016 one-liner and failed on main since
    expect(src).toContain("const home = agentHome(stateRoot, id);");
    expect(src).toContain('const tick = await tickLock.runLockedTick(home, async () => {');
    expect(src).toContain('if (tick.stale) p.setExitCode(1);');
    // TRAIN-MANAGER-RETRY-WAIT-STALL-1209: a busy probe must not return before runLockedTick. That return exited 0
    // with no holder and no GUARDIAN card, so a lock past the run timeout looked like a successful skip.
    expect(src).not.toContain("probe.exec('BEGIN IMMEDIATE')");
    expect(src).not.toContain('tick skipped because a tick is already running.`);\n    return');
    expect(src).not.toContain("id === 'train-manager'\n        ? await");
    expect(existsSync(resolve(import.meta.dir, 'locked-tick.ts'))).toBe(true);
  });

  // TRAIN-MANAGER-RETRY-WAIT-STALL-1209 scene (12-09 22:40 KST): the 13:0xZ tick held the lock ~40 min (past its 1200 s run
  // timeout) and trigger runs 13:25Z · 13:45Z skipped in 0.05 s as `ok` — last-tick stayed 12:59Z with nobody told.
  test('a holder past the run timeout makes the skip stale and alerts once per skipped run; a young holder does not', async () => {
    const home = mkdtempSync(join(tmpdir(), 'locked-tick-stale-'));
    let release!: () => void;
    const t0 = Date.parse('2026-12-09T13:00:00.000Z');
    let clock = t0;
    const now = () => new Date(clock);
    const first = runLockedTick(home, () => new Promise<{ at: string }>(res => { release = () => res({ at: 'x' }); }), now);
    const alerts: TickHolder[] = [];
    // 10 min in: a normal long tick — skip, not stale, no alert
    clock = t0 + 10 * 60_000;
    const young = await runLockedTick(home, async () => ({ at: 'y' }), now, { staleSec: 1200, onStale: h => alerts.push(h) });
    expect(young).toMatchObject({ skipped: 'tick-running', holder: { ageSec: 600 } });
    expect('stale' in young).toBe(false);
    expect(alerts).toHaveLength(0);
    // 40 min in (the 12-09 shape): stale → the CLI fails the run and GUARDIAN is carded (appendOnce key = pid ⊕ start)
    clock = t0 + 40 * 60_000;
    const old = await runLockedTick(home, async () => ({ at: 'z' }), now, { staleSec: 1200, onStale: h => alerts.push(h) });
    expect(old).toMatchObject({ skipped: 'tick-running', stale: true, holder: { pid: process.pid, startedAt: '2026-12-09T13:00:00.000Z', ageSec: 2400 } });
    expect(alerts).toEqual([{ pid: process.pid, startedAt: '2026-12-09T13:00:00.000Z', ageSec: 2400 }]);
    // an alert that throws never turns the skip into a crash
    const thrown = await runLockedTick(home, async () => ({ at: 'w' }), now, { staleSec: 1200, onStale: () => { throw new Error('msg store down'); } });
    expect(thrown).toMatchObject({ skipped: 'tick-running', stale: true });
    release();
    expect('skipped' in await first).toBe(false);
  });

  test('edge: no staleSec (old callers) never marks stale · an unreadable holder file is a plain skip', async () => {
    const home = mkdtempSync(join(tmpdir(), 'locked-tick-edge-'));
    let release!: () => void;
    const first = runLockedTick(home, () => new Promise<{ at: string }>(res => { release = () => res({ at: 'x' }); }), () => new Date(Date.parse('2026-12-09T00:00:00Z')));
    const noBound = await runLockedTick(home, async () => ({ at: 'y' }));
    expect('stale' in noBound).toBe(false);
    writeFileSync(join(home, 'tick-holder.json'), '{not json');
    const corrupt = await runLockedTick(home, async () => ({ at: 'z' }), () => new Date(), { staleSec: 1 });
    expect(corrupt).toEqual({ skipped: 'tick-running' });
    release();
    await first;
  });
});
