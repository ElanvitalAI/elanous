import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resRoot } from './burst.js';
import { runNode } from './res-nodes.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function setup(workers: unknown[], rosterRows: string[], preOpen: string[] = []) {
  const base = mkdtempSync(join(tmpdir(), 'vm-roster-test-'));
  roots.push(base);
  const seatState = join(base, 'seat-state');
  const stateRoot = join(base, 'state');
  const root = resRoot(seatState);
  const graphId = (readGraphFile(resolve(import.meta.dir, '../../graphs/triggers/vm-roster.yaml')) as { graph_id: string }).graph_id;
  mkdirSync(join(root, 'spot-workers'), { recursive: true });
  writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers }));

  const open = new Set(preOpen);
  const stops: string[] = [];
  const now = new Date('2026-12-22T10:51:21.000Z');
  const run = (command: string, overrideActuate?: (step: string, host: string) => { status: number | null; stdout: string; stderr: string }) =>
    runNode(
      command,
      { graphId, runId: 'vm-roster-test', input: { stage: 'live', vars: { seatState, stateRoot } }, nodeInput: { root } },
      {
        now: () => now,
        incident: {
          raise: (i: { key: string }) => { open.add(i.key); return 'raised'; },
          resolve: (key: string) => { open.delete(key); return 'resolved'; },
        },
        actuate(step: string, host: string) {
          if (overrideActuate) return overrideActuate(step, host);
          if (step === 'roster-stop') stops.push(host);
          return { status: 0, stderr: '', stdout: step === 'roster' ? rosterRows.join('\n') : '' };
        },
      },
    );

  return { root, open, stops, run };
}

const vm = (name: string, id: string, provider = 'aws') => [provider, name, 'running', 'sim-type', '', id].join('\t');

describe('vm-roster guardian worker awareness', () => {
  test('recognizes active guardian workers (even with 0 or missing hourlyUsd), resolves stale incidents, and keeps ended/stranger/probe-failed open', () => {
    const { root, open, stops, run } = setup(
      [
        { host: 'worker-a', provider: 'aws', instanceId: 'i-a', hourlyUsd: 0.5 },
        { host: 'worker-c', provider: 'aws', instanceId: 'i-c', hourlyUsd: 0 },
        { host: 'worker-e', provider: 'aws', instanceId: 'i-e' },
        { host: 'worker-d', provider: 'gcp', instanceId: 'vm-d', hourlyUsd: 0.5 },
        { host: 'worker-b', provider: 'aws', instanceId: 'i-b', hourlyUsd: 0.5, endedAt: '2026-12-22T09:00:00.000Z' },
      ],
      [
        vm('vm-a', 'i-a'),
        vm('vm-b', 'i-b'),
        vm('worker-a', 'i-x'),
        vm('vm-c', 'i-c'),
        vm('vm-e', 'i-e'),
        vm('vm-d', '-', 'gcp'),
        '#probe-failed\tgcp',
      ],
      ['vm-a', 'vm-c', 'vm-d', 'vm-e'].map(name => `vm-roster-warn:${name}:not-in-map`),
    );

    expect(run('roster-collect').outcome).toBe('ok');
    const judge = run('roster-judge');
    expect(judge.outcome).toBe('stop');
    expect(run('roster-stop').outcome).toBe('ok');

    expect([...open].sort()).toEqual([
      'vm-roster-probe:gcp',
      'vm-roster-warn:vm-b:not-in-map',
      'vm-roster-warn:vm-d:not-in-map',
      'vm-roster-warn:worker-a:not-in-map',
    ]);
    expect(stops).toEqual([]);

    const decisions = JSON.parse(readFileSync(join(root, 'vm-roster', 'decisions.json'), 'utf8')) as {
      decisions: Array<{ host: string; act: string; kind: string }>;
    };
    expect(decisions.decisions.filter(d => d.kind === 'guardian-worker').map(d => [d.host, d.act])).toEqual([
      ['vm-a', 'none'],
      ['vm-c', 'none'],
      ['vm-e', 'none'],
    ]);
  });

  test('failed map read or missing snapshot returns fail rather than ok/none', () => {
    const { run } = setup([], []);
    const collectFail = run('roster-collect', step => ({
      status: step === 'map' ? 1 : 0,
      stdout: '',
      stderr: 'map failed',
    }));
    expect(collectFail.outcome).toBe('fail');
    expect(run('roster-judge').outcome).toBe('fail');
  });
});
