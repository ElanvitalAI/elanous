import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { browserBridgeAction, type ScreenHand } from '../../../../apps/desktop/src/browser-pane-handoff.js';
import { BrowserActionError } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-SELFHEAL-SELECTOR-REPAIR-ROW-PROOF',
  title: 'Selector drift re-infers once and records one repair',
  async run(ctx) {
    const ledgerRoot = join(ctx.universeRoot, 'browser-repairs');
    let drift = false, fail = false, inputs = 0, captures = 0;
    const pane = { async agentAction(_action: string, args: Record<string, unknown>) {
      if (drift) throw new BrowserActionError('not-found', 'Synthetic selector drift');
      inputs++;
      return { clicked: args.selector };
    } };
    const rows = (runId: string) => {
      const file = join(ledgerRoot, runId, 'recipe-repairs.jsonl');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    };
    let currentRun = '';
    const hand: ScreenHand = {
      allowedApps: ['Fixture'],
      async capture() {
        captures++;
        return { app: 'Fixture', width: 1, height: 1, pixels: new Uint8Array(4), regions: [] };
      },
      async perform(target) {
        assert.equal(target, 'finish');
        assert.equal(rows(currentRun).length, 1, 'repair intent must exist before action');
        if (fail) return 'failed';
        inputs++;
        return 'done';
      },
    };
    const invoke = (runId: string, count = 1, device: ScreenHand | null = hand) => {
      currentRun = runId;
      return browserBridgeAction(pane, 'recipe', { runId, recipe: JSON.stringify({
        // A different step count is a new recipe: main's SimKit regression gate holds a changed revision of the same name.
        name: count === 1 ? 'finish-task' : `finish-task-${count}-steps`, questions: { ready: { type: 'noul' } },
        steps: Array.from({ length: count }, () => ({ layer: 'dom', target: { 'data-el': 'finish' } })),
      }) }, { ledgerRoot, hand: device });
    };
    assert.equal((await invoke('stable')).outcome, 'done');
    assert.equal(rows('stable').length, 0);
    assert.equal(captures, 0);
    drift = true; // Synthetic missing selector at the real desktop bridge recipe entry point.
    const repaired = await invoke('drift');
    assert.equal(repaired.outcome, 'done');
    assert.equal(captures, 1);
    assert.equal(inputs, 2);
    assert.deepEqual(rows('drift'), [{ runId: 'drift', recipeId: 'finish-task', step: 1, target: 'finish',
      attempt: 1, reason: 'selector-missing', action: 'screen-reinference', status: 'attempted',
      outcomeLedger: 'ledger.jsonl', suggestion: 'Review the selector before updating the approved recipe' }]);
    const actionRows = readFileSync(join(ledgerRoot, 'drift', 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(actionRows.at(-1).result, 'done');
    assert.equal((await invoke('bounded', 2)).outcome, 'done');
    assert.equal(captures, 3);
    assert.equal(rows('bounded').length, 1);
    fail = true;
    assert.equal((await invoke('failed')).outcome, 'needs-human');
    assert.equal(captures, 4);
    assert.equal(rows('failed').length, 1);
    assert.equal((await invoke('no-hand', 1, null)).outcome, 'needs-human');
    assert.equal(captures, 4);
    // Ledger failure must stop before capture or action (portable even when tests run as root).
    mkdirSync(join(ledgerRoot, 'unwritable', 'recipe-repairs.jsonl'), { recursive: true });
    assert.equal((await invoke('unwritable')).outcome, 'failed');
    assert.equal(captures, 4);
    assert.equal(inputs, 4);
    ctx.recorder.event('selector.repair', { outcome: repaired.outcome, repairs: rows('drift').length,
      reinferences: 1, bounded: true, procLifecycle: 'n/a: no process creation' });
    return { ok: true };
  },
}];
