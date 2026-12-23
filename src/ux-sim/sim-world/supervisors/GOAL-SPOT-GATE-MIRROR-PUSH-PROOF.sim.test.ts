import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-GATE-MIRROR-PUSH-PROOF.js';

test('supervisors/GOAL-SPOT-GATE-MIRROR-PUSH-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-mirror-proof-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot: root, recorder: { event(_n: string, p: unknown) { events.push(p); } } } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios[0]!.id).toBe('GOAL-SPOT-GATE-MIRROR-PUSH-PROOF');
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0); // 출처: #49658 — 장면 실행이 recorder 이벤트를 최소 1건 남기는지 확인
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
