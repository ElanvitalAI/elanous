import assert from 'node:assert/strict';
import { join } from 'node:path';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48355-PROOF',
  title: 'Release mail stays on its route and retained ledger rows stay unread',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const now = new Date('2026-12-19T09:00:00Z');
    const open = () => new MsgStore(join(stateRoot, 'mail.db'), {
      now: () => now, addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
    });
    const turns: string[] = [];
    const tick = () => withTickBudget(budget('mail', { mail: 10 }, { clock: () => 0 }), () =>
      liveOwnInboxPass('release-rocket', {
        stateRoot, now, fallback: { address: 'RELEASE-ROCKET', l0: 'OP' },
        openStore() { const store = open(); return { store, close: () => store.close() }; },
        voice: async m => {
          turns.push(m.rawBody ?? m.body);
          return { reply: 'Release checked.', folded: false, refs: [] };
        },
      }));
    const store = open();
    try {
      // Bypass write-time routing to reproduce historical envelopes.
      const post = (to: string, body: string, kind = 'request') =>
        store.post({ from: 'HAND-1', to, body, kind, needsAck: true }, { dedupe: false }).id;
      const first = post('REL', 'Check package');
      const direct = post('RELEASE-ROCKET', 'Check version');
      const second = post('REL', 'Check archive');
      const proof = post('REL', 'Release evidence', 'coord');
      assert.equal((await tick())?.answered, 3);
      assert.equal((await tick())?.answered, 0);
      assert.equal(turns.length, 2);
      const bundle = turns.find(body => body.includes('Check package'));
      assert.ok(bundle && bundle.includes('Check archive'));
      assert.doesNotMatch(bundle, /Check version|Release evidence/);
      assert.equal(store.listReplies(first).length, 1);
      const [reply] = store.listReplies(first);
      assert.equal(reply!.from, 'RELEASE-ROCKET');
      assert.equal(reply!.to, 'HAND-1');
      assert.match(reply!.body, /^via alias REL · Release checked/);
      assert.equal(store.listReplies(second).length, 1);
      const [secondReply] = store.listReplies(second);
      assert.equal(secondReply!.from, 'RELEASE-ROCKET');
      assert.equal(secondReply!.to, 'HAND-1');
      assert.match(secondReply!.body, /^via alias REL · .*Answered in bundled reply/);
      assert.equal(store.listReplies(direct).length, 1);
      assert.doesNotMatch(store.listReplies(direct)[0]!.body, /via alias/);
      assert.equal(store.explicitAck('REL', first), 'acked');
      assert.equal(store.explicitAck('REL', second), 'acked');
      assert.equal(store.explicitAck('RELEASE-ROCKET', direct), 'acked');
      assert.equal(store.explicitAck('REL', proof), null);
      assert.equal(store.listReplies(proof).length, 0);
      ctx.recorder.event('release-mail', { turns: turns.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'release-mail', diff: String(error instanceof Error ? error.stack : error) };
    } finally { store.close(); }
  },
}];
