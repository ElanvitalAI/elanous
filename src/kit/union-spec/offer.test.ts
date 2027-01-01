import { describe, expect, test } from 'bun:test';
import { decisionOffer } from './offer.js';
import type { AloneRules } from './schema.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

describe('decision offer', () => {
  // 출처: #64262 synthetic policy fixture; these values are test inputs, not operational limits.
  const rules: AloneRules = { files: 50, piece: 20, room: 2, minutes: 3, pattern_minutes: { 'group-chat': 27 } };
  test('uses policy estimates, not numbers in the question', () => {
    const offer = decisionOffer('group-chat', 'Wait 99 minutes?', rules);
    expect(offer?.minutes).toEqual({ alone: 3, way: 27 });
    expect(offer?.choices.map(choice => choice.name)).toEqual(['Answer alone · about 3 min', 'Debate · about 27 min']);
  });
  test('does not invent a missing measurement', () => {
    expect(decisionOffer('generator-verifier', 'Question?', rules)).toBeNull();
  });
});

test('supervisor proof runs the real offer in both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64262-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-64262', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-64262-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // 출처: #64262 simulation engine startup on shared hosts.
