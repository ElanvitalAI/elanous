import assert from 'node:assert/strict';
import { join } from 'node:path';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF',
  title: 'Loop agents answer old and forwarded alias mail once under their canonical identity',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const now = new Date('2026-12-19T09:00:00Z');
    const open = (forward = false) => new MsgStore(join(stateRoot, 'mail.db'), {
      now: () => now, addressBook: forward ? 'live' : null, readers: null,
      cosDoor: null, batonDir: null, incidentStateRoot: null,
    });
    const voiced: number[] = [];
    const tick = (id: string) => withTickBudget(budget('mail', { mail: 10 }, { clock: () => 0 }), () =>
      liveOwnInboxPass(id, {
        stateRoot, now, fallback: { address: id.toUpperCase(), l0: 'OP' },
        openStore() { const store = open(true); return { store, close: () => store.close() }; },
        voice: async m => {
          voiced.push(Number(m.id));
          return { reply: 'Capacity checked. Two slots are free.', folded: false, refs: [] };
        },
      }));
    let store = open();
    try {
      // Preserve the original envelopes, as on a ledger predating the write-time redirect.
      const ask = (to: string) => store.post({ from: 'OP', to, kind: 'request', intent: 'request',
        needsAck: true, body: 'How much capacity is available?' }, { dedupe: false }).id;
      const infra = ask('RES-INFRA');
      const direct = ask('GUARDIAN');
      const other = ask('HAND-STEWARD');
      assert.equal(store.getMessage(infra)?.to, 'RES-INFRA');
      store.close();
      store = open(true);
      const routed = ask('RES');
      assert.equal(store.getMessage(routed)?.to, 'GUARDIAN');
      const verify = (id: number, from: string, alias?: string) => {
        assert.ok(voiced.includes(id), `request #${id} never reached the voice`);
        const rows = store.listReplies(id);
        assert.equal(rows.length, 1);
        const [reply] = rows;
        assert.equal(reply!.from, from);
        assert.equal(reply!.to, 'OP');
        assert.match(reply!.body, /Two slots are free/);
        if (alias) assert.ok(reply!.body.includes(`via alias ${alias} ·`));
        else assert.doesNotMatch(reply!.body, /via alias/);
        assert.equal(store.explicitAck(store.getMessage(id)!.to, id), 'acked');
      };
      await tick('guardian');
      verify(infra, 'GUARDIAN', 'RES-INFRA');
      verify(direct, 'GUARDIAN');
      verify(routed, 'GUARDIAN', 'RES');
      assert.equal(store.listReplies(other).length, 0);
      await tick('dsp');
      verify(other, 'DSP', 'HAND-STEWARD');
      store.close();
      store = open(true);
      assert.equal((await tick('guardian'))?.answered, 0);
      assert.equal((await tick('dsp'))?.answered, 0);
      verify(infra, 'GUARDIAN', 'RES-INFRA');
      assert.equal(voiced.length, 4);
      ctx.recorder.event('reopened', { voiced: voiced.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'alias-reply', diff: String(error instanceof Error ? error.stack : error) };
    } finally { store.close(); }
  },
}];
