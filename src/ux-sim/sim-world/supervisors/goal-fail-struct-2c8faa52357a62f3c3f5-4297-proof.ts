// GOAL-FAIL-STRUCT-2C8FAA52357A62F3C3F5-4297-PROOF — No-change asks whether the goal is already true or impossible
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endAfterShip } from '../../../worker/capsule-ship-to-hq.js';
import { NO_CHANGE_DIAGNOSIS, repairAsk } from '../../../worker/repair-end.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-2C8FAA52357A62F3C3F5-4297-PROOF',
    title: 'No-change asks whether the goal is already true or impossible',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'fleet-no-change'), receipt = join(root, 'end.txt');
      mkdirSync(root, { recursive: true });
      const ended = endAfterShip(
        { state: 'blocked', reason: 'implement-abort=no-diff', turns: 1, sessionId: null, reply: '' },
        { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'FLEET-FAULT', base: 'a'.repeat(40) } },
      );
      writeFileSync(receipt, ended.reply);
      const answer = readFileSync(receipt, 'utf8');
      const question = repairAsk(answer);
      assert.equal(ended.reply, '\nCAPSULE_NO_CHANGE FLEET-FAULT base=' + 'a'.repeat(40));
      assert.ok(question, 'a fleet fault with no changed file must ask for a reason');
      assert.ok(question.includes(NO_CHANGE_DIAGNOSIS));
      assert.ok(question.includes('already true on main'));
      assert.ok(question.includes('not possible'));
      ctx.recorder.event('no-change diagnosis requested', { goal: 'FLEET-FAULT', receipt, question: NO_CHANGE_DIAGNOSIS });
      return { ok: true };
    },
  },
];
