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
    const failures: string[] = [], whole: string[] = [];
    const measure = (label: string, fn: () => void) => {
      try { fn(); } catch (error) {
        if (!(error instanceof assert.AssertionError)) throw error;
        whole.push(`${label}: expected ${JSON.stringify(error.expected)}, observed ${JSON.stringify(error.actual)}.`);
      }
    };
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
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
      measure('C1 historical alias address', () => assert.equal(store.getMessage(infra)?.to, 'RES-INFRA'));
      store.close();
      store = open(true);
      const routed = ask('RES');
      measure('C1 forwarded alias address', () => assert.equal(store.getMessage(routed)?.to, 'GUARDIAN'));
      const verify = (id: number, from: string, alias?: string) => {
        measure(`C1 request ${id} reaches the reply step`, () => assert.ok(voiced.includes(id)));
        const rows = store.listReplies(id);
        measure(`C1 request ${id} reply count`, () => assert.equal(rows.length, 1));
        const [reply] = rows;
        measure(`C1 request ${id} reply sender`, () => assert.equal(reply?.from, from));
        measure(`C1 request ${id} reply recipient`, () => assert.equal(reply?.to, 'OP'));
        measure(`C1 request ${id} reply body`, () => assert.match(reply?.body ?? '', /Two slots are free/));
        if (alias) measure(`C1 request ${id} alias marker`, () => assert.ok(reply?.body.includes(`via alias ${alias} ·`)));
        else measure(`C1 request ${id} direct marker`, () => assert.doesNotMatch(reply?.body ?? '', /via alias/));
        measure(`C1 request ${id} acknowledgement`, () => assert.equal(store.explicitAck(store.getMessage(id)!.to, id), 'acked'));
      };
      await tick('guardian');
      verify(infra, 'GUARDIAN', 'RES-INFRA');
      verify(direct, 'GUARDIAN');
      verify(routed, 'GUARDIAN', 'RES');
      measure('C1 other agent before its tick', () => assert.equal(store.listReplies(other).length, 0));
      await tick('dsp');
      verify(other, 'DSP', 'HAND-STEWARD');
      store.close();
      store = open(true);
      const guardianAgain = (await tick('guardian'))?.answered;
      const dspAgain = (await tick('dsp'))?.answered;
      measure('C1 guardian repeat tick', () => assert.equal(guardianAgain, 0));
      measure('C1 steward repeat tick', () => assert.equal(dspAgain, 0));
      verify(infra, 'GUARDIAN', 'RES-INFRA');
      measure('C1 voice count', () => assert.equal(voiced.length, 4));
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
        const answered = replies.some(x => x.from === r.owner && x.to === 'OP');
        check(`C1 voice input id and matching reply sender for ${r.agent}/${r.alias}`, { read: r.id, sender: r.owner }, { read: heard.has(r.id) ? r.id : null, sender: replies.find(x => x.from === r.owner && x.to === 'OP')?.from ?? null });
        check(`U1 matching reply target, sender and recipient for ${r.agent}/${r.alias}`, r.id, replies.find(x => x.replyTo === r.id && x.from === r.owner && x.to === 'OP')?.replyTo ?? null);
        measure('whole result', () => assert.ok(heard.has(r.id) && answered));
        measure(`E1 ${r.agent}/${r.alias} reply count`, () => assert.equal(replies.filter(x => x.from === r.owner && x.to === 'OP').length, 1));
        measure('whole result', () => assert.ok(replies.some(x => x.replyTo === r.id && x.from === r.owner && x.to === 'OP')));
      }
      for (const agent of new Set(requests.map(r => r.agent))) {
        const answered = requests.filter(r => r.agent === agent).filter(r => heard.has(r.id) && store.listReplies(r.id).some(x => x.from === r.owner && x.to === 'OP')).length;
        check(`C1 presence of a voiced request with a matching sender and recipient for ${agent}`, 1, Math.min(answered, 1));
      }
      for (const alias of ['RES', 'RES-INFRA']) assert.ok(requests.some(r => r.owner === 'GUARDIAN' && r.alias === alias), `E1/U1 missing GUARDIAN alias ${alias}`);
      ctx.recorder.event('all-aliases', { requests: requests.length, agents: new Set(requests.map(r => r.agent)).size });
      ctx.recorder.event('reopened', { voiced: voiced.length });
      if (failures.length || whole.length) return { ok: false, reason: 'alias-reply', diff: [...failures, ...whole].join('\u2028') };
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'alias-reply', diff: `whole result: expected "scenario completed", observed ${JSON.stringify(String(error))}.` };
    } finally { store.close(); }
  },
}];
