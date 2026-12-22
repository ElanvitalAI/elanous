import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/browser-friction.yaml';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RECIPE-FRICTION-LEDGER-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recipe-friction-'));
  try {
    expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('a clean DOM recipe does not suggest a repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-clean-'));
  try {
    const result = await browserBridgeAction({ async agentAction(_action, args) { return { clicked: args.selector }; } }, 'recipe', {
      runId: 'clean', recipe: JSON.stringify({ name: 'clean', questions: { ready: { type: 'noul' } },
        steps: [{ layer: 'dom', target: { 'data-el': 'send' } }] }),
    }, { ledgerRoot: root });
    expect(result.outcome).toBe('done');
    expect(result.friction).toBeUndefined();
    expect(existsSync(join(root, policy.recipe_ledger))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
