import { Command } from 'commander';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { ownInboxAgent, runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { busPost, readBus } from '../../../op-context-bus/bus.js';
import type { VoiceMessage } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Real CLI → post gate → durable bus → real next-tick pass. Only the LLM and wake transport are synthetic.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, windows, inherited-fd): n/a; no child is launched.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-INFO-MAIL-REFUSED-PROOF', title: 'Organ mail reaches next tick context even without an act door',
  async run({ universeRoot }) {
    const root = join(universeRoot, 'mail-context');
    mkdirSync(join(root, 'msg'), { recursive: true });
    const db = join(root, 'msg', 'messages.db');
    async function post(to: string, options: string[], body: string) {
      const cli = new Command();
      const output: string[] = [];
      const errors: string[] = [];
      let rc = 0;
      registerMsgCommands(cli, {
        openStore: () => new MsgStore(db), callerSeat: () => 'OP',
        registerLogSink: async () => {}, readStdin: async () => '', saveAckDigest: async () => {},
        wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
        out: { log: line => output.push(line), error: line => errors.push(line) }, setExitCode: code => { rc = code; },
      });
      await cli.parseAsync(['msg', 'post', '--from', 'OP', '--to', to, ...options, '--body', body], { from: 'user' });
      return { rc, out: output.join('\n'), error: errors.join('\n') };
    }
    for (const [id, address, space] of [['guardian', 'GUARDIAN', 'GRD'], ['train-manager', 'TRAIN-MANAGER', 'TC']]) {
      const member = ownInboxAgent(id!, { address: address!, l0: 'OP' });
      if (member.space !== space) return simWorldFailure('Fixture no longer matches declared organ space');
      const bodies = ['Increase spot capacity and reduce fixed VMs.', 'Coordinate capacity with the owner.'];
      for (const [i, kind] of ['info', 'coord'].entries()) {
        const result = await post(address!, ['--kind', kind, '--ref', 'act:synthetic-missing-door'], bodies[i]!);
        if (result.rc || !result.out.includes(`in ${space}`)) return simWorldFailure(JSON.stringify(result));
      }
      const request = 'Apply capacity direction through an owner-approved act door.';
      const refused = await post(address!, ['--intent', 'request'], request);
      const rows = readBus(root, space!);
      const obligation = rows.find(r => r.type === 'commitment' && r.body === request);
      if (refused.rc !== 2 || !refused.error.includes('no-act-door:') || !obligation
          || !refused.error.includes(obligation.id) || obligation.owner !== address || !obligation.doneWhen
          || !obligation.refs.includes('mail:no-act-door')
          || bodies.some(body => !rows.some(r => r.type === 'handoff' && r.body === body && r.owner === address)))
        return simWorldFailure(JSON.stringify({ refused, rows }));
      const retry = await post(address!, ['--intent', 'request'], request);
      if (!retry.error.includes(obligation.id) || readBus(root, space!).filter(r => r.type === 'commitment').length !== 1)
        return simWorldFailure('A refused order retry duplicated or lost its commitment');
      const store = new MsgStore(db);
      try {
        if (store.unreadCount(address!) !== 0) return simWorldFailure('Context mail also became an actionable inbox order');
        const calls: VoiceMessage[] = [];
        const report = await runOwnInboxPass({ address: address!, aliases: member.aliases, l0: member.l0, space: member.space,
          stateRoot: root, store, now: new Date(), noFold: true,
          voice: async message => { calls.push(message); return { reply: 'Context received.', refs: [], folded: false, model: 'synthetic' }; },
          bus: (item, target) => { const r = busPost(root, item, { space: target }); return r.kind === 'posted' ? r.entry.id : r.id; },
        });
        if (calls.length !== 1 || calls[0]!.channel !== 'bus'
            || [...bodies, request, obligation.id].some(text => !calls[0]!.body.includes(text))
            || report.receptor?.via !== 'turn') return simWorldFailure(JSON.stringify({ calls, report }));
      } finally { store.close(); }
    }
    // The tool entrance shares the same gate and reports a bus receipt, without writing mail.
    const tool = await dispatchMsgPost({ from: 'OP', to: 'GUARDIAN', kind: 'coord', body: 'Tool coordination context.', noReplyTo: true },
      { openStore: () => new MsgStore(db), divertedRoot: join(root, 'custom-diverted') });
    if (!tool.ok || !tool.output.includes('in GRD') || !readBus(root, 'GRD').some(r => r.body === 'Tool coordination context.'))
      return simWorldFailure(JSON.stringify(tool));
    let error = '';
    try { await dispatchMsgPost({ from: 'TC', to: 'GUARDIAN', kind: 'coord', intent: 'request',
      body: 'Tool request without a matching door.', noReplyTo: true }, { openStore: () => new MsgStore(db) }); }
    catch (e) { error = String(e); }
    const toolCommitment = readBus(root, 'GRD').find(r => r.type === 'commitment' && r.body === 'Tool request without a matching door.');
    if (!toolCommitment || !error.includes(toolCommitment.id)) return simWorldFailure(error || 'Tool lost refused request');
    return { ok: true };
  },
}];
