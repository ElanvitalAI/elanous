import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scaleOutScene } from './GOAL-M5-SUBAGENT-SCALE-OUT-PROOF.js';
import { runSimWorlds } from '../kernel.js';

test('N=5 registered scene is GREEN on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm5-scale-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both',
      only: 'GOAL-M5-SUBAGENT-SCALE-OUT-PROOF', stateRoot: root,
      runId: 'm5-scale', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000); // Safety budget for two real git lifecycle runs, not a timing assertion.

test('serial lane mutation is RED despite five successful outputs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm5-serial-'));
  try {
    const result = await scaleOutScene(root, true);
    expect(result.ok).toBe(false);
    expect(result.evidence.peak).toBe(1);
    expect(result.evidence.drafts).toHaveLength(5);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
