// SIDECAR-RAIL-RESPAWN — the tick's rules on their own: drift → one respawn + one ledger row · fresh / unobserved → nothing ·
// a failed or throwing respawn is `failed` (still one ledger row) · a ledger write that throws never hides the respawn result.
import { expect, test } from 'bun:test';
import { runSidecarRailRespawnTick, type SidecarObservation } from './sidecar-rail-respawn.js';

const obs = (id: string, version: string | null): SidecarObservation => ({ id, role: 'guardian', version, pid: 1 });
const NOW = Date.UTC(2026, 11, 10, 3, 0, 0);

test('drift → respawn + ledger row · fresh and unobserved → no respawn', () => {
  const calls: string[] = []; const rows: string[] = [];
  const r = runSidecarRailRespawnTick({ observations: [obs('old', '0.4.8'), obs('fresh', '0.4.9'), obs('unk', null)], railInstalledVersion: '0.4.9', nowMs: NOW },
    { respawn: (o, to) => { calls.push(`${o.id}->${to}`); return { ok: true, line: 'ok' }; }, recordAction: (e) => rows.push(`${e.target}:${e.ok}`) });
  expect(calls).toEqual(['old->0.4.9']);
  expect(rows).toEqual(['old:true']);
  expect(r).toMatchObject({ respawned: ['old'], drifted: ['old'], failed: [], unobserved: ['unk'], at: new Date(NOW).toISOString() });
});

test('a failed or throwing respawn is failed (and still recorded) · a throwing ledger is reported, the respawn result stands', () => {
  const rows: string[] = [];
  const r = runSidecarRailRespawnTick({ observations: [obs('a', '0.4.8'), obs('b', '0.4.8')], railInstalledVersion: '0.4.9', nowMs: NOW },
    { respawn: (o) => { if (o.id === 'b') throw new Error('spawn EPERM'); return { ok: false, line: 'pid gone' }; }, recordAction: (e) => rows.push(`${e.target}:${e.ok}:${e.line}`) });
  expect(r.failed).toEqual(['a', 'b']);
  expect(rows).toEqual(['a:false:pid gone', 'b:false:respawn threw: spawn EPERM']);
  const r2 = runSidecarRailRespawnTick({ observations: [obs('a', '0.4.8')], railInstalledVersion: '0.4.9', nowMs: NOW },
    { respawn: () => ({ ok: true, line: 'ok' }), recordAction: () => { throw new Error('disk full'); } });
  expect(r2.respawned).toEqual(['a']);
  expect(r2.failed).toEqual(['record:a:disk full']);
});
