// RUN-DOCTOR-ACT-ZERO (12-09): a second tick of the same agent (homeostasis inner re-tick at 10:26:11Z while the 10:23Z tick
// was still acting) read state before the first wrote it → false «acted-0» and «hand action lease is held» against itself.
// The CLI tick door now runs every agent through runLockedTick: a busy home skips the second tick instead of doubling it.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

  test('the loop-agent tick door locks every agent, not only train-manager', () => {
    const src = readFileSync(resolve(import.meta.dir, '../../loop-agent/cli.ts'), 'utf8');
    expect(src).toContain("const tick = await (await import('../kit/tick-lock/locked-tick.js')).runLockedTick(agentHome(stateRoot, id), run, () => new Date(), {");
    expect(src).toContain('if (tick.stale) process.exitCode = 1;');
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
