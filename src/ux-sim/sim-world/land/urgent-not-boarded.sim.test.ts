import { expect, test, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './urgent-not-boarded.js';

setDefaultTimeout(60_000); // not-policy: synthetic git repositories and process startup
test('urgent head returns to the hand only after ten minutes outside a train', async () => {
  const root = mkdtempSync(join(tmpdir(), 'urgent-hand-'));
  try {
    const scene = simWorldScenarios[0]!, repo = resolve(import.meta.dir, '../../../..');
    expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/land/urgent-not-boarded.yaml'), 'utf8')).toContain(scene.id);
    expect(JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/land/urgent-not-boarded.json'), 'utf8')).entries[`land/${scene.id}`].expect).toBe('green');
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result.ok ? 'ok' : JSON.stringify(result)).toBe('ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
