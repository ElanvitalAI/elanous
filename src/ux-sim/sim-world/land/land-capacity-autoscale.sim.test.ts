import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-capacity-autoscale.js';

test('land backlog is measured and the missing guardian scaling is registered red', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-capacity-scene-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: false, reason: 'authoritative ready backlog does not drive guardian slot scaling', diff: 'expected cap 3 within available capacity 4; observed 1' });
    expect(events.find(e => e.kind === 'land-graph')?.data).toMatchObject({ ready: 6, backlog: { count: 6, ageMaxMin: 60 } });
    // 출처: #42971 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(events.find(e => e.kind === 'guardian-decision')?.data).toMatchObject({ input: { ready: 6, ageMaxMin: 60, available: 4 }, plan: { cap: 1 }, expectedCap: 3 });
    const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/land/land-capacity-autoscale.json'), 'utf8')).entries['land/LAND-CAPACITY-AUTOSCALE'];
    expect(row).toMatchObject({ expect: 'red', redReason: 'authoritative ready backlog does not drive guardian slot scaling' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
