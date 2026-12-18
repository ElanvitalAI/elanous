import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-3',
  title: 'msg post refuses non-HQ writes and stores mail on HQ',
  async run(ctx) {
    const root = ctx.universeRoot;
    const db = join(root, 'msg', 'messages.db');
    const now = () => 100;
    const store = fileLeaseStore(join(root, 'lease.json'), now);

    // Retry the same message on the same host after a lease handoff.
    async function post(holder: string, generation: number) {
      const lease = serializeLease({ holder, generation, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 });
      if (!store.cas(store.read().raw, lease)) throw new Error('Could not seed HQ lease');
      const program = new Command();
      const errors: string[] = [];
      let exit = 0;
      registerMsgCommands(program, {
        hq: {
          store, now, config: { hostName: 'worker', standby: 'standby' },
          hostPath: join(root, 'host'), localPath: join(root, 'local.json'), seenPath: join(root, 'seen'),
        },
        openStore: () => new MsgStore(db),
        callerSeat: () => null,
        registerLogSink: async () => undefined,
        wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
        out: { log: () => {}, error: line => errors.push(line) },
        setExitCode: code => { exit = code; },
      });
      await program.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'info', 'handoff probe'], { from: 'user' });
      ctx.recorder.event('msg.post', { holder, generation, exit, errors, dbExists: existsSync(db) });
      return { exit, errors };
    }

    ctx.recorder.step('non-HQ refusal');
    const denied = await post('primary', 1);
    if (denied.exit !== 4 || existsSync(db) || !denied.errors.some(line => line.includes('send the request to headquarters.'))) {
      return simWorldFailure('Expected exit 4, HQ guidance and no local database', JSON.stringify(denied));
    }

    ctx.recorder.step('HQ retry');
    const accepted = await post('worker', 2);
    if (accepted.exit !== 0 || accepted.errors.length || !existsSync(db)) {
      return simWorldFailure('Expected a successful HQ post', JSON.stringify(accepted));
    }
    const inbox = new MsgStore(db, { readOnly: true });
    try {
      const mail = inbox.list('TC');
      if (mail.length !== 1 || mail[0]?.from !== 'OP' || mail[0].body !== 'handoff probe') {
        return simWorldFailure('Expected exactly one post from OP to TC', JSON.stringify(mail));
      }
    } finally {
      inbox.close();
    }
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
    return { ok: true };
  },
}];
