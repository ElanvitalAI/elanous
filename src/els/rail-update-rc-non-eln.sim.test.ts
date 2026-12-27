// E4 simulation for RAIL-UPDATE-RC-NON-ELN (0.4.5 P2 · 11-27 rail 90).
// Proves across both `updateAllElsTabs` AND the real `graphs/triggers/els-update-all.yaml` rail wave:
//   1) Non-eln utility shells (`watch`, `board`, `loops`, `shell`, `other`, `codex`, `claude`, `agy`)
//      with `build.sha = null` / `age = 'unknown'` NEVER cause `UPDATE_RC=1` or false `unknown` in preview
//      or build-lag board — both alongside eln TUI tabs AND on non-eln-only hosts.
//   2) Genuine `eln` TUI failures (missing live TUI, failed migration) and empty `no-tabs` hosts STILL
//      fail closed with `ok: false` / `rc: 1`.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../kit/incident/index.js';
import {
  computeRemoteBuildLagBoard,
  updateAllElsTabs,
  updatePreview,
  type UpdateAllDeps,
  type UpdatePane,
  type UpdateSeatRow,
} from './update-all.js';
import { runUpdateAllStep, type RailPort, type UpdateAllGraphInput, type UpdateAllStep } from './update-all-graph.js';
import { fileWaveIo } from './update-all-wave.js';

const ROOT = resolve(import.meta.dir, '../..');
const GRAPH_PATH = join(ROOT, 'graphs/triggers/els-update-all.yaml');
const DESIRED = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

interface GraphDoc {
  entry_node: string;
  terminal_nodes: string[];
  edges: { from: string; map: Record<string, string> }[];
}
const graph = readGraphFile(GRAPH_PATH) as GraphDoc;

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeWorld() {
  const root = mkdtempSync(join(tmpdir(), 'rail-update-rc-non-eln-'));
  tempDirs.push(root);
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unreadable');
  return {
    root,
    closed: [] as Array<{ id: string; rc: number; outcome: string }>,
    io: { stateRoot: root, policy, notify: () => {} } as IncidentIo,
    clock: Date.parse('2026-12-01T11:30:00.000Z'),
  };
}

async function runWave(
  w: ReturnType<typeof makeWorld>,
  runId: string,
  depsFactory: () => UpdateAllDeps,
): Promise<{ trail: string[]; rc: number; phase: string }> {
  const rail: RailPort = {
    open: () => ({ ok: true, id: `rail-${runId}` }),
    close: (id, _actor, r) => { w.closed.push({ id, rc: r.rc, outcome: r.outcome }); },
  };
  const input: UpdateAllGraphInput = { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED };
  const trail: string[] = [];
  let node = graph.entry_node;
  while (!graph.terminal_nodes.includes(node)) {
    const res = await runUpdateAllStep(node as UpdateAllStep, {
      wave: fileWaveIo(w.root),
      now: () => new Date(w.clock),
      runId,
      input,
      liveActor: () => ({ actor: 'OP', basis: 'sim-rail' }),
      rail,
      deps: depsFactory,
      incidents: {
        raise: (i, now) => raise(w.io, i, now),
        resolve: (k, m, now) => resolveIncident(w.io, k, m, now),
        listOpenKeys: () => readIncidents(w.io).filter(i => i.state !== 'resolved').map(i => i.key),
      },
      sliceMs: 5_000,
    });
    trail.push(`${node}:${res.outcome}`);
    const edge = graph.edges.find(e => e.from === node)!;
    node = edge.map[res.outcome]!;
  }
  trail.push(node);
  const wave = fileWaveIo(w.root).read()!;
  return { trail, rc: wave.rc ?? -1, phase: wave.phase };
}

function utilityShellPanes(host: string): UpdatePane[] {
  return [
    { address: `${host}:w1/t1/watch`, host, reach: 'local', seat: null, state: 'working', cwd: '/ops', pid: 101, kind: 'shell', build: { sha: null, desired: DESIRED, age: 'unknown' } },
    { address: `${host}:w1/t2/board`, host, reach: 'local', seat: null, state: 'working', cwd: '/ops', pid: 102, kind: 'pty', build: { sha: null, desired: DESIRED, age: 'unknown' } },
    { address: `${host}:w1/t3/loops`, host, reach: 'local', seat: null, state: 'working', cwd: '/ops', pid: 103, kind: 'watch', build: { sha: null, desired: DESIRED, age: 'unknown' } },
  ];
}

describe('RAIL-UPDATE-RC-NON-ELN E4 simulation', () => {
  test('watch/board/loops shells with unknown SHA never trigger unknown preview or UPDATE_RC=1 alongside eln TUI tabs', async () => {
    const w = makeWorld();
    const elnPane: UpdatePane = {
      address: 'simhost:w1/t4/TC',
      host: 'simhost',
      reach: 'local',
      seat: 'TC',
      state: 'idle',
      cwd: '/seats/TC',
      pid: 200,
      kind: 'eln',
      build: { sha: OLD, desired: DESIRED, age: 'older' },
    };
    const panes: UpdatePane[] = [...utilityShellPanes('simhost'), elnPane];

    // Preview counts ONLY the eln TUI seat (1) and never marks `At least` / unavailable due to watch/board/loops.
    const preview = updatePreview(
      { hosts: [{ name: 'simhost', reach: 'local' }], panes },
      '0.4.5',
      DESIRED,
      DESIRED,
    );
    expect(preview).toContain('1 seats are still on an older build (this Mac 1).');
    expect(preview).not.toContain('At least');
    expect(preview).not.toContain('unavailable');

    let seatRows: UpdateSeatRow[] = [
      { id: 'tui:200', ownerPid: 200, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'sess-tc', startedAt: 1, build: { sha: OLD, source: 'installed' } },
    ];
    let migrated = false;
    const makeDeps = (): UpdateAllDeps => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes }),
      seats: () => seatRows,
      processTree: () => new Map([[201, 200]]),
      migrate: async () => {
        migrated = true;
        seatRows = [
          { id: 'tui:201', ownerPid: 201, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'sess-tc', startedAt: 2, build: { sha: DESIRED, source: 'installed' } },
        ];
        return { status: 'success', reason: 'accepted' };
      },
      sleep: async ms => { w.clock += ms; },
      now: () => w.clock,
    });

    const wave = await runWave(w, 'run-mixed', makeDeps);
    expect(migrated).toBe(true);
    expect(wave.phase).toBe('done');
    expect(wave.rc).toBe(0);
    expect(w.closed).toEqual([{ id: 'rail-run-mixed', rc: 0, outcome: 'ok' }]);
    expect(readIncidents(w.io)).toEqual([]);
  });

  test('non-eln-only host (watch/board/loops/codex/agy, zero eln TUI tabs) returns ok=true and rail UPDATE_RC=0', async () => {
    const w = makeWorld();
    const panes: UpdatePane[] = [
      ...utilityShellPanes('simhost'),
      { address: 'simhost:w1/t4/HAND-AGY-2', host: 'simhost', reach: 'local', seat: 'HAND-AGY-2', state: 'working', cwd: '/seats/HAND-AGY-2', pid: 301, kind: 'other', build: { sha: null, desired: DESIRED, age: 'unknown' } },
      { address: 'simhost:w1/t5/HAND-CX-1', host: 'simhost', reach: 'local', seat: 'HAND-CX-1', state: 'working', cwd: '/seats/HAND-CX-1', pid: 302, kind: 'codex', build: { sha: null, desired: DESIRED, age: 'unknown' } },
    ];

    const makeDeps = (): UpdateAllDeps => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes }),
      seats: () => [],
      migrate: async () => { throw new Error('non-eln tabs must never be migrated'); },
      sleep: async ms => { w.clock += ms; },
      now: () => w.clock,
    });

    const direct = await updateAllElsTabs(makeDeps());
    expect(direct.ok).toBe(true);
    expect(direct.rows.every(r => r.result === 'skipped')).toBe(true);
    expect(direct.rows.length).toBe(5);

    const wave = await runWave(w, 'run-non-eln-only', makeDeps);
    expect(wave.phase).toBe('done');
    expect(wave.rc).toBe(0);
    expect(w.closed).toEqual([{ id: 'rail-run-non-eln-only', rc: 0, outcome: 'ok' }]);
  });

  test('computeRemoteBuildLagBoard excludes watch/board/loops/shell tabs while keeping real eln TUI unknown SHA visible', () => {
    const nowMs = Date.parse('2026-12-01T12:00:00.000Z');
    const board = computeRemoteBuildLagBoard([
      { host: 'worker-a', tab: 'worker-a:w1/t1/watch', seat: '', runtime: 'shell', reach: 'up', installedSha: DESIRED, runningSha: null, installedAtMs: nowMs - 120 * 60_000 },
      { host: 'worker-a', tab: 'worker-a:w1/t2/board', seat: '', runtime: undefined, reach: 'up', installedSha: DESIRED, runningSha: null, installedAtMs: nowMs - 120 * 60_000 },
      { host: 'worker-a', tab: 'worker-a:w1/t3/loops', seat: '', runtime: 'loops', reach: 'up', installedSha: DESIRED, runningSha: null, installedAtMs: nowMs - 120 * 60_000 },
      { host: 'worker-a', tab: 'worker-a:w1/t4/HAND-AGY', seat: 'HAND-AGY', runtime: 'other', reach: 'up', installedSha: DESIRED, runningSha: null, installedAtMs: nowMs - 120 * 60_000 },
      { host: 'worker-a', tab: 'worker-a:w1/t5/TC', seat: 'TC', runtime: 'eln', reach: 'up', installedSha: DESIRED, runningSha: null, installedAtMs: nowMs - 120 * 60_000 },
    ], nowMs);

    expect(board.map(r => `${r.tab}:${r.status}`)).toEqual(['worker-a:w1/t5/TC:unknown']);
  });

  test('real eln TUI failure and empty zero-tab listing still fail closed with ok=false and rail UPDATE_RC=1', async () => {
    // 1. Named eln seat with missing live TUI still fails closed even alongside skipped watch/board/loops shells.
    const wFail = makeWorld();
    const failPanes: UpdatePane[] = [
      ...utilityShellPanes('simhost'),
      { address: 'simhost:w1/t4/TC', host: 'simhost', reach: 'local', seat: 'TC', state: 'working', cwd: '/seats/TC', pid: 400, kind: 'eln', build: { sha: null, desired: DESIRED, age: 'unknown' } },
    ];
    const failDeps = (): UpdateAllDeps => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes: failPanes }),
      seats: () => [],
      migrate: async () => ({ status: 'failed', reason: 'missing' }),
      sleep: async ms => { wFail.clock += ms; },
      now: () => wFail.clock,
    });
    expect((await updateAllElsTabs(failDeps())).ok).toBe(false);
    const waveFail = await runWave(wFail, 'run-eln-fail', failDeps);
    expect(waveFail.rc).toBe(1);
    expect(waveFail.phase).toBe('failed');

    // 2. Zero-tab host still fails closed with reason='no-tabs'.
    const wEmpty = makeWorld();
    const emptyDeps = (): UpdateAllDeps => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes: [] }),
      seats: () => [],
      migrate: async () => ({ status: 'failed', reason: 'none' }),
      sleep: async ms => { wEmpty.clock += ms; },
      now: () => wEmpty.clock,
    });
    const emptyDirect = await updateAllElsTabs(emptyDeps());
    expect(emptyDirect.ok).toBe(false);
    expect(emptyDirect.reason).toBe('no-tabs');
    const waveEmpty = await runWave(wEmpty, 'run-empty', emptyDeps);
    expect(waveEmpty.rc).toBe(1);
  });
});
