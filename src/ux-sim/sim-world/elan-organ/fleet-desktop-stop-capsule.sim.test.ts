import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fleet-desktop-stop-capsule.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-stop-'));
  try {
    expect(resolveSimKitPackRef('elan-organ/fleet-desktop-stop-capsule')?.scenes).toContain(scene.id);
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
