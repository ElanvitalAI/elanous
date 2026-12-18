// GATE-DESK-TICK-SUBTHREAD-TIMEOUT r1 — the desk tick's step is on disk while it runs: a killed or thrown tick names its slow step.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deskCapacityLine, liveScaleTick, readTickProgress, tickDiagPath, tickDiagRow, tickProgressNote, tickProgressState, type TickDiagRow, type TickProgress } from './live.js';
import { killTickInRoom } from '../../ux-sim/sim-world/ops/gate-desk-tick-progress.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'desk-progress-')); dirs.push(d); return d; };
const t = Date.parse('2026-12-18T05:44:00.000Z');
const rec = (o: Partial<TickProgress>): TickProgress => ({ v: 1, pid: 4242, host: 'h', startedAt: new Date(t).toISOString(), phase: 'room',
  phaseStartedAt: new Date(t + 2_000).toISOString(), phasesSec: { jobs: 2 }, ...o });

test('pure: running · abandoned · failed · done', () => {
  const alive = () => true; const dead = () => false;
  expect(tickProgressState(rec({}), t + 122_000, alive)).toEqual({ state: 'running', phase: 'room', phaseSec: 120, tickSec: 122 });
  expect(tickDiagRow(rec({}), t + 122_000, alive)).toBeNull();
  expect(tickDiagRow(rec({}), t + 122_000, dead)).toMatchObject({ kind: 'tick-abandoned', phase: 'room', phaseSec: 120, tickSec: 122, pid: 4242 });
  expect(tickDiagRow(rec({ phase: 'failed', failedIn: 'plan', error: 'boom' }), t + 5_000, alive)).toMatchObject({ kind: 'tick-failed', phase: 'plan', error: 'boom' });
  expect(tickDiagRow(rec({ phase: 'done' }), t, dead)).toBeNull();
  expect(tickDiagRow(null, t, dead)).toBeNull();
  expect(tickProgressNote(rec({}), t + 62_000, alive)).toBe('틱 진행 중: room 단계 (단계 진입 후 60s · 틱 시작 후 62s)');
  const line = deskCapacityLine({ at: new Date(t - 60_000).toISOString(), lanes: [] }, t + 122_000, tickProgressNote(rec({}), t + 122_000, dead));
  expect(line).toContain('· 마지막 틱 끊김: room 단계 (단계 진입 후 120s');
});

test('a step that throws names itself at once (progress failed · failedIn) and the next tick writes the diagnostic row', () => {
  const root = tmp();
  expect(() => liveScaleTick(root, {}, { room: () => { throw new Error('room read stalled'); }, laneCap: () => null })).toThrow('room read stalled');
  const p = readTickProgress(root)!;
  expect(p.phase).toBe('failed');
  expect(p.failedIn).toBe('room');
  expect(p.phasesSec.jobs).toBeNumber();
  expect(tickProgressNote(p, Date.now())).toStartWith('마지막 틱 실패: room 단계');
  liveScaleTick(root, {}, { room: () => [], laneCap: () => null });
  const rows = readFileSync(tickDiagPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l) as TickDiagRow);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'tick-failed', phase: 'room' });
  expect(readTickProgress(root)?.phase).toBe('done');
});

test('a tick SIGKILLed inside room (the watchdog kill) → the next tick names room in one diagnostic row', async () => {
  const root = tmp();
  const seen = await killTickInRoom(root);
  expect(seen?.phase).toBe('room');
  expect(existsSync(tickDiagPath(root))).toBe(false);
  liveScaleTick(root, {}, { room: () => [], laneCap: () => null });
  const rows = readFileSync(tickDiagPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l) as TickDiagRow);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'tick-abandoned', phase: 'room', pid: seen!.pid });
}, 30_000);
