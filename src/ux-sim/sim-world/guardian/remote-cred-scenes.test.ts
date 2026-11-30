// REMOTE-CRED-MIRROR-FRESH sim scenes under bun test — seeds 1–5 × legacy/graph labels (a seeded random per run · the pack rows
// in sim-world-guardian.yaml run the same module through `eln sim world run guardian --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import type { SimWorldScenarioContext } from '../types.js';
import { seededRandom } from '../fed-org/model.js';
import { remoteCredScenarios } from './remote-cred-scenes.js';
import { simWorldDevices } from './scenarios.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); resetGuardianDef(); });

test('the scene list is literal', () => {
  expect(remoteCredScenarios.map(s => s.id)).toEqual(['GRD-KEYS-REMOTE-MIRROR', 'GRD-KEYS-REMOTE-LEASE']);
});

test('GRD-KEYS-REMOTE-* · seeds 1–5 × legacy/graph green', async () => {
  const out: string[] = [];
  for (const scene of remoteCredScenarios) for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'guardian-remote-cred-')); roots.push(universeRoot);
    const base = { world: 'guardian', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} } };
    const devices = new Map<string, unknown>();
    for (const def of simWorldDevices) devices.set(def.id, await def.create(base as never));
    const ctx = { ...base, device: <T>(id: string) => devices.get(id) as T, random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)) } as unknown as SimWorldScenarioContext;
    const r = await scene.run(ctx);
    out.push(`${scene.id} ${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    resetGuardianDef();
  }
  expect(out).toEqual(['GRD-KEYS-REMOTE-MIRROR', 'GRD-KEYS-REMOTE-LEASE'].flatMap(id => ['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `${id} ${e}/${s} green`))));
}, 120_000);
