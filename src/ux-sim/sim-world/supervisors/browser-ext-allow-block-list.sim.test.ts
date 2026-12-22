import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseExtensionsPolicy } from '../../../../apps/desktop/src/browser-extensions.js';
import { simWorldScenarios } from './GOAL-BROWSER-EXT-ALLOW-BLOCK-LIST-PROOF.js';

const root = join(import.meta.dir, '../../../..');
const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-browser-ext-allow-block-list-proof.json'), 'utf8'));
const pack = parse(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-browser-ext-allow-block-list-proof.yaml'), 'utf8'));
for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(pack.scenarios.some((row: { id: string }) => row.id === scene.id)).toBe(true);
    const universeRoot = mkdtempSync(join(tmpdir(), 'extension-policy-'));
    try {
      const result = await scene.run({ universeRoot, recorder: { event() {} } } as never);
      expect(result).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

test('malformed block policy fails closed; empty and repeated lists are explicit', () => {
  const raw = parse(readFileSync(join(root, 'graphs/policies/desktop-browser-extensions.yaml'), 'utf8'));
  for (const block of [undefined, null, 'all', [''], [42], ['z'.repeat(32)]]) {
    expect(() => parseExtensionsPolicy({ extensions: { ...raw.extensions, block } })).toThrow('extensions.block');
  }
  expect(parseExtensionsPolicy({ extensions: { ...raw.extensions, block: [] } }).block).toEqual([]);
  const block = raw.extensions.block;
  expect(parseExtensionsPolicy({ extensions: { ...raw.extensions, block: [...block, ...block] } }).block).toEqual(block);
});
