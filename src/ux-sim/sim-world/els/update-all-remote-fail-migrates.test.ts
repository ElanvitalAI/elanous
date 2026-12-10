import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runUpdateAllStep, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import type { UpdateAllDeps, UpdatePane, UpdateSeatRow } from '../../../els/update-all.js';
import { loadIncidentPolicy, raise, resolve, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';

const desired = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const old = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

test('origin remote host failure outcome and migrate visits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-fail-'));
  try {
    const graph = parse(readFileSync('graphs/triggers/els-update-all.yaml', 'utf8')) as { entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[] };
    let restarted = false;
    let clock = Date.parse('2026-12-01T09:20:00Z');
    const pane: UpdatePane = { address: 'simhost:w1/t1/UX', host: 'simhost', reach: 'local', seat: 'UX', state: 'idle', cwd: '/seats/UX', pid: 20, kind: 'eln' };
    const seat = (pid: number, sha: string): UpdateSeatRow => ({ id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's-UX', startedAt: restarted ? 2 : 1, build: { sha, source: 'installed' } });
    const deps: UpdateAllDeps = {
      sender: () => 'OP', target: () => ({ desired, installed: desired }),
      list: async () => ({ hosts: [{ name: 'simhost', reach: 'local' }, { name: 'remotehost', reach: 'up' }], panes: [pane] }),
      seats: () => [seat(restarted ? 21 : 20, restarted ? desired : old)], processTree: () => new Map([[21, 20]]),
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      sleep: async ms => { clock += ms; restarted = true; }, now: () => clock,
      remoteUpdate: async () => ({ result: 'failed', detail: 'disk full', panes: [] }),
    };
    const policy = loadIncidentPolicy().policy;
    if (!policy) throw new Error('incident policy unavailable');
    const io: IncidentIo = { stateRoot: root, policy, notify: () => {} };
    const incidents = { raise: (input: Parameters<typeof raise>[1], now: Date) => raise(io, input, now),
      resolve: (key: string, meta: { by: string; why: string }, now: Date) => resolve(io, key, meta, now) };
    const ports: UpdateAllGraphPorts = { wave: fileWaveIo(root), now: () => new Date(clock), runId: 'sim',
      input: { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: desired },
      liveActor: () => null, rail: { open: () => ({ ok: true, id: 'sim' }), close: () => {} },
      deps: () => deps, incidents };
    let node = graph.entry_node;
    const trail: string[] = [];
    while (!graph.terminal_nodes.includes(node)) {
      const result = await runUpdateAllStep(node as UpdateAllStep, ports);
      trail.push(`${node}:${result.outcome}`);
      node = graph.edges.find(edge => edge.from === node)!.map[result.outcome]!;
      if (!node) throw new Error(`missing edge after ${trail.at(-1)}`);
    }
    console.log(`BASELINE remote.fail=${graph.edges.find(edge => edge.from === 'remote')!.map.fail} trail=${trail.join(',')} migrateVisits=${trail.filter(x => x.startsWith('migrate:')).length}`);
    const wave = ports.wave.read()!;
    console.log(`BASELINE rows=${JSON.stringify(wave.rows)} remote=${JSON.stringify(wave.remote)} phase=${wave.phase} rc=${wave.rc}`);
    expect(graph.edges.find(edge => edge.from === 'remote')!.map.error).toBe('report');
    expect(trail.filter(step => step.startsWith('migrate:'))).toHaveLength(1);
    expect(wave.rows).toMatchObject([
      { tab: 'remotehost:*', result: 'failed', detail: 'disk full', cause: 'remote-failed' },
      { tab: 'simhost:w1/t1/UX', result: 'updated', executedSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    ]);
    expect(wave.remote.remotehost).toMatchObject({ result: 'failed', attempts: 1 });
    expect(readIncidents(io).map(incident => [incident.key, incident.state])).toEqual([['els-update-all-remote:remotehost', 'detected']]);
    expect({ phase: wave.phase, rc: wave.rc }).toEqual({ phase: 'failed', rc: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('remote listing failure follows fail edge to migrate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-fail-'));
  try {
    const graph = parse(readFileSync('graphs/triggers/els-update-all.yaml', 'utf8')) as { entry_node: string; terminal_nodes: string[]; edges: { from: string; map: Record<string, string> }[] };
    let restarted = false;
    let clock = Date.parse('2026-12-01T09:20:00Z');
    const pane: UpdatePane = { address: 'simhost:w1/t1/UX', host: 'simhost', reach: 'local', seat: 'UX', state: 'idle', cwd: '/seats/UX', pid: 20, kind: 'eln' };
    const seat = (pid: number, sha: string): UpdateSeatRow => ({ id: `tui:${pid}`, ownerPid: pid, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's-UX', startedAt: restarted ? 2 : 1, build: { sha, source: 'installed' } });
    let listings = 0;
    const deps: UpdateAllDeps = {
      sender: () => 'OP', target: () => ({ desired, installed: desired }),
      list: async () => { if (++listings === 2) throw new Error('listing unavailable'); return { hosts: [{ name: 'simhost', reach: 'local' }, { name: 'remotehost', reach: 'up' }], panes: [pane] }; },
      seats: () => [seat(restarted ? 21 : 20, restarted ? desired : old)], processTree: () => new Map([[21, 20]]),
      migrate: async () => ({ status: 'success', reason: 'waiting' }),
      sleep: async ms => { clock += ms; restarted = true; }, now: () => clock,
      remoteUpdate: async () => ({ result: 'failed', detail: 'disk full', panes: [] }),
    };
    const policy = loadIncidentPolicy().policy;
    if (!policy) throw new Error('incident policy unavailable');
    const io: IncidentIo = { stateRoot: root, policy, notify: () => {} };
    const incidents = { raise: (input: Parameters<typeof raise>[1], now: Date) => raise(io, input, now),
      resolve: (key: string, meta: { by: string; why: string }, now: Date) => resolve(io, key, meta, now) };
    const ports: UpdateAllGraphPorts = { wave: fileWaveIo(root), now: () => new Date(clock), runId: 'sim',
      input: { launch: 'cli', sender: 'OP', actor: 'OP', actorBasis: 'caller', expectedDesired: desired },
      liveActor: () => null, rail: { open: () => ({ ok: true, id: 'sim' }), close: () => {} },
      deps: () => deps, incidents };
    let node = graph.entry_node;
    const trail: string[] = [];
    while (!graph.terminal_nodes.includes(node)) {
      const result = await runUpdateAllStep(node as UpdateAllStep, ports);
      trail.push(`${node}:${result.outcome}`);
      node = graph.edges.find(edge => edge.from === node)!.map[result.outcome]!;
      if (!node) throw new Error(`missing edge after ${trail.at(-1)}`);
    }
    console.log(`BASELINE remote.fail=${graph.edges.find(edge => edge.from === 'remote')!.map.fail} trail=${trail.join(',')} migrateVisits=${trail.filter(x => x.startsWith('migrate:')).length}`);
    const wave = ports.wave.read()!;
    console.log(`BASELINE rows=${JSON.stringify(wave.rows)} remote=${JSON.stringify(wave.remote)} phase=${wave.phase} rc=${wave.rc}`);
    expect(graph.edges.find(edge => edge.from === 'remote')!.map.error).toBe('report');
    expect(trail).toContain('remote:fail');
    expect(trail.filter(step => step.startsWith('migrate:'))).toHaveLength(1);
    expect(wave.rows).toContainEqual(expect.objectContaining({ tab: 'simhost:w1/t1/UX', result: 'updated', executedSha: desired }));

  } finally { rmSync(root, { recursive: true, force: true }); }
});
