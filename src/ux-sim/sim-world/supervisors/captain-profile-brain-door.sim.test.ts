import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './captain-profile-brain-door.js';

test('supervisors/CAPTAIN-PROFILE-BRAIN-DOOR sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/captain-profile-brain-door.yaml'), 'utf8')).toContain('id: CAPTAIN-PROFILE-BRAIN-DOOR');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/captain-profile-brain-door.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/CAPTAIN-PROFILE-BRAIN-DOOR']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['CAPTAIN-PROFILE-BRAIN-DOOR']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-captain-door-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'CAPTAIN-PROFILE-BRAIN-DOOR', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const facts = readFileSync(join(universeRoot, 'captain-brain-events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(facts[0]).toMatchObject({ event: 'brain-observed', route: 'claude-acp', provider: 'claude', fact: 'fail' });
    expect(['auth', 'expired']).toContain(facts[0].class);
    expect(facts.map(f => [f.route, f.fact])).toEqual([['claude-acp', 'fail'], ['terra', 'ok'], ['terra', 'ok']]);
    expect(events).toContainEqual({ kind: 'captain.brain-door', data: expect.objectContaining({ routes: ['claude-acp', 'terra'], secondRoutes: ['terra'] }) });
    expect(events).toContainEqual({ kind: 'captain.brain-door', data: expect.objectContaining({ c3RefusalRoutes: ['claude-acp', 'terra'] }) });
    expect(events).toContainEqual({ kind: 'captain.brain-door', data: expect.objectContaining({ c3PolicyError: expect.stringContaining('brain-door.yaml invalid') }) });
    const refusalFacts = readFileSync(join(universeRoot, 'captain-brain-refusal-events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(refusalFacts.map((f: { route: string; fact: string }) => [f.route, f.fact])).toEqual([['claude-acp', 'fail'], ['terra', 'fail']]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
