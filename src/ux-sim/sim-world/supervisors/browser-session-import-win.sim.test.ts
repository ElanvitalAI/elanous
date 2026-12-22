import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import expected from '../../worlds/expect/supervisors/goal-browser-session-import-win-proof.json';
import { simWorldScenarios } from './GOAL-BROWSER-SESSION-IMPORT-WIN-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'windows-session-'));
  try {
    expect(expected.entries).toHaveProperty(`supervisors/${scene.id}.expect`, 'green');
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
