import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendHarvestRow, dailySummaries, harvestPaths, parseHarvestRoutePolicy, promotionVerdict, readHarvestRows, summarizeHarvest } from '../../../kit/fleet-harvest-route/index.js';

 test('fleet pass then observed merge is counted at the picked head', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-route-repair-'));
  try {
    const now = new Date('2026-12-22T04:00:00Z'), head = 'a'.repeat(40);
    const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
    const paths = harvestPaths(dir, policy);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 1: { pr: 1, state: 'pass', head, cell: null, at: now.toISOString() } } }));
    let state = 'OPEN';
    const ports = { prView: () => ({ state, isDraft: true, head, createdAt: '2026-12-22T03:50:00Z' }), prReady: () => true, hosts: () => [], readBatch: () => null } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } };
    await nodePass(d);
    expect(readHarvestRows(paths).some(r => r.event === 'claim' && r.granted && r.head === head)).toBe(true);
    state = 'MERGED';
    nodeHarvest({ ...d, now: new Date(now.getTime() + 60_000) });
    nodeHarvest({ ...d, now: new Date(now.getTime() + 90_000) });
    const rows = readHarvestRows(paths);
    expect(rows.filter(r => r.event === 'landed').map(r => [r.pr, r.head])).toEqual([[1, head]]);
    expect(summarizeHarvest(rows, now.getTime(), now.getTime() + 120_000, policy.fleetTtlMin).fleet.landRate).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('different merged head is not attributed; three observed same-head landings promote', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-route-promotion-'));
  try {
    const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
    const paths = harvestPaths(dir, policy), head = 'a'.repeat(40), other = 'b'.repeat(40);
    let currentHead = head, state = 'OPEN';
    const ports = { prView: () => ({ state, isDraft: true, head: currentHead, createdAt: new Date(time - 600_000).toISOString() }), prReady: () => true, hosts: () => [], readBatch: () => null } as unknown as ConductorPorts;
    let time = Date.parse('2026-12-20T04:00:00Z');
    const base: ConductorDeps = { dir, now: new Date(time), runId: 'sim', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } };
    for (let day = 0; day < 3; day++) {
      time = Date.parse('2026-12-20T04:00:00Z') + day * 86_400_000;
      const pr = day + 10, now = new Date(time);
      state = 'OPEN'; currentHead = head;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { [pr]: { pr, state: 'pass', head, cell: null, at: now.toISOString() } } }));
      await nodePass({ ...base, now });
      state = 'MERGED'; currentHead = other;
      nodeHarvest({ ...base, now: new Date(time + 30_000) });
      expect(readHarvestRows(paths).filter(r => r.event === 'landed' && r.pr === pr)).toEqual([]);
      currentHead = head;
      nodeHarvest({ ...base, now: new Date(time + 60_000) });
      const at = new Date(time + 60_000).toISOString();
      appendHarvestRow(paths, { at, pr: pr + 100, head: other, harvester: 'shell', event: 'claim', granted: true });
      appendHarvestRow(paths, { at, pr: pr + 100, head: other, harvester: 'shell', event: 'landed' });
    }
    const days = dailySummaries(readHarvestRows(paths), time + 120_000, 3, policy);
    expect(days.map(d => d.fleet.landRate)).toEqual([1, 1, 1]);
    expect(promotionVerdict(days, policy).stage).toBe('shell-safety-net-only');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
