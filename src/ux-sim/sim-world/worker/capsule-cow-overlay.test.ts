import { expect, test } from 'bun:test';
import { scene, simWorldScenarios } from './GOAL-CAPSULE-COW-OVERLAY-PATCH-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const s of simWorldScenarios) test(s.id, async () => expect(await s.run({} as SimWorldScenarioContext)).toEqual({ ok: true }), 30000);
test('write-through mutation is RED at the catalog entry', async () => {
  await expect(scene('concurrent', true)).rejects.toThrow('write-through contaminated');
});

import { capsuleScene } from '../fleet/subagent-capsule-path.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
test('snapshot lease → real fleet agents → commit-based draft handoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overlay-fleet-'));
  try {
    const r = await capsuleScene(root, true, undefined, true);
    expect(r.childStarts).toBe(0); expect([...r.drafts].sort()).toEqual(['agent-1', 'agent-2', 'agent-3']);
    expect(r.original).toBe('base\n'); expect(r.result.envelopes.every(e => e.state === 'done')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
