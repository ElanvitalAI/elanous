import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve as resolveIncident, type IncidentIo } from '../../../kit/incident/index.js';
import { runUpdateAllStep, renderUpdateAllWave, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import type { UpdateAllDeps, UpdatePane, UpdateSeatRow } from '../../../els/update-all.js';

const desired = 'a'.repeat(40);
const old = 'b'.repeat(40);

test.each([
  { restartedSha: desired, migrateOutcome: 'ok', localResult: 'updated' },
  { restartedSha: old, migrateOutcome: 'waiting', localResult: 'waiting' },
])('remote failure and restarted local seat on $localResult build', async ({ restartedSha, migrateOutcome, localResult }) => {
  const root = mkdtempSync(join(tmpdir(), 'update-all-remote-failure-'));
  try {
    const graph = readGraphFile(resolve(import.meta.dir, '../../../../graphs/triggers/els-update-all.yaml')) as {
      entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[];
    };
    const { policy } = loadIncidentPolicy();
    if (!policy) throw new Error('incident policy unavailable');
    const io: IncidentIo = { stateRoot: root, policy, notify: () => {} };
    const local: UpdatePane = { address: 'hq:w/t/UX', host: 'hq', reach: 'local', seat: 'UX', state: 'idle', cwd: '/seats/UX', pid: 20, kind: 'eln' };
    const remote: UpdatePane = { address: 'minih:w/t/HAND-01', host: 'minih', reach: 'up', seat: 'HAND-01', state: 'idle', cwd: '/seats/HAND-01', pid: 70, kind: 'eln' };
    let clock = Date.parse('2026-12-05T21:19:00Z');
    let restarted = false;
    const migrated: string[] = [];
    const seatCalls: { afterRestart: boolean; rows: UpdateSeatRow[] }[] = [];
    const seats = (): UpdateSeatRow[] => {
      const rows: UpdateSeatRow[] = [{ id: restarted ? 'tui:21' : 'tui:20', ownerPid: restarted ? 21 : 20, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's-UX', startedAt: restarted ? 2 : 1, build: { sha: restarted ? restartedSha : old, source: 'installed' } }];
      seatCalls.push({ afterRestart: restarted, rows });
      return rows;
    };
    const deps: UpdateAllDeps = {
      sender: () => 'OP', target: () => ({ desired, installed: desired }),
      list: async () => ({ hosts: [{ name: 'hq', reach: 'local' }, { name: 'minih', reach: 'up' }], panes: [local, remote] }),
      seats, processTree: () => new Map([[21, 20]]),
      migrate: async seat => { migrated.push(seat); return { status: 'success', reason: 'waiting' }; },
      sleep: async ms => { clock += ms; if (migrated.length) restarted = true; }, now: () => clock,
      remoteUpdate: async (_host, panes) => ({ result: 'failed', detail: 'remote command rc=1: disk full', requested: 0,
        panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', result: 'failed' as const, detail: 'remote command rc=1: disk full' })) }),
    };
    const wave = fileWaveIo(root);
    const trail: string[] = [];
    let node = graph.entry_node;
    while (!graph.terminal_nodes.includes(node)) {
      const result = await runUpdateAllStep(node as UpdateAllStep, {
        wave, now: () => new Date(clock), runId: 'synthetic-run',
        input: { launch: 'cli', sender: 'OP', actor: 'OP', expectedDesired: desired }, liveActor: () => null,
        rail: { open: () => ({ ok: true, id: 'synthetic-rail' }), close: () => {} }, deps: () => deps,
        incidents: { raise: (input, now) => raise(io, input, now), resolve: (key, meta, now) => resolveIncident(io, key, meta, now),
          listOpenKeys: () => readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key) },
        sliceMs: 5_000,
      });
      trail.push(`${node}:${result.outcome}`);
      const next = graph.edges.find(edge => edge.from === node)?.map[result.outcome];
      if (!next) throw new Error(`missing edge for ${trail.at(-1)}`);
      node = next;
    }
    trail.push(node);
    expect(trail).toEqual(['actor:ok', 'install:ok', 'enumerate:ok', 'remote:ok', `migrate:${migrateOutcome}`, 'baton:ok', 'report:fail', 'failed']);
    expect(migrated).toEqual(['UX']);
    const recorded = wave.read();
    expect(recorded?.desired).toBe(desired);
    const localRow = recorded?.rows.find(row => row.tab === local.address);
    expect(localRow?.result).toBe(localResult);
    if (restartedSha === desired) {
      expect(localRow?.executedSha).toBe(desired);
      expect(localRow?.verifiedSessionId).toBe('s-UX');
      expect(recorded?.waits.UX).toBeUndefined();
    } else {
      expect(seatCalls.some(call => !call.afterRestart && call.rows.some(row => row.ownerPid === 20 && row.build?.sha === old))).toBe(true);
      expect(seatCalls.some(call => call.afterRestart && call.rows.some(row => row.ownerPid === 21 && row.build?.sha === old))).toBe(true);
      expect(localRow?.executedSha).toBeUndefined();
      expect(recorded?.waits.UX).toBeDefined();
      expect(recorded?.phase).toBe('waiting');
    }
    const incidents = readIncidents(io).filter(i => i.state !== 'resolved');
    expect(incidents.map(i => i.key)).toEqual(['els-update-all-remote:minih']);
    const output = renderUpdateAllWave(wave.read(), { outcome: 'ok' }, '/seats/OP');
    expect(output.rc).toBe(1);
    expect(output.stdout).toContain('minih:*');
    expect(output.stdout).toContain('remote command rc=1: disk full');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
