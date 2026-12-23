// E2–E7 N/A: no new process primitive (setsid, double-fork, sync-busy, reaper, Windows, inherited fd).
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { serveQueue, parseQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { interruptionCanary } from '../../../kit/stage-ledger/rail-interruption.js';

const sha = 'a'.repeat(40), old = 'b'.repeat(40);
test('install during ratchet transfers intake before completion and preserves the measurement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-check-'));
  mkdirSync(join(root, 'land-graph'));
  const since = Date.now(), to = 'v@' + sha.slice(0, 12);
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.01 };
  const gate = Promise.withResolvers<void>(), offered = Promise.withResolvers<void>();
  const checks: number[] = [], lands: number[] = [];
  let lines = parseQueue('1|p0\n'), installing = false;
  const ledger = (e: Record<string, unknown>) => appendFileSync(join(root, 'land-graph/train.jsonl'), JSON.stringify({ at: new Date(), ...e }) + '\n');
  const deps: ServeDeps = {
    queue: { read: () => lines, take: prs => { lines = lines.filter(l => !prs.includes(l.pr)); }, requeue: items => lines.push(...items) },
    wait: Bun.sleep, ledger,
    resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: sha, files: [pr + '.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
    runTrain: (cars, hooks) => runLandTrain(cars, {
      ledger, now: Date.now, main: async () => old, predictor: () => ({ cars: {}, paths: {} }),
      build: async () => ({ commit: sha, merged: [...cars], conflicts: [] }),
      check: async () => {
        checks.push(cars[0]!.pr);
        if (checks.length === 1) { installing = true; await gate.promise; }
        return { verdict: 'green', detail: 'ratchet' };
      },
      land: async car => { lands.push(car.pr); return { landed: true, detail: 'ok' }; },
    }, policy, { ...hooks, root }),
  };
  const blue = serveQueue({ ...deps, upgrade: { pending: () => installing ? { from: old, to } : null, restart() {} },
    handoff: { reserve: () => ({ files: [], prs: [] }), intake() {}, composed() {}, wake: new Promise(() => {}),
      release: async (_, reserved) => { expect(reserved.prs).toEqual([1]); offered.resolve(); return true; } } }, policy);
  try {
    expect(await Promise.race([offered.promise.then(() => true), Bun.sleep(5000).then(() => false)])).toBeTrue();
    ledger({ event: 'train.upgrade-handoff', to, gapSec: 0.1 });
    lines.push(...parseQueue('2|p0\n'));
    await serveQueue({ ...deps, stop: () => true }, policy);
    expect(lands).toEqual([2]);
    gate.resolve();
    await blue;
    expect(lands).toEqual([2, 1]);
    expect(checks).toEqual([1, 2]);
    expect((await interruptionCanary(root, sha, since, false)).kpi.inFlightChecksLost).toBe(0);
  } finally { gate.resolve(); await blue; rmSync(root, { recursive: true, force: true }); }
}, 10000);

test('an install between two placement ticks says how long placement stopped, not «unknown»', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-place-')), dir = join(root, 'loop-agents/fleet-conductor'), ago = (m: number) => Date.now() - m * 60_000;
  mkdirSync(dir, { recursive: true });
  const said = async (last: number, since: number) => {
    rmSync(join(dir, 'events.jsonl'), { force: true });
    for (const m of [last + 20, last + 10, last]) appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ kind: 'place-tick', ts: new Date(ago(m)) }) + '\n');
    return (await interruptionCanary(root, sha, ago(since), false)).kpi;
  };
  try {
    expect(await said(7, 6)).toMatchObject({ fleetPlacementStoppedMin: 0, breached: false });
    expect(await said(25, 20)).toMatchObject({ fleetPlacementStoppedMin: 15, breached: true });
    rmSync(join(dir, 'events.jsonl'));
    expect((await interruptionCanary(root, sha, Date.now(), false)).kpi.fleetPlacementStoppedMin).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('background wave carries busy hands with rc 0 and moves them once idle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-tabs-')), wave = fileWaveIo(root);
  let busy = true, moved = 0, now = Date.now();
  const ports: UpdateAllGraphPorts = { wave, runId: 'rail', input: {}, now: () => new Date(now), liveActor: () => null,
    rail: { open: () => ({ ok: true, id: 'wave' }), close() {} }, incidents: null, sliceMs: 2000,
    deps: sender => ({ sender, target: () => ({ desired: sha, installed: sha }), now: () => now, sleep: async ms => { now += ms; },
      list: async () => ({ hosts: [{ name: 'sim', reach: 'local' }], panes: [{ address: 'sim:w/t/MK', host: 'sim', reach: 'local',
        seat: 'MK', state: busy ? 'busy' : 'idle', cwd: root, pid: 10, kind: 'eln' }] }),
      seats: () => [{ id: 'tui:10', ownerPid: 10, seat: 'MK', sessionId: 'kept', workdir: root, alive: true, kind: 'tui',
        startedAt: 1 + moved, busy, build: { source: 'installed', sha: moved ? sha : old } }],
      migrate: async () => { moved++; return { status: 'success', reason: 'accepted' }; } }),
  };
  try {
    wave.enqueue('OP', sha);
    for (const idle of [false, true]) {
      busy = !idle;
      for (const step of ['actor', 'install', 'enumerate', 'remote', 'migrate', 'baton', 'report'] as const)
        expect((await runUpdateAllStep(step, ports)).outcome).not.toBe('fail');
      expect(wave.read()).toMatchObject({ phase: idle ? 'done' : 'waiting', rc: 0 });
      expect(moved).toBe(Number(idle));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
