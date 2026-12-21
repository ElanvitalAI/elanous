import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserBridgeAction } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RUN-TO-SIMKIT-PROOF.js';

test('one live recipe yields one scene and rejects two mutations offline', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const paused = await browserBridgeAction({ async agentAction() { return { handoff: true }; } }, 'recipe', {
      runId: 'paused', recipe: JSON.stringify({ name: 'pause', questions: { ready: { type: 'noul' } },
        steps: [{ layer: 'dom', target: { 'data-el': 'send' } }] }),
    }, { ledgerRoot: universeRoot });
    expect(paused.outcome).toBe('needs-human');
    expect(paused.scene).toBeUndefined();
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
