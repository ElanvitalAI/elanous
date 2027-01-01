import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, runConductorNode, timedDeps, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';

test('a harvest says how long it stood in line and which question took its time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harvest-time-'));
  try {
    const ports = { hosts: () => { Bun.sleepSync(600); return []; }, preemptible: () => false, readBatch: () => null, mail: () => true } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date(), runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const timed = timedDeps(d);
    timed.d.ports.hosts('x'); timed.d.ports.preemptible!('h');
    expect(Object.keys(timed.spentMs())).toEqual(['hosts']);
    await runConductorNode('harvest', d);
    const row = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).find(e => e.kind === 'harvest-timing');
    expect(Object.keys(row.spentMs)).toEqual(['hosts']);
    expect(row.turnMs - row.waitMs).toBeGreaterThanOrEqual(row.spentMs.hosts);   // the time in line is not counted to a question
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
