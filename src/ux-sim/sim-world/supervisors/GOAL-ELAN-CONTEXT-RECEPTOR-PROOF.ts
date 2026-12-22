import { MsgStore } from '../../../msg/msg-store.js';
import { ownInboxAgent, runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import type { VoiceMessage } from '../../../loop-agent/runtime.js';
import { ackCursor, busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-CONTEXT-RECEPTOR-PROOF',
  title: 'DSP receives a handoff even when the mail digest only cites its id',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const agent = ownInboxAgent('dsp', { address: 'DSP', l0: 'OP' });
    const store = new MsgStore(':memory:');
    try {
      const seat = `seat:${agent.address}`;
      const body = `공급 대기열을 다시 확인 · ${ctx.seed}`;
      const handoff = busPost(stateRoot, { type: 'handoff', from: 'OP', refs: [seat], body }, { space: 'HQ' });
      if (handoff.kind !== 'posted') return simWorldFailure('missing HQ handoff');
      const id = handoff.entry.id;
      const ids = [id];
      // Fill the visible rows with higher-priority decisions. Their refs cite the omitted handoff.
      const topics = ['공급', '검토', '착지', '예산', '인계'];
      for (const topic of topics) {
        const p = busPost(stateRoot, { type: 'decision', from: 'OP', refs: [seat, `bus:${id}`], body: `${topic} 승인` }, { space: 'HQ' });
        if (p.kind !== 'posted') return simWorldFailure(`missing decision: ${topic}`);
        ids.push(p.entry.id);
      }
      store.post({ from: 'TC', to: agent.address, kind: 'question', body: '진행 상황은?' });
      const calls: VoiceMessage[] = [];
      const cursor = () => ackCursor(readAcks(stateRoot, 'HQ'), agent.address);
      let earlyAck = false;
      const tick = () => runOwnInboxPass({
        ...agent, stateRoot, store, now: new Date(), noFold: true,
        voice: async m => {
          calls.push(m);
          const ack = cursor();
          earlyAck ||= ack !== null;
          ctx.recorder.event('receptor.voice', { channel: m.channel, cursor: ack, refs: m.refs });
          return { reply: '확인함', refs: [], folded: false, model: ctx.engine };
        },
        bus: (item, space) => {
          const p = busPost(stateRoot, item, { space });
          return p.kind === 'posted' ? p.entry.id : p.id;
        },
      });
      const report = await tick();
      const [mail, turn, extra] = calls;
      if (mail?.channel !== 'mail' || !mail.body.includes(`bus:${id}`) || mail.body.includes(body)
        || !topics.every(topic => mail.body.includes(`${topic} 승인`))) return simWorldFailure('expected only decisions and handoff ref in mail');
      if (extra || turn?.channel !== 'bus' || !turn.body.includes(body)
        || turn.refs?.join() !== `bus:${id}`) return simWorldFailure(JSON.stringify({ channels: calls.map(m => m.channel), cursor: cursor(), id }), 'handoff-unseen');
      if (earlyAck) return simWorldFailure('HQ acknowledged before delivery');
      const receipts = () => readBus(stateRoot, agent.l0).filter(i => i.type === 'status' && i.from === agent.address && i.refs.includes(`bus:${id}`));
      const [receipt, duplicate] = receipts();
      if (report.receptor?.via !== 'turn' || duplicate || !receipt || receipt.refs.length !== ids.length
        || !ids.every(x => receipt.refs.includes(`bus:${x}`)) || cursor() !== ids.at(-1)) return simWorldFailure('expected one receipt covering both turns and HQ ack');
      calls.length = 0;
      await tick();
      if (calls.length || receipts().map(r => r.id).join() !== receipt.id) return simWorldFailure('duplicate delivery or receipt');
      return { ok: true };
    } finally { store.close(); }
  },
}];
