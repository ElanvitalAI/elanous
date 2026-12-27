import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../kit/incident/index.js';
import {
  loopViewAgentOf,
  railUpdateSummaryLine,
  updateAllElsTabs,
  type UpdateAllDeps,
  type UpdatePane,
  type UpdateSeatRow,
} from './update-all.js';
import { runUpdateAllStep, type RailPort, type UpdateAllGraphInput, type UpdateAllStep } from './update-all-graph.js';
import { fileWaveIo } from './update-all-wave.js';

const ROOT = resolve(import.meta.dir, '../..');
const GRAPH = join(ROOT, 'graphs/triggers/els-update-all.yaml');
const DESIRED = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

interface Graph {
  entry_node: string;
  terminal_nodes: string[];
  edges: { from: string; map: Record<string, string> }[];
}
const graph = readGraphFile(GRAPH) as Graph;

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface ClosedRail {
  readonly id: string;
  readonly rc: number;
  readonly outcome: string;
  readonly detail: string;
}

function makeWorld() {
  const root = mkTemp('rail-rc-semantics-');
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy.yaml does not parse');
  const closed: ClosedRail[] = [];
  let opened = 0;
  const io: IncidentIo = { stateRoot: root, policy, notify: () => {} };
  let clock = Date.parse('2026-12-01T12:00:00Z');
  const rail: RailPort = {
    open: (actor) => {
      opened += 1;
      if (!actor) return { ok: false, reason: 'no actor', incidentKey: 'rail-actor-missing:sim:update-all' };
      return { ok: true, id: `rail-${opened}` };
    },
    close: (id, _actor, r) => {
      closed.push({ id, rc: r.rc, outcome: r.outcome, detail: r.detail });
    },
  };
  const walk = async (runId: string, input: UpdateAllGraphInput, deps: () => UpdateAllDeps) => {
    const trail: string[] = [];
    let node = graph.entry_node;
    while (!graph.terminal_nodes.includes(node)) {
      const r = await runUpdateAllStep(node as UpdateAllStep, {
        wave: fileWaveIo(root),
        now: () => new Date(clock),
        runId,
        input,
        liveActor: () => ({ actor: 'OP', basis: 'env' }),
        rail,
        deps: () => deps(),
        incidents: {
          raise: (i, now) => raise(io, i, now),
          resolve: (k, m, now) => resolveIncident(io, k, m, now),
          listOpenKeys: () => readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key),
        },
        sliceMs: 2_000,
      }).catch((): { outcome: string } => ({ outcome: 'error' }));
      trail.push(`${node}:${r.outcome}`);
      const edge = graph.edges.find(e => e.from === node)!;
      node = edge.map[r.outcome]!;
    }
    trail.push(node);
    return trail;
  };
  return { root, closed, io, getClock: () => clock, advance: (ms: number) => { clock += ms; }, walk };
}

const seatPane = (seat: string, pid: number): UpdatePane => ({
  address: `simhost:HND/t-${seat}/${seat}`,
  host: 'simhost',
  reach: 'local',
  seat,
  state: 'working',
  cwd: `/seats/${seat}`,
  pid,
  kind: 'eln',
});

const loopViewPane = (agent: string, pid: number, sha: string): UpdatePane => ({
  address: `simhost:SUP/t-${agent}/p-${agent}`,
  host: 'simhost',
  reach: 'local',
  seat: null,
  state: 'working',
  cwd: '/repo',
  pid,
  kind: 'eln',
  workspace: 'SUP',
  tab: `t-${agent}`,
  pane: `p-${agent}`,
  title: agent,
  command: ['bun', 'bin/elanous.mjs', 'loop', 'view', agent, '--state-root', '/state'],
  build: { sha, desired: DESIRED, age: sha === DESIRED ? 'current' : 'older' },
});

const seatRow = (seat: string, pid: number, sha: string): UpdateSeatRow => ({
  id: `tui:${pid}`,
  ownerPid: pid,
  alive: true,
  kind: 'tui',
  seat,
  workdir: `/seats/${seat}`,
  sessionId: `sess-${seat}`,
  startedAt: 1,
  build: { sha, source: 'installed' },
});

describe('RAIL-UPDATE-RC-SEMANTICS', () => {
  test('loopViewAgentOf extracts agent id cleanly without importing src/loop-agent', () => {
    expect(loopViewAgentOf(['bun', 'bin/elanous.mjs', 'loop', 'view', 'judge-butler', '--state-root', '/s'])).toBe('judge-butler');
    expect(loopViewAgentOf(['eln', 'loop', 'view', 'review-loop'])).toBe('review-loop');
    expect(loopViewAgentOf(['eln', 'loop', 'view', '--help'])).toBeUndefined();
    expect(loopViewAgentOf(['eln', '--model', 'sol'])).toBeUndefined();
    expect(loopViewAgentOf(null)).toBeUndefined();
  });

  test('done criterion: 11 SUP loop views restarted onto new build + 3 carried seats + skips -> UPDATE_RC=0 + summary receipt line', async () => {
    const w = makeWorld();
    const agents = [
      'guardian', 'judge-butler', 'review-loop', 'release-rocket', 'train-manager',
      'dsp', 'steward-mail', 'admin-steward', 'rail-canary', 'tc-super-agent', 'run-doctor',
    ];
    const restartedViews: string[] = [];
    const panes: UpdatePane[] = [
      // 3 active seats that remain busy at turn boundary (carried to next tick)
      seatPane('SEAT_A', 101),
      seatPane('SEAT_B', 102),
      seatPane('SEAT_C', 103),
      // 11 SUP loop view tabs (10 on old build, 1 already current)
      ...agents.map((a, idx) => loopViewPane(a, 200 + idx, idx === 0 ? DESIRED : OLD)),
      // Intended skips: 2 non-eln tabs + 1 exited tab
      { address: 'simhost:HND/t-c1/p-c1', host: 'simhost', reach: 'local', seat: 'SEAT_CLAUDE', state: 'working', cwd: '/seats/SEAT_CLAUDE', pid: 301, kind: 'claude' },
      { address: 'simhost:HND/t-s1/p-s1', host: 'simhost', reach: 'local', seat: null, state: 'idle', cwd: '/tmp', pid: 302, kind: 'shell' },
      { address: 'simhost:HND/t-e1/p-e1', host: 'simhost', reach: 'local', seat: 'SEAT_EXITED', state: 'exited', cwd: '/seats/SEAT_EXITED', pid: 303, kind: 'eln' },
    ];
    const seats = () => [
      seatRow('SEAT_A', 101, OLD),
      seatRow('SEAT_B', 102, OLD),
      seatRow('SEAT_C', 103, OLD),
    ];

    const deps = (): UpdateAllDeps => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes }),
      seats,
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      restartLoopView: async ({ agent, desired }) => {
        expect(desired).toBe(DESIRED);
        restartedViews.push(agent);
        return { ok: true, detail: 'SUP' };
      },
      sleep: async (ms) => { w.advance(ms); },
      now: () => w.getClock(),
    });

    const trail = await w.walk('run-rail-1', { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: DESIRED }, deps);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:waiting', 'baton:ok', 'report:waiting', 'done']);

    const wave = fileWaveIo(w.root).read()!;
    expect(wave.rc).toBe(0);
    expect(wave.phase).toBe('waiting');
    expect(Object.keys(wave.waits).sort()).toEqual(['SEAT_A', 'SEAT_B', 'SEAT_C']);
    // 10 older loop views restarted, 1 already current was not unnecessarily restarted
    expect(restartedViews).toEqual(agents.slice(1));
    // Zero unidentified-tab-stale incidents raised for SUP loop view tabs
    expect(readIncidents(w.io)).toEqual([]);

    // Rail close receipt carries rc 0 and the summary line «updated N · carried M · skipped K(이유)»
    expect(w.closed).toHaveLength(1);
    expect(w.closed[0]!.rc).toBe(0);
    expect(w.closed[0]!.outcome).toBe('ok');
    expect(w.closed[0]!.detail).toContain('updated 11 · carried 3 · skipped 3(non-eln 2, exited 1)');
  });

  test('all-skipped wave exits rc=0; empty 0-tab host and real restart failure fail closed with rc=1', async () => {
    // Case 1: only intended skips (non-eln + loop view without restart port) -> rc 0
    const wSkip = makeWorld();
    const skipTrail = await wSkip.walk('run-skip', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, () => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({
        hosts: [{ name: 'simhost', reach: 'local' }],
        panes: [
          { address: 'simhost:HND/t1/p1', host: 'simhost', reach: 'local', seat: 'SEAT_G', state: 'working', cwd: '/seats/SEAT_G', pid: 401, kind: 'codex' },
          loopViewPane('guardian', 402, OLD),
        ],
      }),
      seats: () => [],
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      sleep: async () => {},
      now: () => wSkip.getClock(),
    }));
    expect(skipTrail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:ok', 'done']);
    expect(wSkip.closed[0]!.rc).toBe(0);
    expect(wSkip.closed[0]!.detail).toContain('updated 0 · carried 0 · skipped 2(loop-view 1, non-eln 1)');

    // Case 2: empty 0-tab host fails closed with reason='no-tabs' and rc 1 (RAIL-UPDATE-RC-NON-ELN invariant) while keeping summary line
    const wEmpty = makeWorld();
    const emptyTrail = await wEmpty.walk('run-empty', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, () => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes: [] }),
      seats: () => [],
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      sleep: async () => {},
      now: () => wEmpty.getClock(),
    }));
    expect(emptyTrail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:fail', 'failed']);
    expect(wEmpty.closed[0]!.rc).toBe(1);
    expect(wEmpty.closed[0]!.detail).toContain('updated 0 · carried 0 · skipped 0');
    expect(wEmpty.closed[0]!.detail).toContain('no-tabs');

    // Case 3: real loop view restart failure -> rc 1
    const wFail = makeWorld();
    const failTrail = await wFail.walk('run-fail', { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: DESIRED }, () => ({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes: [loopViewPane('guardian', 501, OLD)] }),
      seats: () => [],
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      restartLoopView: async () => ({ ok: false, detail: 'socket refused' }),
      sleep: async () => {},
      now: () => wFail.getClock(),
    }));
    expect(failTrail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', 'migrate:ok', 'baton:ok', 'report:fail', 'failed']);
    expect(wFail.closed[0]!.rc).toBe(1);
    expect(wFail.closed[0]!.detail).toContain('failed 1');

    // Direct summary helper check
    const direct = await updateAllElsTabs({
      sender: () => 'OP',
      target: () => ({ desired: DESIRED, installed: DESIRED }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }], panes: [loopViewPane('review-loop', 601, OLD)] }),
      seats: () => [],
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      restartLoopView: async () => ({ ok: true, detail: 'SUP' }),
      sleep: async () => {},
      now: () => 0,
    });
    expect(direct.ok).toBe(true);
    expect(railUpdateSummaryLine(direct.rows, 0)).toBe('updated 1 · carried 0 · skipped 0');
  });
});
