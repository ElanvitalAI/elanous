import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './hand-compare-outlives-its-pr.js';

test('hand comparisons outlive PR closure or head change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-compare-outlives-'));
  try {
    const scene = simWorldScenarios[0]!, repo = resolve(import.meta.dir, '../../../..');
    expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/land/hand-compare-outlives-its-pr.yaml'), 'utf8')).toContain(scene.id);
    expect(JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/land/hand-compare-outlives-its-pr.json'), 'utf8')).entries[`land/${scene.id}`].expect).toBe('green');
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result.ok ? 'ok' : JSON.stringify(result)).toBe('ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
