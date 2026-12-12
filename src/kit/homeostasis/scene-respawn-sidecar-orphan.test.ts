// SIM-SIDECAR-ORPHAN-GUARD scene: a sim sidecar whose spawner died (re-parented) or that outlived its hard lifetime stops
// by itself — 12-10 msb1 had 275 of them at 20 Hz for 6 h (load 80~160) after simkit runs were killed mid-scene.
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { heartbeatPath } from './ledger.js';

const SIDECAR = resolve(import.meta.dir, 'scene-respawn-sidecar.ts');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitGone = async (pid: number, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await Bun.sleep(100); }
  return !alive(pid);
};

const waitFile = async (path: string, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (existsSync(path)) return true; await Bun.sleep(50); }
  return existsSync(path);
};

/** The intermediate parent stays alive until the sidecar is READY (its heartbeat file exists), then it is killed. */
async function orphanScene(shell: string, killNamed = false): Promise<{ ready: boolean; goneMs: number | null }> {
  const universe = mkdtempSync(join(tmpdir(), 'sidecar-orphan-'));
  const parent = spawn('/bin/sh', ['-c', shell], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, SIDECAR, UNIVERSE: universe, BUNX: process.execPath } });
  let pid = 0;
  let named = 0;
  try {
    [pid, named = 0] = await new Promise<number[]>((r) => parent.stdout!.once('data', (b: Buffer) => r(String(b).trim().split(/\s+/u).map(Number))));
    const ready = await waitFile(heartbeatPath(universe, 'guardian'), 10_000);
    if (!ready) return { ready, goneMs: null };
    const t0 = Date.now();
    if (killNamed) process.kill(named, 'SIGKILL'); else parent.kill('SIGKILL');
    const gone = await waitGone(pid, 5_000);
    return { ready, goneMs: gone ? Date.now() - t0 : null };
  } finally {
    try { parent.kill('SIGKILL'); } catch { /* gone */ }
    for (const x of [pid, named]) if (x > 1) { try { process.kill(x, 'SIGKILL'); } catch { /* gone */ } }
    rmSync(universe, { recursive: true, force: true });
  }
}

test('orphaned sidecar: READY first, then its spawner is killed → it stops itself within 1.5 s (ppid path)', async () => {
  const r = await orphanScene('"$BUNX" "$SIDECAR" "$UNIVERSE" guardian "$UNIVERSE" 0 >/dev/null 2>&1 & echo $!; wait');
  expect(r.ready).toBe(true);
  expect(r.goneMs !== null && r.goneMs <= 1_500).toBe(true); // 출처: #45091 guard tick 500 ms + drain (measured 0.6 s) · loaded host margin
}, 20_000);

test('subreaper race: the spawner names itself (ELANOUS_SIM_SIDECAR_PARENT_PID) → its death stops the sidecar even when ppid never changes', async () => {
  // The named parent is a separate sleeper, NOT the sidecar's ppid: the sh (its real ppid) stays alive, so only the named
  // pid's death can stop it — the ppid-only check could not see it.
  const r = await orphanScene('sleep 300 & S=$!; ELANOUS_SIM_SIDECAR_PARENT_PID=$S "$BUNX" "$SIDECAR" "$UNIVERSE" guardian "$UNIVERSE" 0 >/dev/null 2>&1 & C=$!; echo "$C $S"; wait $C', true);
  expect(r.ready).toBe(true);
  expect(r.goneMs !== null && r.goneMs <= 1_500).toBe(true); // 출처: #45091 guard tick 500 ms + drain (measured 0.6 s) · loaded host margin
}, 20_000);

test('a live-parented sidecar still stops at its hard lifetime (ELANOUS_SIM_SIDECAR_MAX_MS)', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'sidecar-maxlife-'));
  const child = spawn(process.execPath, [SIDECAR, universe, 'guardian', universe, '0'], { stdio: 'ignore', env: { ...process.env, ELANOUS_SIM_SIDECAR_MAX_MS: '1500' } });
  try {
    const pid = child.pid!;
    await Bun.sleep(500);
    expect(alive(pid)).toBe(true);
    const gone = await waitGone(pid, 10_000);
    expect(gone).toBe(true);
    const innerPid = readFileSync(join(universe, 'homeostasis', 'inner', 'guardian.pid'), 'utf8').trim();
    expect(innerPid).toBe(String(pid));
  } finally {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
    rmSync(universe, { recursive: true, force: true });
  }
}, 20_000);
