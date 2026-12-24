import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './urgent-switch-goes-back.js';

test('urgent trial returns to zero when landings fall or cannot be counted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'urgent-trial-'));
  try {
    const scene = simWorldScenarios[0]!, repo = resolve(import.meta.dir, '../../../..');
    expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/land/urgent-switch-goes-back.yaml'), 'utf8')).toContain(scene.id);
    expect(JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/land/urgent-switch-goes-back.json'), 'utf8')).entries[`land/${scene.id}`].expect).toBe('green');
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result.ok ? 'ok' : JSON.stringify(result)).toBe('ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
