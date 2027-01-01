import assert from 'node:assert/strict';
import { doorRules, type House } from '../../../device-door/door-rules.js';
import type { Device } from '../../../device-door/device-list.js';
import { plainWish } from '../../../exec-requests/plain-wishes.js';
import { simWorldScenarios as guestScenarios } from './GUEST-RULES-HAVE-THEIR-PLACE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63198-PROOF',
  title: 'Guest rules have their own place',
  async run(ctx) {
    try {
      // The real rule registry asks the house for its guest invitation.
      const house: House = { root: ctx.universeRoot, sources: { invite: () => ['Draw a whale'], work: async () => [], asks: async () => [], start: async () => { throw new Error('unexpected start'); }, answer: async () => 'gone' }, now: () => 0, here: () => [], tell: () => false, tellAll: () => {}, look: () => {} };
      const welcome = doorRules(house).welcome({} as Device);
      assert.deepEqual(welcome.invite, ['Draw a whale']);
      assert.equal(welcome.guests, true);
      // The real wish registry recognizes the existing drawing and skips a missing graph.
      const drawing = plainWish('우주를 나는 고래 그려 줘', { root: ctx.universeRoot }, (id) => id === 'guest-drawing');
      assert.equal(drawing && 'graphId' in drawing.wish ? drawing.wish.graphId : null, 'guest-drawing');
      assert.equal(plainWish('우주를 나는 고래 그려 줘', { root: ctx.universeRoot }, () => false), null);
      // The existing device scene covers admission, privacy, refusal and a broken rule.
      const result = await guestScenarios[0]!.run(ctx);
      assert.equal(result.ok, true, JSON.stringify(result));
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
