import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-CHROME-SAME-RECIPE-PROOF.js';

test('scene E repeats the same recipe through the extension and preserves receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chrome-recipe-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root,
      recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['recipe.extension.success', 'recipe.extension.refused']);
    const expected = JSON.parse(readFileSync(join(import.meta.dir,
      '../../worlds/expect/supervisors/goal-browser-ext-chrome-same-recipe-proof.json'), 'utf8'));
    expect(expected.entries['supervisors/GOAL-BROWSER-EXT-CHROME-SAME-RECIPE-PROOF'].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
