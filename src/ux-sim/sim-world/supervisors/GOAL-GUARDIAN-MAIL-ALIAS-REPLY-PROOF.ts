import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { readLoopAgentFacts } from '../../../kit/liaison/index.js';
import { readMailAddressBook } from '../../../kit/mail-door/addresses.js';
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
      // Enumerate from the shipped roster and book, not the reply step's alias resolver.
      const book = readMailAddressBook();
      assert.deepEqual(book.problems, []);
      const owners = readLoopAgentFacts();
      assert.ok(owners.length > 0, 'loop roster is empty');
      const resolveOwner = (start: string) => {
        let address = start;
        const visited = new Set<string>();
        while (!visited.has(address)) {
          visited.add(address);
          const row = book.rows.get(address);
          const next = row?.forward ?? row?.automation;
          if (!next) break;
          address = next;
        }
        return address;
      };
      const requests: { id: number; owner: string; alias: string; agent: string }[] = [];
      for (const owner of owners) {
        const aliases = new Set(owner.voices.map(a => a.toUpperCase()));
        for (const row of book.rows.values()) {
          if (row.address !== owner.address && resolveOwner(row.address) === owner.address) aliases.add(row.address);
        }
        aliases.delete(owner.address);
        for (const alias of aliases) requests.push({ id: 0, owner: owner.address, alias, agent: owner.id });
      }
      assert.ok(requests.length > 0, 'no registered aliases measured');
      // Historical envelopes are necessary: write-time forwarding otherwise conceals an unread old inbox.
      // The existing store is live, so use a separate unforwarded ledger for this exhaustive walk.
      store.close();
      const exhaustiveRoot = join(stateRoot, 'all-aliases');
      mkdirSync(exhaustiveRoot, { recursive: true });
      const allOpen = () => new MsgStore(join(exhaustiveRoot, 'mail.db'), {
        now: () => now, addressBook: null, readers: null, cosDoor: null, batonDir: null, incidentStateRoot: null,
      });
      store = allOpen();
      for (const request of requests) request.id = store.post({ from: 'OP', to: request.alias, kind: 'request', intent: 'request',
        needsAck: true, body: 'How much capacity is available?' }, { dedupe: false }).id;
      const heard = new Set<number>();
      for (const agent of new Set(requests.map(r => r.agent))) {
        await withTickBudget(budget('mail', { mail: 10 }, { clock: () => 0 }), () => liveOwnInboxPass(agent, {
          stateRoot: exhaustiveRoot, now, fallback: { address: agent.toUpperCase(), l0: 'OP' },
          openStore() { const s = allOpen(); return { store: s, close: () => s.close() }; },
          voice: async m => { heard.add(Number(m.id)); return { reply: 'Capacity checked.', folded: false, refs: [] }; },
        }));
      }
      for (const r of requests) {
        const replies = store.listReplies(r.id);
        assert.ok(heard.has(r.id) && replies.some(x => x.from === r.owner && x.to === 'OP'), `C1 ${r.agent}/${r.alias} #${r.id}: no owner reply`);
        assert.equal(replies.filter(x => x.from === r.owner && x.to === 'OP').length, 1, `E1 ${r.agent}/${r.alias} #${r.id}: expected one reply`);
        assert.ok(replies.some(x => x.replyTo === r.id && x.from === r.owner && x.to === 'OP'), `U1 ${r.agent}/${r.alias} #${r.id}: no reply to request`);
      }
      for (const alias of ['RES', 'RES-INFRA']) assert.ok(requests.some(r => r.owner === 'GUARDIAN' && r.alias === alias), `E1/U1 missing GUARDIAN alias ${alias}`);
      ctx.recorder.event('all-aliases', { requests: requests.length, agents: new Set(requests.map(r => r.agent)).size });
      ctx.recorder.event('reopened', { voiced: voiced.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'alias-reply', diff: String(error instanceof Error ? error.stack : error) };
    } finally { store.close(); }
  },
}];
