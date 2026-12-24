import { expect, test } from 'bun:test';
import { appendFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOrganSpec, withVerbCalls } from './spec.js';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import { driveLiveOrgan, type LiveElanEnd } from './live.js';
import { captainFleetDoor, captainFleetExpired } from './live-wiring.js';
import { runOrganTick } from './store.js';
import { fileLeaseStore, foldLeases, recordLeaseReceipt } from '../../nexus/cell-writer-lease.js';
import { loadAssignPolicy } from '../../worker/assign.js';

test('live tick reclaims one silent lease, leaves renewed members alone and ignores a late answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-expiry-'));
  try {
    const parsed = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/land-repair/organ.yaml', 'utf8'));
    if (!parsed.spec) throw Error(parsed.errors.join(' '));
    const spec = withVerbCalls(parsed.spec, shippedVerbCatalog().catalog);
    const store = fileLeaseStore(join(root, 'leases.jsonl'));
    const policy = loadAssignPolicy(); if (!policy) throw Error('no policy');
    let now = Date.parse('2026-12-04T01:00:00Z'); let sleeps = 0; let n = 0;
    let late: ((end: LiveElanEnd) => void) | undefined;
    const owner = 'SC1344'; const key = (s: string) => `organ:${spec.id}:test:${s}`;
    const parts = { policy, store, silenceMin: 10, now: () => now };
    const result = await driveLiveOrgan({ spec, units: ['one', 'two', 'three'].map(id => ({ id, goal: id })), maxTicks: 5, tickEveryMs: 1 }, {
      door: captainFleetDoor(parts, owner, key, 'west', spec.id),
      start: async () => { const i = ++n; return { elan: `body-${i}`, body: `body-${i}`, host: i === 1 ? 'east' : 'west', done: new Promise<LiveElanEnd>(resolve => { if (i === 1) late = resolve; }) }; },
      brainOf: () => ({ declared: null, grade: null, route: 'test', family: 'codex', channel: 'native', model: 'test', skipped: [] }),
      tick: (facts, at, deps) => runOrganTick(spec, root, facts, at, deps, deps.ownerGeneration, deps.ownerPhase),
      emit: () => {}, now: () => new Date(now), sleep: async () => {
        if (sleeps++ === 0) {
          now += 11 * 60_000;
          for (const row of [...foldLeases(store.read()).values()].slice(1)) recordLeaseReceipt(store, { version: row.version, cell: row.cell, seat: row.seat, receipt: 'healthy', nowMs: now });
        } else if (sleeps === 2) late?.({ verdict: 'done', reason: 'late', artifacts: [] });
      },
    });
    expect(result.released).toEqual(['slot-1']);
    expect(result.moves.filter(m => m.kind === 'resplit').map(m => [m.slot, m.units])).toEqual([['slot-4', ['one']]]);
    expect(n).toBe(4);
    const latest = [...foldLeases(store.read()).values()];
    expect(latest.map(r => [r.assignment?.worker, r.assignment?.host, !!r.endedAt])).toEqual([
      ['body-1', 'east', true], ['body-2', 'west', false], ['body-3', 'west', false], ['body-4', 'west', false],
    ]);
    expect(result.elans.find(e => e.elan === 'body-1')?.end).toBe('died');
    expect(result.elans.find(e => e.elan === 'body-4')?.end).toBe('running');
    appendFileSync(join(root, 'leases.jsonl'), '{torn');
    expect(() => captainFleetExpired(parts, owner, key)('slot-2', 'body-2', new Date(now + 11 * 60_000))).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
