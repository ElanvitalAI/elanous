import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from './GOAL-BROWSER-ENTERPRISE-POLICY-PACK-PROOF.js';

const root = join(import.meta.dir, '../../../..');
const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-browser-enterprise-policy-pack-proof.json'), 'utf8'));
const pack = parse(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-browser-enterprise-policy-pack-proof.yaml'), 'utf8'));

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(expected.entries[`supervisors/${scene.id}`].expect).toBe('green');
    expect(pack.scenarios.some((row: { id: string }) => row.id === scene.id)).toBe(true);
    const universeRoot = mkdtempSync(join(tmpdir(), 'enterprise-policy-pack-'));
    try {
      const result = await scene.run({ universeRoot, recorder: { event() {} } } as never);
      expect(result).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
