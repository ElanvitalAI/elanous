import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../kit/fleet-conductor/graph-nodes.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshSupplyAxis, loadLiveSupplySnapshot } from './read.js';
import { SUPPLY_AXES } from './snapshot.js';

test('atomic pointer reader rejects invalid and future samples before launch', () => {
  const directory = mkdtempSync(join(tmpdir(), 'live-supply-read-'));
  try {
    expect(loadLiveSupplySnapshot(directory)).toBeNull();
    writeFileSync(join(directory, 'latest.json'), '{bad');
    expect(loadLiveSupplySnapshot(directory)).toBeNull();
    const now = Date.parse('2026-10-26T12:00:00Z');
    const snapshot = {
      version: 1, sequence: 3, observedAt: '2026-10-26T11:59:00Z', expiresAt: '2026-10-26T12:01:00Z',
      sources: Object.fromEntries(SUPPLY_AXES.map(axis => [axis, {
        status: axis === 'pool' ? 'measured' : 'unknown',
        observedAt: axis === 'pool' ? '2026-10-26T12:02:00Z' : null, reason: null,
      }])),
      values: { pool: { members: [] } },
    };
    writeFileSync(join(directory, 'latest.json'), JSON.stringify(snapshot));
    expect(freshSupplyAxis(loadLiveSupplySnapshot(directory), 'pool', now)).toEqual({ status: 'unavailable', reason: 'unmeasured' });
    snapshot.sources.pool!.observedAt = '2026-10-26T11:59:00Z';
    writeFileSync(join(directory, 'latest.json'), JSON.stringify(snapshot));
    expect(freshSupplyAxis(loadLiveSupplySnapshot(directory), 'pool', now)).toMatchObject({ status: 'fresh', sequence: 3 });
    snapshot.sources.pool!.observedAt = '2026-10-26T11:55:00Z';
    writeFileSync(join(directory, 'latest.json'), JSON.stringify(snapshot));
    expect(freshSupplyAxis(loadLiveSupplySnapshot(directory), 'pool', now)).toEqual({ status: 'unavailable', reason: 'expired' });
    snapshot.sources.pool!.observedAt = { toString: 0, valueOf: 0 } as unknown as string;
    writeFileSync(join(directory, 'latest.json'), JSON.stringify(snapshot));
    const malformed = loadLiveSupplySnapshot(directory);
    expect(malformed).toBeNull();
    expect(freshSupplyAxis(malformed, 'pool', now)).toEqual({ status: 'unavailable', reason: 'missing' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('lost batch is recorded and replacement placement reduces a simulated pending queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-reclaim-'));
  try {
    const oldBatch = 'fc-202612042255-659';
    const goals = Object.fromEntries(Array.from({ length: 88 }, (_, i) => {
      const id = `G-${i}`;
      return [id, { id, version: '0.4.7', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd',
        route: 'goal', why: 'w', status: i === 0 ? 'placed' : 'verified', attempts: 0, at: '2026-12-04T22:55:00.000Z',
        triedHosts: [], goal: `g ${id}`, ...(i === 0 ? { batch: oldBatch, host: 'lost-host' } : {}) }];
    }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: { [oldBatch]: {
      id: oldBatch, host: 'lost-host', goals: ['G-0'], at: '2026-12-04T22:55:00.000Z', state: 'placed',
    } }, pregates: {} }));
    const launches: string[] = [];
    const ports = { hosts: () => ['replacement'], accountPin: () => ({ account: null, why: 'test' }),
      launch: (_host: string, batch: string) => { launches.push(batch); return { ok: true, detail: 'launched' }; },
      readBatch: () => { throw new Error('lost host must not be read'); } } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date('2026-12-06T04:00:00.000Z'), runId: 'test', policy: { ...policy,
      placement: { ...policy.placement, batchGoalsMax: 6 } }, ports };
    nodeHarvest(d);
    expect(readLedger(d).batches[oldBatch]!.state).toBe('lost');
    expect(readLedger(d).goals['G-0']!.status).toBe('verified');
    expect(readLedger(d).goals['G-0']!.attempts).toBe(0);
    expect(readLedger(d).goals['G-0']!.triedHosts).toEqual(['lost-host']);
    expect(readLedger(d).goals['G-0']!.infraRequeues).toBe(1);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain('"kind":"batch-lost","batch":"fc-202612042255-659"');
    expect(Object.values(readLedger(d).goals).filter(g => g.status === 'verified')).toHaveLength(88);
    expect(nodePlace(d).outcome).toBe('placed');
    expect(launches).toHaveLength(1);
    expect(launches[0]).not.toBe(oldBatch);
    expect(readLedger(d).batches[launches[0]!]!.state).toBe('placed');
    expect(readLedger(d).batches[launches[0]!]!.goals).toHaveLength(6);
    expect(readLedger(d).batches[launches[0]!]!.goals).toContain('G-0');
    expect(readLedger(d).goals['G-0']).toMatchObject({ status: 'placed', host: 'replacement', batch: launches[0], attempts: 0 });
    expect(Object.values(readLedger(d).goals).filter(g => g.status === 'verified')).toHaveLength(82);
    expect(88 - Object.values(readLedger(d).goals).filter(g => g.status === 'verified').length).toBe(6);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
