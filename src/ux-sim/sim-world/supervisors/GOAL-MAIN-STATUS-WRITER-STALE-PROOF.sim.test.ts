// Process lifecycle N/A (setsid, double-fork, sync-busy, reaper, Windows, inherited fd).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { liveDeps as silenceDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { greenMainHead } from '../../../cli/rail-ledger-cli.js';
import { readMainRedSilence } from '../../../kit/silence-sources/index.js';
import { closeRatchetIncident, saveIncident } from '../../../land-graph/train/main-red-state.js';
import { refreshMain, serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { failures } from '../../../kit/failure-inbox/index.js';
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

for (const rc of [0, 1]) test('MAIN-GREEN-MEASURED: a merged repair asks for a check, and only the check (rc ' + rc + ') decides the colour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-measured-'));
  try {
    const now = new Date('2026-12-22T02:00:00Z'), head = 'b'.repeat(40);
    const row = () => mainStatus(root, now, head);
    saveIncident(root, { status: 'red', head: 'a'.repeat(40), checkedAt: now.toISOString(), redSince: now.toISOString(), failingChecks: ['ratchet'], fixPr: 7 });
    expect(closeRatchetIncident(root, 7, head, now)).toBeTrue();
    expect(row()).toMatchObject({ stale: true, movedGreen: false, row: { status: 'verify', head } });
    expect(greenMainHead(root)).toBeNull();
    expect(readMainRedSilence(root, now)).toMatchObject({ status: 'stale', silent: false, summary: expect.stringContaining('재확인 필요') });
    expect(readMainRedSilence(root, new Date(+now + 24 * 3_600_000))?.silent).toBeTrue();
    // The next poll measures main, because an unmeasured repair is stale.
    let checks = 0;
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
    await refreshMain(root, { gate, ready: () => true, clock: () => now,
      check: async () => { checks++; return { rc, out: rc ? 'RATCHET_TEST (fail) still broken' : '' }; } } as never);
    expect(checks).toBe(1);
    expect(row().row).toMatchObject({ status: rc ? 'red' : 'green', head, checkedAt: now.toISOString() });
    expect(greenMainHead(root)).toBe(rc ? null : head);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('MAIN-GREEN-MEASURED: an old green row without a measurement is not a rail target', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-measured-'));
  try {
    saveIncident(root, { status: 'green', head: 'b'.repeat(40), failingChecks: [] });
    expect(greenMainHead(root)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('MAIN-RED-MOVED-TIP: a RED measured while main moved is written with its commit, and the new tip is measured at once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-moved-'));
  let stop: (() => Promise<void>) | undefined;
  try {
    const now = new Date('2026-12-22T02:46:00Z'), sha = (c: string) => c.repeat(40);
    let head = sha('a');
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
    saveIncident(root, { status: 'green', head: sha('9'), checkedAt: now.toISOString(), failingChecks: [] });
    const checks: string[] = [], third = Promise.withResolvers<void>();
    const seen: unknown[] = [];
    stop = serveMainStatus(root, { gate, ready: () => true, clock: () => now, check: async (h: string) => {
      checks.push(h); seen.push(mainStatus(root, now, h).row);
      if (checks.length === 3) { third.resolve(); return { rc: 0, out: '' }; }
      head = sha(checks.length === 1 ? 'b' : 'c'); // a landing during the check
      return { rc: 1, out: 'RATCHET_TEST (fail) placement consumers' };
    } } as never);
    await Promise.race([third.promise, Bun.sleep(10_000)]); // the poll period is 30 s
    await stop(); stop = undefined;
    expect(checks).toEqual([sha('a'), sha('b'), sha('c')]);
    expect(seen).toMatchObject([{ status: 'green', head: sha('9') }, { status: 'red', head: sha('a'), ratchetNames: ['placement consumers'] },
      { status: 'red', head: sha('b'), incidentHead: sha('a') }]);
    expect(mainStatus(root, now, head)).toMatchObject({ status: 'green', row: { head: sha('c') } });
  } finally { await stop?.(); rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('MAIN-RED-MOVED-TIP: a repair that merged during the check is not reopened by the older RED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-moved-'));
  try {
    const now = new Date('2026-12-22T02:46:00Z'), fixed = 'b'.repeat(40);
    let head = 'a'.repeat(40);
    saveIncident(root, { status: 'red', head, checkedAt: new Date(+now - 60_000 * 9).toISOString(), redSince: now.toISOString(), failingChecks: ['ratchet'], fixPr: 7 });
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
    await refreshMain(root, { gate, ready: () => true, clock: () => now, check: async () => {
      head = fixed; closeRatchetIncident(root, 7, fixed, now);
      return { rc: 1, out: 'RATCHET_TEST (fail) old failure' };
    } } as never);
    expect(mainStatus(root, now, head).row).toMatchObject({ status: 'verify', head: fixed });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

for (const [scene, names, launched] of [['the same name', ['placement', 'placement', 'placement', 'placement'], 1], ['two different names', ['placement', 'locks'], 0],
  ['one RED', ['placement'], 0], ['a GREEN between', ['placement', '', 'placement'], 0]] as const) test('MAIN-RED-REPEAT-REPAIR: main moves during every check · ' + scene + ' → ' + launched + ' repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-repeat-')), prev = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const now = new Date('2026-12-22T02:46:00Z'), sha = (n: number) => n.toString(16).padStart(40, '0');
    let tip = 1;
    const gate = mainRatchetGate(root, () => sha(tip), async () => [], undefined, undefined, undefined, () => now);
    for (const name of names) await refreshMain(root, { gate, ready: () => true, clock: () => now, check: async () => {
      tip++;
      return { rc: name ? 1 : 0, out: name && 'RATCHET_TEST (fail) ' + name };
    } } as never);
    expect(failures(root).filter(f => f.goalId).map(f => f.goalId)).toEqual(launched ? ['MAIN-RED-' + sha(1).slice(0, 12).toUpperCase()] : []);
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
