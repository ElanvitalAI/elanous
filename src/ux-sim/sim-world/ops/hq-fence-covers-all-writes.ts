// A real lease handover and real mail CLI against two isolated SQLite ledgers.
// This is intentionally red until the other write surfaces and ten-minute receipt are exercised too.
import { join } from 'node:path';
import { Command } from 'commander';
import { hqFenceDecision, hqLease } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-FENCE-COVERS-ALL-WRITES',
  title: 'HQ lease fences every ledger write after transfer',
  async run(ctx) {
    const now = 1_000_000;
    const store = fileLeaseStore(join(ctx.universeRoot, 'lease.json'), () => now);
    const host = (name: string) => ({
      config: { hostName: name, arbiter: 'arbiter', standby: 'standby-test', ttlSeconds: 1500 },
      store, now: () => now, hostPath: join(ctx.universeRoot, `${name}.host`),
      localPath: join(ctx.universeRoot, `${name}.json`),
      log: () => {},
    });
    const old = host('former-test');
    const next = host('standby-test');
    if (!hqLease('acquire', old).ok || !hqLease('release', old).ok || !hqLease('acquire', next).ok) {
      throw new Error('fixture lease transfer failed');
    }
    const oldFence = hqFenceDecision('ledger-cli', old);
    const newFence = hqFenceDecision('ledger-cli', next);
    if (oldFence.run || !newFence.run) throw new Error('fixture did not establish the requested owner');
    ctx.recorder.event('lease-transfer', { old: oldFence.run, owner: newFence.run });

    const db = join(ctx.universeRoot, 'former-test', 'messages.db');
    const output: string[] = [];
    const errors: string[] = [];
    const exits: number[] = [];
    const cli = new Command();
    registerMsgCommands(cli, {
      openStore: () => new MsgStore(db),
      out: { log: line => output.push(line), error: line => errors.push(line) },
      setExitCode: code => exits.push(code), callerSeat: () => null,
      registerLogSink: async () => undefined,
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      saveAckDigest: async () => {},
    });
    await cli.parseAsync(['msg', 'post', '--no-coalesce', '--from', 'OP', '--to', 'MK', '--kind', 'info', '--body', 'handover probe'], { from: 'user' });
    const ledger = new MsgStore(db);
    let rows: number;
    try { rows = ledger.list('MK').length; } finally { ledger.close(); }
    ctx.recorder.event('old-hq-cli-mail', { rows, output, errors, exits });
    const reason = 'old HQ msg post writes locally after lease transfer';
    if (rows !== 0) return { ok: false, reason, diff: `old HQ CLI mail: expected 0 local rows, observed ${rows}` };
    // Never turn green merely because this one counterexample was fixed.
    return { ok: false, reason: 'remaining write surfaces and independent ten-minute receipt not exercised', diff: 'remaining write surfaces and independent ten-minute receipt not exercised' };
  },
}];
