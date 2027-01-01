import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../supervisors/goal-land-repair-61545-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('quality board and historical canvas diagnostics both run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-board-'));
  const events: string[] = [];
  const ctx = {
    world: 'fleet', scenarioId: 'QUALITY-BOARD-IN-WEAVE', seed: 1, engine: 'legacy', universeRoot: root,
    recorder: { event: (name: string) => events.push(name) },
    readProduct: (path: string) => readFileSync(path, 'utf8'), random: () => 0.5,
    device: () => { throw new Error('unexpected device'); },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('quality.board.canvas');
    expect(events).toContain('canvas.failed-step-diagnostic');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
