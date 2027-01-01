import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';
import { nodeResumeElsewhere, readLedger } from './graph-nodes.js';

test('an interrupted open-case goal is not requeued while unrelated work is', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-reclaim-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'held', () => false, {
      fetchCheckpoints: () => ({ ok: true, refs: [] }),
      drain: (host) => ({ host, signal: 'interrupt', at: Date.parse('2026-12-27T00:00:00Z'), time: '2026-12-27T00:01:00Z' }),
      machineEnded: () => true,
    }, loadSpotCheckpointPolicy('graphs/policies/spot-checkpoint.yaml'));
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    ledger.goals.held = { ...ledger.goals.held, status: 'placed', host: 'server', batch: 'old' };
    ledger.goals.free = { ...ledger.goals.held, id: 'free' };
    ledger.batches.old = { id: 'old', host: 'server', state: 'placed', ship: true, goals: ['held', 'free'], at: '2026-12-27T00:00:00Z' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'mass', fleetSources: [JSON.stringify(['old', 'held'])] }) + '\n');
    const d = r.d(new Date('2026-12-27T00:05:00Z'));
    nodeResumeElsewhere(d, 'server');
    expect(readLedger(d).goals.held?.status).toBe('placed');
    expect(readLedger(d).goals.free?.status).toBe('verified');
    nodeResumeElsewhere(d, 'server');
    expect(readLedger(d).goals.held?.status).toBe('placed');
    writeFileSync(join(root, 'failure-inbox.jsonl'), '{broken\n');
    expect(() => nodeResumeElsewhere(d, 'server')).toThrow();
    expect(readLedger(d).goals.held?.status).toBe('placed');
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'case', ref: 'fleet:outcome', mass: 'count', status: 'closed', proof: 'probe passed', fleetSources: [JSON.stringify(['old', 'held'])] }) + '\n');
    nodeResumeElsewhere(d, 'server');
    expect(readLedger(d).goals.held?.status).toBe('verified');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
