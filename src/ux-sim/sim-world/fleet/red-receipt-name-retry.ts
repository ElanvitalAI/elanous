// Partial evidence: receipt names that arrive after the first read must not remain unknown forever.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-RECEIPT-NAME-RETRY',
  title: 'Incomplete red receipts are read again when their failing name arrives',
  async run({ universeRoot, recorder }) {
    const state = join(universeRoot, 'state'), seat = join(universeRoot, 'seat');
    const head = 'a1'.repeat(20), dir = join(seat, 'RES/evidence/PREGATE-RED', `7-${head.slice(0, 12)}-server`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 7, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
    writeFileSync(join(dir, 'focused.raw'), '');
    mkdirSync(join(state, 'loop-agents/fleet-conductor'), { recursive: true });
    writeFileSync(join(state, 'loop-agents/fleet-conductor/open-heads.json'), JSON.stringify({ 7: { head, at: 1 } }));
    const ports = liveGoalFactPorts(state, seat);
    assert.deepEqual(ports.redHeads([7]).get(7)?.reds[0]?.names, [], 'unread name stays unknown');
    writeFileSync(join(dir, 'focused.raw'), '(fail) shared failure [1.00ms]\n');
    assert.deepEqual(ports.redHeads([7]).get(7)?.reds[0]?.names, ['shared failure'], 'later named failure is read');
    assert.equal(ports.redHeads([7]).get(7)?.present, true, 'the red is for the present head');
    recorder.event('red-receipt-retry', { pr: 7, named: true });
    return { ok: true };
  },
}];
