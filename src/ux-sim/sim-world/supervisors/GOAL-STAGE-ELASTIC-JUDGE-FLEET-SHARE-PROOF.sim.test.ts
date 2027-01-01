import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-STAGE-ELASTIC-JUDGE-FLEET-SHARE-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

import { simWorldScenarios as recovery } from '../fleet/judge-via-fleet-body.js';

for (const scene of [...simWorldScenarios, ...recovery]) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-stage-'));
  try {
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('JUDGE-VIA-FLEET-BODY runs the real readCell path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-stage-read-cell-'));
  try {
    const scene = recovery.find(candidate => candidate.id === 'JUDGE-VIA-FLEET-BODY');
    if (!scene) throw new Error('JUDGE-VIA-FLEET-BODY scene is missing');
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
