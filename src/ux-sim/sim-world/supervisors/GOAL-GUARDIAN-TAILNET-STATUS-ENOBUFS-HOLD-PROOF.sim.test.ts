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
    expect(events).toContainEqual({ kind: 'stopped-backend', data: { sshCalls: TEST_POOL.length, held: false, refreshed: true } });
    expect(events).toContainEqual({
      kind: 'tailnet-status-overflow', data: { code: 'ENOBUFS', status: null, stdoutBytes: 0 },
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
