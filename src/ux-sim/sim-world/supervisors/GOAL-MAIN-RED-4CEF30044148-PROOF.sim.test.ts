import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-4CEF30044148-PROOF.js';

test('the historical hardcode is caught while the real current ratchet passes', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(resolve(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MAIN-RED-4CEF30044148-PROOF.yaml'), 'utf8');
  const expectRow = JSON.parse(readFileSync(resolve(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MAIN-RED-4CEF30044148-PROOF.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-MAIN-RED-4CEF30044148-PROOF');
  expect(expectRow.entries['supervisors/GOAL-MAIN-RED-4CEF30044148-PROOF'].expect).toBe('green');
  const events: { kind: string; data: unknown }[] = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'ratchet-proof-'));
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { kind: 'ratchet.current', data: { violations: [] } },
      { kind: 'ratchet.historical-source', data: { oldViolations: ['core-feature-hardcode-added:src/ux-sim/sim-world/land/direct-land-identity.ts:comparison:n.node_id:batch-receipt'], currentViolations: [] } },
      { kind: 'ratchet.ignored-symlink', data: { violations: [] } },
      { kind: 'ratchet.fixture-additions', data: { violations: ['plugin-code-added:plugins/extra.ts', 'core-feature-hardcode-added:src/probe.ts:comparison:x.featureId:sample-feature'] } },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
