import { join } from 'node:path';
import { Command } from 'commander';
import { MsgStore } from '../../../msg/msg-store.js';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MSG-COORD-REPLY-BLOCKED-NO-ACT-DOOR',
  title: 'OP can reply to coordination mail without issuing an order',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'msg', 'messages.db');
    const store = new MsgStore(path);
    try {
      const ask = store.post({ from: 'RUN-DOCTOR', to: 'OP', kind: 'question', needsAck: true, body: 'Is the incident resolved?' });
      const other = store.post({ from: 'OTHER', to: 'OP', kind: 'question', needsAck: true, body: 'Another question?' });
      if (ask.id <= 0 || other.id <= 0) return simWorldFailure('Missing question', 'Expected persisted thread roots');
      const send = async (extra: string[]) => {
        const errors: string[] = [];
        const exits: number[] = [];
        const program = new Command();
        registerMsgCommands(program, {
          openStore: () => new MsgStore(path), divertedRoot: join(ctx.universeRoot, 'diverted'),
          out: { log: () => {}, error: (line) => errors.push(String(line)) },
          setExitCode: (code) => exits.push(code), callerSeat: () => null,
          registerLogSink: async () => undefined,
          wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
          saveAckDigest: async () => {},
        });
        await program.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'RUN-DOCTOR', '--kind', 'coord', '--body', 'Incident resolved.', '--no-coalesce', ...extra], { from: 'user' });
        return { errors, exits };
      };
      // post-gate.ts coordAnswer / no-act-door check and msg-cli.ts non-post return: refusals cannot write rows.
      for (const extra of [
        ['--no-reply-to'], ['--reply-to', String(other.id + 1000)],
        ['--reply-to', String(other.id)], // delegation-facts.ts replyToOwn rejects another sender's thread.
        ['--reply-to', String(ask.id), '--intent', 'request', '--done', 'Resolve incident'],
        ['--reply-to', String(ask.id), '--ref', 'act:unknown'],
        ['--reply-to', String(ask.id), '--needs-ack'],
      ]) {
        const result = await send(extra);
        const thread = store.listThread(ask.id);
        const otherThread = store.listThread(other.id);
        const inbox = store.list('RUN-DOCTOR', 0, 100, { includeAcked: true });
        if (!result.exits.includes(2) || !result.errors.some((line) => line.includes('no-act-door: RUN-DOCTOR')) || thread.length !== 1 || otherThread.length !== 1 || inbox.length !== 0)
          return simWorldFailure(JSON.stringify({ extra, result, thread, otherThread, inbox }), 'Each invalid post must be refused without delivery');
      }
      // post-gate.ts coordAnswer skips requestDuty for a verified informational reply; msg-cli.ts persists the gated envelope.
      const result = await send(['--reply-to', String(ask.id)]);
      const thread = store.listThread(ask.id);
      const answer = thread[1];
      ctx.recorder.event('coord.reply', { rows: thread.length, intent: answer?.intent, needsAck: answer?.needsAck });
      if (result.exits.length || thread.length !== 2 || answer?.replyTo !== ask.id || answer.kind !== 'coord' || answer.intent !== 'info'
        || answer.needsAck !== false || answer.deadlineAt != null || answer.body !== 'Incident resolved.'
        || (answer.refs ?? []).some((ref) => ref.startsWith('act:')))
        return simWorldFailure(JSON.stringify({ result, thread }), 'Expected one informational answer without an action reference or new obligation');
      return { ok: true };
    } finally { store.close(); }
  },
}];
