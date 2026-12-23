import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './judge-collect-changed-only.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

for (const engine of ['legacy', 'graph'] as const) {
  test(`JUDGE-COLLECT-CHANGED-ONLY judge scene (${engine})`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'judge-collect-changed-'));
    roots.push(universeRoot);
    const scene = simWorldScenarios[0]!;
    expect(scene.id).toBe('JUDGE-COLLECT-CHANGED-ONLY');
    const events: { name: string; fields: Record<string, unknown> }[] = [];
    const out = await scene.run({
      universeRoot, seed: 0, world: 'judge', scenarioId: scene.id, engine, random: () => 0,
      recorder: { event: (name: string, fields: Record<string, unknown>) => { events.push({ name, fields }); } },
      device: () => { throw new Error('no device'); },
    } as unknown as Parameters<typeof scene.run>[0]);
    expect(out).toEqual({ ok: true });
    const passes = events.filter(e => e.name === 'collect-changed:pass');
    expect(passes.length).toBe(3);
    expect(passes[0]!.fields.lists).toBe(1);
    expect(passes[1]!.fields.cached).toBe(3);
    expect(passes[2]!.fields.lists).toBe(1); // 106 PRs list the lane as often as the 7-PR tick
    expect(events.some(e => e.name === 'collect-changed:mutations')).toBe(true);
  });
}
