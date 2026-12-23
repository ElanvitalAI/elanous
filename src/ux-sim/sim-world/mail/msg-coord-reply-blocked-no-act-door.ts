import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MSG-COORD-REPLY-BLOCKED-NO-ACT-DOOR',
  title: 'OP can reply to coordination mail without issuing an order',
  async run(ctx) {
    const store = new MsgStore(join(ctx.universeRoot, 'msg', 'messages.db'));
    try {
      const deps = storeGateDeps(store, join(ctx.universeRoot, 'diverted'));
      const ask = store.post({ from: 'RUN-DOCTOR', to: 'OP', kind: 'question', needsAck: true, body: 'Is the incident resolved?' });
      if (ask.id <= 0) return simWorldFailure('Missing question', 'Expected a persisted thread root');
      const coord = { from: 'OP', to: 'RUN-DOCTOR', kind: 'coord', body: 'Incident resolved.' };
      const reply = { ...coord, replyTo: ask.id };
      for (const envelope of [coord, { ...coord, replyTo: ask.id + 1 }, { ...reply, intent: 'request' as const },
        { ...reply, refs: ['act:unknown'] }, { ...reply, needsAck: true }]) {
        const result = gatePost({ entrance: 'tool', envelope }, deps);
        if (result.action !== 'refuse' || !result.error.startsWith('no-act-door: RUN-DOCTOR'))
          return simWorldFailure(JSON.stringify({ envelope, result }), 'Unverified replies and orders must still require a valid door');
      }
      const result = gatePost({ entrance: 'cli', envelope: reply }, deps);
      if (result.action !== 'post') return simWorldFailure(JSON.stringify(result), 'Verified coord reply was blocked');
      store.post(result.envelope);
      const thread = store.listThread(ask.id);
      const answer = thread[1];
      ctx.recorder.event('coord.reply', { rows: thread.length, intent: answer?.intent, needsAck: answer?.needsAck });
      if (thread.length !== 2 || answer?.replyTo !== ask.id || answer.kind !== 'coord' || answer.intent !== 'info'
        || answer.needsAck !== false || answer.deadlineAt != null || answer.body !== 'Incident resolved.')
        return simWorldFailure(JSON.stringify(thread), 'Expected one informational answer without a new obligation');
      return { ok: true };
    } finally { store.close(); }
  },
}];
