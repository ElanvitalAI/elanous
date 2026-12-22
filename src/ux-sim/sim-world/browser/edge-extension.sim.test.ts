import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-HUMAN-EDGE-EXTENSION-WIN-PROOF.js';
import { companionReadiness } from '../../../browser-companion/edge-readiness.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import policyPack from '../../../../graphs/policies/browser-companion.yaml';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'edge-recipe-'));
  const events: string[] = [];
  try {
    expect(await scene.run({ universeRoot: root,
      recorder: { event: (name: string) => events.push(name) } } as never)).toEqual({ ok: true });
    expect(events).toEqual(scene.id === 'GOAL-BROWSER-HUMAN-EDGE-EXTENSION-WIN-PROOF'
      ? ['recipe.extension.success', 'recipe.extension.refused'] : ['recipe.edge.readiness']);
    const expected = JSON.parse(readFileSync(join(import.meta.dir,
      '../../worlds/expect/browser/goal-browser-human-edge-extension-win-proof.json'), 'utf8'));
    expect(expected.entries[`browser/${scene.id}`].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Edge version is browser metadata, never the extension package version; policy clamps', () => {
  const policy = parseCompanionPolicy();
  expect(companionReadiness({ browser: 'Edge' }, policy.edge).code).toBe('edge-version-unknown');
  expect(companionReadiness({ browser: 'Edge', browserVersion: 'invalid' }, policy.edge).ready).toBe(false);
  expect(companionReadiness({ browser: 'Edge', browserVersion: `${policy.edge.minimumMajor}.0.1` }, policy.edge).ready).toBe(true);
  expect(parseCompanionPolicy({ ...policyPack, edge: { minimum_major: 10000, managed_install_allowed: 'true' } }).edge)
    .toEqual({ minimumMajor: 999, managedInstallAllowed: false });
});

test('Windows Edge user agent reports Edge version even when Chrome appears first', () => {
  const { browserIdentity } = require('../../../../apps/browser-extension/core.js');
  expect(browserIdentity('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36 Edg/129.0.0.0'))
    .toEqual({ browserName: 'Edge', browserVersion: '129.0.0.0' });
});
