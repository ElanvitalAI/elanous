// SIM-WORLD supervisors · ELAN-CONTEXT-RECEPTOR (대표 12-19 07:0x «엘란으로 바뀐 뒤 맥락 전파 · 엘란들이 수신 가능한 구조인가»).
// Drives the REAL shared pass (src/loop-agent/own-inbox-pass.ts) for loop agents as their REAL agent.yaml declares them
// (ownInboxAgent), on a universe MsgStore ⊕ bus. Only the voice's LLM line is a port (a spy). Expectations are literals.
//   ① OP addresses a handoff to an agent on the HQ bus · the agent has NO mail → its next tick's voice reads the item (channel bus ·
//      the item id ⊕ body in the turn) · one bus status «맥락 수용» in its L0 space (ref bus:<id>) · its HQ cursor acked · the next
//      tick is quiet (no second turn) · its own commitment echoed back never triggers a turn.
//   ② with mail pending the digest rides the mail turn → no extra receptor turn (one voice call).
//   ③ control: the receptor switched off → the voice never sees the item although the cursor is acked (the pre-receptor RED).
//   ④ 7 addressed items (past the digest's 5 lines) → one turn sees all 7 · the status refs name all 7.
//   ⑤ the L0 status write fails → no ack (the cursor holds · the next tick retries) · report held/status-unwritten.
//   ⑥ a voice that names no model → no «맥락 수용» status claimed · report unconfirmed.
//   ⑦ 13 items (past the 12-line turn bound) → tick 1 receives 12 · status refs = those 12 · the cursor stops before the 13th ·
//      tick 2 receives the 13th · INVARIANT status refs = what the voice got = what the cursor passed.
//   ⑧ 7 items · a mail turn saw 5 (digest text) → the receptor turn gets the other 2 · the status names all 7.
//   ⑨ the receptor's bus re-read fails → that space's cursor holds · the next tick reads it and receives the item.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { addressedUnseen, ownInboxAgent, runOwnInboxPass, type OwnInboxPassReport } from '../../../loop-agent/own-inbox-pass.js';
import type { VoiceMessage } from '../../../loop-agent/runtime.js';
import { ackCursor, busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const AGENTS = ['dsp', 'steward-mail', 'train-manager'] as const;

interface World { store: MsgStore; stateRoot: string; close: () => void }
function world(ctx: SimWorldScenarioContext, tag: string): World {
  const root = join(ctx.universeRoot, tag); mkdirSync(join(root, 'msg'), { recursive: true });
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true });
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  return { store, stateRoot, close: () => store.close() };
}

interface PassOpts { receptor?: boolean; model?: string | undefined; failStatus?: boolean; readFails?: boolean }
async function pass(w: World, id: string, now: Date, calls: VoiceMessage[], o: PassOpts = {}): Promise<OwnInboxPassReport> {
  const a = ownInboxAgent(id, { address: id.toUpperCase(), l0: 'OP' });
  const model = 'model' in o ? o.model : 'sim/brain-1';
  return runOwnInboxPass({ address: a.address, aliases: a.aliases, l0: a.l0, space: a.space, store: w.store, stateRoot: w.stateRoot, now, noFold: true,
    ...(o.receptor === undefined ? {} : { receptor: o.receptor }),
    ...(o.readFails ? { receptorRead: (_r: string, _a: string, bus: Parameters<typeof addressedUnseen>[2]) => ({ items: [], fresh: new Map(), failed: bus.blocks.map(b => b.space) }) } : {}),
    voice: async (m) => { calls.push(m); return { reply: `반영함 — ${String(m.id)} 다음 틱에 본다`, refs: [], folded: false, ...(model === undefined ? {} : { model }) }; },
    bus: (item, space) => {
      if (o.failStatus && item.type === 'status') throw new Error('bus write refused');
      const r = busPost(w.stateRoot, item, { space }); return r.kind === 'posted' ? r.entry.id : r.id;
    } });
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2]) {
    for (const id of AGENTS) {
      const a = ownInboxAgent(id, { address: id.toUpperCase(), l0: 'OP' });
      // ① no mail · an addressed handoff from OP on HQ ⊕ the agent's own commitment in its L0 space
      const w = world(ctx, `rx-${id}-${seed}`);
      try {
        const own = busPost(w.stateRoot, { type: 'commitment', from: a.address, owner: a.address, doneWhen: 'x', body: `s${seed} ${a.address} 자기 약속` }, { space: a.l0 });
        const t0 = new Date(Date.now());
        const calls0: VoiceMessage[] = [];
        const r0 = await pass(w, id, t0, calls0);
        if (calls0.length !== 0) return fail('own-echo-no-turn', `${id} s${seed}: ${calls0.length} (own ${own.kind})`);
        const posted = busPost(w.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} OP 맥락: 오늘 착지 목표 50/h · ${a.address} 는 공급을 먼저` }, { space: 'HQ' });
        if (posted.kind !== 'posted') return fail('post', `${id} s${seed}`);
        const pid = posted.entry.id;
        const calls: VoiceMessage[] = [];
        const r = await pass(w, id, new Date(t0.getTime() + 60_000), calls);
        if (calls.length !== 1 || calls[0]!.channel !== 'bus' || !calls[0]!.body.includes(pid) || !calls[0]!.body.includes('공급을 먼저')) return fail('voice-reads-context', `${id} s${seed}: ${JSON.stringify(calls.map(c => [c.channel, c.body.slice(0, 120)]))} r0=${JSON.stringify(r0.receptor ?? null)}`);
        if (r.receptor?.via !== 'turn' || JSON.stringify(r.receptor.items) !== JSON.stringify([pid])) return fail('receptor-report', `${id} s${seed}: ${JSON.stringify(r.receptor)}`);
        const st = readBus(w.stateRoot, a.l0).filter(i => i.type === 'status' && i.from === a.address && i.refs.includes(`bus:${pid}`));
        if (st.length !== 1 || !st[0]!.body.includes('맥락 수용 1건(sim/brain-1)') || !st[0]!.body.includes('반영함')) return fail('status-back', `${id} s${seed}: ${JSON.stringify(readBus(w.stateRoot, a.l0).map(i => [i.type, i.from, i.body]))}`);
        if (ackCursor(readAcks(w.stateRoot, 'HQ'), a.address) !== pid) return fail('hq-acked', `${id} s${seed}: ${ackCursor(readAcks(w.stateRoot, 'HQ'), a.address)}`);
        const calls2: VoiceMessage[] = [];
        await pass(w, id, new Date(t0.getTime() + 120_000), calls2);
        if (calls2.length !== 0) return fail('next-tick-quiet', `${id} s${seed}: ${calls2.length}`);
      } finally { w.close(); }

      // ② mail pending → the digest rides the mail turn · no extra receptor turn
      const w2 = world(ctx, `rx-mail-${id}-${seed}`);
      try {
        const posted = busPost(w2.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} OP 맥락 둘` }, { space: 'HQ' });
        const pid = posted.kind === 'posted' ? posted.entry.id : '';
        w2.store.post({ from: 'TC', to: a.address, kind: 'question', body: `s${seed} ${a.address} 지금 막힌 것?` }, { dedupe: false });
        const calls: VoiceMessage[] = [];
        const r = await pass(w2, id, new Date(), calls);
        if (calls.length !== 1 || calls[0]!.channel !== 'mail' || !calls[0]!.body.includes(pid)) return fail('mail-turn-carries', `${id} s${seed}: ${JSON.stringify(calls.map(c => [c.channel, c.body.slice(0, 120)]))}`);
        if (r.receptor?.via !== 'mail') return fail('via-mail', `${id} s${seed}: ${JSON.stringify(r.receptor)}`);
      } finally { w2.close(); }

      // ③ control: receptor off → acked, never seen by a brain (the 12-19 live shape)
      const w3 = world(ctx, `rx-off-${id}-${seed}`);
      try {
        const posted = busPost(w3.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} OP 맥락 셋` }, { space: 'HQ' });
        const pid = posted.kind === 'posted' ? posted.entry.id : '';
        const calls: VoiceMessage[] = [];
        await pass(w3, id, new Date(), calls, { receptor: false });
        if (calls.length !== 0 || ackCursor(readAcks(w3.stateRoot, 'HQ'), a.address) !== pid) return fail('control-off-swallows', `${id} s${seed}: calls ${calls.length}`);
      } finally { w3.close(); }

      // ④ 7 addressed items → all 7 in one turn's refs and in the status refs
      const w4 = world(ctx, `rx-many-${id}-${seed}`);
      try {
        const ids: string[] = [];
        for (let k = 0; k < 7; k++) { const p = busPost(w4.stateRoot, { type: 'handoff', from: k % 2 ? 'OP' : 'TC', refs: [`seat:${a.address}`], body: `s${seed} 맥락 ${k}` }, { space: 'HQ' }); if (p.kind === 'posted') ids.push(p.entry.id); }
        const calls: VoiceMessage[] = [];
        const r = await pass(w4, id, new Date(), calls);
        const turnRefs = calls[0]?.refs ?? [];
        if (calls.length !== 1 || ids.length !== 7 || ids.some(x => !turnRefs.includes(`bus:${x}`))) return fail('seven-in-turn', `${id} s${seed}: ${JSON.stringify(turnRefs)}`);
        const st = readBus(w4.stateRoot, a.l0).filter(i => i.type === 'status' && i.from === a.address);
        if (r.receptor?.via !== 'turn' || st.length !== 1 || ids.some(x => !st[0]!.refs.includes(`bus:${x}`)) || !st[0]!.body.includes('맥락 수용 7건')) return fail('seven-in-status', `${id} s${seed}: ${JSON.stringify(st.map(i => i.refs))}`);
      } finally { w4.close(); }

      // ⑤ status write fails → held · the cursor does not move
      const w5 = world(ctx, `rx-nostatus-${id}-${seed}`);
      try {
        busPost(w5.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} 맥락 다섯` }, { space: 'HQ' });
        const r = await pass(w5, id, new Date(), [], { failStatus: true });
        if (r.receptor?.via !== 'held' || r.receptor.why !== 'status-unwritten' || ackCursor(readAcks(w5.stateRoot, 'HQ'), a.address) !== null) return fail('status-fail-holds', `${id} s${seed}: ${JSON.stringify(r.receptor)} cursor ${ackCursor(readAcks(w5.stateRoot, 'HQ'), a.address)}`);
      } finally { w5.close(); }

      // ⑥ the voice names no model → no «맥락 수용» claim
      const w6 = world(ctx, `rx-nomodel-${id}-${seed}`);
      try {
        busPost(w6.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} 맥락 여섯` }, { space: 'HQ' });
        const r = await pass(w6, id, new Date(), [], { model: undefined });
        const st = readBus(w6.stateRoot, a.l0).filter(i => i.type === 'status' && i.from === a.address && i.body.includes('맥락 수용'));
        if (r.receptor?.via !== 'unconfirmed' || st.length !== 0) return fail('no-model-no-claim', `${id} s${seed}: ${JSON.stringify(r.receptor)} ${st.length}`);
      } finally { w6.close(); }

      // ⑦ 13 items → 12 then 1 · status refs = received = cursor
      const w7 = world(ctx, `rx-13-${id}-${seed}`);
      try {
        const ids: string[] = [];
        for (let k = 0; k < 13; k++) { const p = busPost(w7.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} 열셋 ${k}` }, { space: 'HQ' }); if (p.kind === 'posted') ids.push(p.entry.id); }
        const c1: VoiceMessage[] = [];
        const r1 = await pass(w7, id, new Date(), c1);
        const st1 = readBus(w7.stateRoot, a.l0).filter(i => i.type === 'status' && i.from === a.address);
        if (c1.length !== 1 || JSON.stringify(c1[0]!.refs) !== JSON.stringify(ids.slice(0, 12).map(x => `bus:${x}`)) || JSON.stringify(r1.receptor?.delivered) !== JSON.stringify(ids.slice(0, 12))
          || st1.length !== 1 || JSON.stringify(st1[0]!.refs) !== JSON.stringify(ids.slice(0, 12).map(x => `bus:${x}`)) || ackCursor(readAcks(w7.stateRoot, 'HQ'), a.address) !== ids[11]) return fail('thirteen-tick1', `${id} s${seed}: ${JSON.stringify({ refs: c1[0]?.refs?.length, st: st1.map(i => i.refs.length), cur: ackCursor(readAcks(w7.stateRoot, 'HQ'), a.address) === ids[11] })}`);
        const c2: VoiceMessage[] = [];
        const r2 = await pass(w7, id, new Date(), c2);
        if (c2.length !== 1 || JSON.stringify(c2[0]!.refs) !== JSON.stringify([`bus:${ids[12]}`]) || JSON.stringify(r2.receptor?.delivered) !== JSON.stringify([ids[12]]) || ackCursor(readAcks(w7.stateRoot, 'HQ'), a.address) !== ids[12]) return fail('thirteen-tick2', `${id} s${seed}: ${JSON.stringify(c2.map(c => c.refs))}`);
      } finally { w7.close(); }

      // ⑧ mail turn saw 5 of 7 → the turn gets 2 · status names all 7
      const w8 = world(ctx, `rx-mail7-${id}-${seed}`);
      try {
        const ids: string[] = [];
        for (let k = 0; k < 7; k++) { const p = busPost(w8.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} 일곱 ${k}` }, { space: 'HQ' }); if (p.kind === 'posted') ids.push(p.entry.id); }
        w8.store.post({ from: 'TC', to: a.address, kind: 'question', body: `s${seed} 막힌 것?` }, { dedupe: false });
        const calls: VoiceMessage[] = [];
        const r = await pass(w8, id, new Date(), calls);
        const mailSaw = ids.filter(x => calls[0]?.body.includes(x));
        const turnGot = (calls[1]?.refs ?? []).map(x => x.slice(4));
        const st = readBus(w8.stateRoot, a.l0).filter(i => i.type === 'status' && i.from === a.address && i.body.includes('맥락 수용'));
        if (calls.length !== 2 || calls[0]!.channel !== 'mail' || mailSaw.length !== 5 || JSON.stringify([...mailSaw, ...turnGot].sort()) !== JSON.stringify([...ids].sort())
          || st.length !== 1 || ids.some(x => !st[0]!.refs.includes(`bus:${x}`)) || r.receptor?.delivered.length !== 7 || ackCursor(readAcks(w8.stateRoot, 'HQ'), a.address) !== ids[6]) return fail('mail-five-turn-two', `${id} s${seed}: mail ${mailSaw.length} turn ${turnGot.length} st ${st.map(i => i.refs.length)}`);
      } finally { w8.close(); }

      // ⑨ re-read fails → cursor holds · next tick recovers
      const w9 = world(ctx, `rx-readfail-${id}-${seed}`);
      try {
        const p = busPost(w9.stateRoot, { type: 'handoff', from: 'OP', refs: [`seat:${a.address}`], body: `s${seed} 아홉` }, { space: 'HQ' });
        const pid = p.kind === 'posted' ? p.entry.id : '';
        const c1: VoiceMessage[] = [];
        await pass(w9, id, new Date(), c1, { readFails: true });
        if (c1.length !== 0 || ackCursor(readAcks(w9.stateRoot, 'HQ'), a.address) !== null) return fail('readfail-holds', `${id} s${seed}: calls ${c1.length} cur ${ackCursor(readAcks(w9.stateRoot, 'HQ'), a.address)}`);
        const c2: VoiceMessage[] = [];
        const r2 = await pass(w9, id, new Date(), c2);
        if (c2.length !== 1 || r2.receptor?.via !== 'turn' || ackCursor(readAcks(w9.stateRoot, 'HQ'), a.address) !== pid) return fail('readfail-recovers', `${id} s${seed}: ${JSON.stringify(r2.receptor)}`);
      } finally { w9.close(); }
      ctx.recorder.event('sup:elan-context-receptor', { seed, agent: id });
    }
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ELAN-CONTEXT-RECEPTOR', title: 'OP → loop agent context on the bus (no mail): next tick voice reads it · status «맥락 수용» back on the L0 bus · cursor acked · quiet next tick · own echo no turn · mail turn carries it once · receptor off = swallowed · 7 items all in refs · status unwritten = held · no model = no claim', run: scene },
];
