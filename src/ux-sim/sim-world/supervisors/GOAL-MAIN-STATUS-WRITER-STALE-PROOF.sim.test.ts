// Process lifecycle N/A (setsid, double-fork, sync-busy, reaper, Windows, inherited fd).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { liveDeps as silenceDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';

test('GOAL-MAIN-STATUS-WRITER-STALE-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-status-'));
  try {
    const key = 'main-red.yaml#status_max_age_min';
    expect((await setOpsValue({ key, value: 7, by: 'OP', why: 'synthetic writer outage' }, { stateRoot: root })).ok).toBeTrue();
    let now = new Date('2026-12-21T00:00:00Z');
    const clock = () => now;
    let head = 'a'.repeat(40);
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, clock);
    const green = { rc: 0, out: '' };
    let check = async () => green;
    const manager = liveDeps(root, undefined, { verifier: { gate, ready: () => true, clock, check: () => check() } });
    const watcher = silenceDeps(root, 'SILENCE-WATCH', undefined, undefined, () => head);
    const watch = () => watcher.mainRed!(now);
    const tick = () => manager.mainRed!(now, []);
    const status = () => mainStatus(root, now, head).row;
    const kpi = () => JSON.parse(readFileSync(join(root, 'land-graph/main-red-kpi.json'), 'utf8'));
    await tick();
    expect(status()).toMatchObject({ head, status: 'green', checkedAt: now.toISOString() });
    const first = status();
    now = new Date(+now + 5 * 60_000);
    await tick();
    expect(status()?.checkedAt).not.toBe(first?.checkedAt);
    head = 'b'.repeat(40);
    expect(watch()?.status).toBe('stale');
    expect(kpi().breaches).toEqual([]); // Moved tip after measured GREEN is information, pending refresh.
    check = async () => ({ rc: 1, out: 'RATCHET_TEST (fail) writer fixture' });
    await tick();
    const red = status();
    expect(red).toMatchObject({ head, status: 'red', ratchetNames: ['writer fixture'] });
    head = 'c'.repeat(40);
    now = new Date(+now + 60_000);
    await tick();
    expect(status()).toMatchObject({ head, redSince: red!.redSince, goalId: red!.goalId });
    head = 'd'.repeat(40);
    check = async () => green;
    await tick();
    expect(status()).toMatchObject({ head, status: 'green', failingChecks: [] });
    expect(kpi().main_red_to_green_min).toBe(1);

    // Stop the manager. Only the independent watcher runs at and beyond the ledger boundary.
    now = new Date(+now + 7 * 60_000);
    expect(watch()?.silent).toBeFalse();
    now = new Date(+now + 1);
    expect(watch()).toMatchObject({ silent: true, status: 'stale' });
    expect(kpi().main_red_to_green_min).toBeUndefined();
    const lines = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8').trim().split('\n');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ head, kpi: 'main_status_stale', target: 7 });
    check = async () => ({ rc: 124, out: '' });
    await tick();
    expect(kpi().breaches).toEqual(['main_status_stale']);
    const before = status();
    check = async () => { head = 'e'.repeat(40); return green; };
    await tick();
    expect(status()).toMatchObject({ head: before!.head, status: 'green', checkedAt: now.toISOString() }); // Finished ancestor measurement remains evidence.
    check = async () => green;
    await tick();
    expect(status()?.head).toBe(head);
    expect(kpi().breaches).not.toContain('main_status_stale');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
