import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-NO-TURN-LIMIT-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'no-turn-limit-'));
  try { expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
