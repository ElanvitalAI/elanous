import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodePlace, type ConductorPorts, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world } from './repair-goals-go-to-subagents.js';

test('a deferred repair reserves before it seeds or starts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-seed-reservation-'));
  try {
    const w = await world(root, { 42: { branch: 'fleet/repair-42' } });
    const d = w.d();
    let seeds = 0;
    const seed = d.ports.seedRepair!;
    d.ports.seedRepair = ((...args) => { seeds++; return seed(...args); }) satisfies NonNullable<ConductorPorts['seedRepair']>;
    const result = nodePlace({ ...d, deferLaunch: true });
    const jobs = (result.queuedLaunches ?? []) as LaunchJob[];
    expect(jobs.length).toBe(1);
    expect(seeds).toBe(0);
    expect(w.launches.length).toBe(0);
    expect(w.row().status).toBe('placed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
