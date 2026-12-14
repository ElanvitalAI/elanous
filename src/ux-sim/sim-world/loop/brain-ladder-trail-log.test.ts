import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './brain-ladder-trail-log.js';

test('BRAIN-LADDER-TRAIL-LOG · synthetic ladder (skip·fail·ok) logs loop-voice line with step results and ms', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-brain-ladder-trail-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'loop',
      scenarioId: 'BRAIN-LADDER-TRAIL-LOG',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;

    expect(simWorldScenarios.map((s) => s.id)).toEqual(['BRAIN-LADDER-TRAIL-LOG']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });

    const rows = (events.find((e) => e.kind === 'brain-ladder-trail-log')?.data as {
      rows: Array<{ seed: number; site: string; grade: string | null; model: string; trailCount: number; logLine: string }>;
    }).rows;
    expect(rows.length).toBe(3);
    for (const r of rows) {
      expect(r.grade).toBe('super');
      expect(r.model).toBe('openrouter/glm-4.5');
      expect(r.trailCount).toBe(2);
      expect(r.logLine).toContain(r.site);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
