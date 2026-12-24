import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { TEST_POOL } from '../machine-infra/availability-net-blip.js';
import { simWorldScenarios } from './GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF.js';

test('supervisors/GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF.yaml'), 'utf8')).toContain('id: GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tailnet-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-GUARDIAN-TAILNET-STATUS-ENOBUFS-HOLD-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    for (const row of ['C1', 'E1', 'U1']) {
      const proof = events.find(event => event.kind === 'row-incident-proof' && (event.data as { row: string }).row === row);
      expect(proof, `${row}: expected an independent incident proof, observed ${JSON.stringify(proof)}`).toMatchObject({
        data: { row, bytes: 1_050_834, selfFailure: null, since: null, pool: expect.arrayContaining(['minih']) },
      });
    }
    expect(events).toContainEqual({ kind: 'stopped-backend', data: { sshCalls: TEST_POOL.length, held: false, refreshed: true } });
    expect(events).toContainEqual({
      kind: 'tailnet-status-overflow', data: { code: 'ENOBUFS', status: null, stdoutBytes: 0 },
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('live status memo preserves transient peers across a failed refresh and pulse', () => {
  const { chmodSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const { netBlipWorld } = require('../machine-infra/availability-net-blip.js') as typeof import('../machine-infra/availability-net-blip.js');
  const { liveTailnetProbeError, liveTransientPeer, resetTailnetMemo, hqNetworkDegraded, liveAvailabilityPolicy } = require('../../../kit/resource-facts/availability.js') as typeof import('../../../kit/resource-facts/availability.js');
  const root = mkdtempSync('/tmp/sim-tailnet-memo-');
  const oldPath = process.env.PATH;
  const oldNow = Date.now;
  try {
    const status = join(root, 'status.json');
    const binary = join(root, 'tailscale');
    writeFileSync(binary, `#!/bin/sh\n/bin/cat '${status}'\n`);
    chmodSync(binary, 0o755);
    process.env.PATH = `${root}:${oldPath ?? ''}`;
    let clock = oldNow();
    Date.now = () => clock;
    resetTailnetMemo();
    const retired = TEST_POOL.slice(1);
    writeFileSync(status, JSON.stringify({ BackendState: 'Running', Peer: Object.fromEntries(retired.map(host => [host, { HostName: host, Ephemeral: true }])) }));
    expect(liveTransientPeer(retired[0]!)).toBe(true);
    const { tailnetStatusBufferLimit } = require('../../../kit/tailnet-status.js') as typeof import('../../../kit/tailnet-status.js');
    writeFileSync(status, Buffer.alloc(tailnetStatusBufferLimit() + 1024 * 1024, 0x20));
    clock += (liveAvailabilityPolicy().tailnetStatusTtlSec + 1) * 1000;
    expect(liveTailnetProbeError()?.reason).toBe('ENOBUFS');
    const world = netBlipWorld(root);
    world.pulse(0);
    world.pulse(1, retired, null, { transientPeer: liveTransientPeer, diskFreeMb: 50_001 });
    expect(hqNetworkDegraded(root)).toBe(false);
    expect(world.facts().hosts.find(host => host.host === TEST_POOL[0])?.diskFreeMb).toBe(50_001);
    expect(world.events).not.toContain('hq-network-degraded');
  } finally {
    Date.now = oldNow;
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    resetTailnetMemo();
    rmSync(root, { recursive: true, force: true });
  }
});
