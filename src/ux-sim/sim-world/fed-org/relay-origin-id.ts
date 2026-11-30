// SIM-WORLD fed-org · RELAY-ORIGIN-ID-TAG (LIAISON-MAP (D) follow-up):
// Remote test-universe ledger message -> relay with ref `origin:<host>:<id>` -> HQ `eln msg list --thread <host>:<id>`
// opens the relayed thread directly from the HQ ledger with zero SSH calls.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgListCommand } from '../../../cli/msg-list-cli.js';
import { originRef } from '../../../kit/liaison/index.js';
import { relayRemoteStoreToHq } from '../../../kit/mail-relay/index.js';
import { MsgStore, type Message } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const SYNTHETIC_HOSTS = ['remote-alpha', 'remote-beta', 'remote-gamma'] as const;
const RECIPIENTS = ['OP', 'TC', 'DSP'] as const;

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function runMsgListCli(
  hqStorePath: string,
  hosts: readonly string[],
  remoteReader: (host: string, id: number) => Message[],
  argv: string[],
): { readonly out: string[]; readonly err: string[]; readonly exitCode: number } {
  const out: string[] = [];
  const err: string[] = [];
  let exitCode = 0;
  const program = new Command();
  program.exitOverride();
  registerMsgListCommand(program, {
    openStore: () => new MsgStore(hqStorePath),
    hosts: () => hosts,
    remote: remoteReader,
    cacheReads: false,
    out: { log: line => { out.push(String(line)); }, error: line => { err.push(String(line)); } },
    setExitCode: code => { exitCode = code; },
  });
  program.parse(argv, { from: 'user' });
  return { out, err, exitCode };
}

const relayOriginIdTag: SimWorldScenario = {
  id: 'RELAY-ORIGIN-ID-TAG',
  title: 'remote ledger message relayed with origin:<host>:<id> opens in HQ via msg list --thread <host>:<id> with 0 SSH calls',
  async run(ctx: SimWorldScenarioContext) {
    const dir = join(ctx.universeRoot, 'relay-origin');
    mkdirSync(dir, { recursive: true });
    const remoteHost = SYNTHETIC_HOSTS[ctx.seed % SYNTHETIC_HOSTS.length]!;
    const recipient = RECIPIENTS[ctx.seed % RECIPIENTS.length]!;
    const remoteDb = join(dir, `${remoteHost}.db`);
    const hqDb = join(dir, 'hq.db');
    const remoteStore = new MsgStore(remoteDb);
    const hqStore = new MsgStore(hqDb);

    try {
      // 1. Seed remote test-universe ledger with a request + threaded reply.
      const first = remoteStore.post({
        from: 'HAND-01',
        to: recipient,
        kind: 'request',
        body: `remote work order seed=${ctx.seed} engine=${ctx.engine}`,
      });
      const reply = remoteStore.post({
        from: 'HAND-02',
        to: recipient,
        kind: 'status',
        replyTo: first.id,
        body: `remote follow-up seed=${ctx.seed}`,
      });

      // 2. Relay from remote ledger into HQ ledger (attaching origin:<host>:<id> & linking reply).
      const receipt = relayRemoteStoreToHq({
        remoteHost,
        hqHost: 'hq',
        seats: [recipient],
        remoteStore,
        hqStore,
      });
      if (receipt.relayed !== 2 || receipt.failed !== 0) {
        return fail('relay-count', JSON.stringify(receipt));
      }
      // Re-running relay must be idempotent (0 duplicates).
      const repeat = relayRemoteStoreToHq({
        remoteHost,
        hqHost: 'hq',
        seats: [recipient],
        remoteStore,
        hqStore,
      });
      if (repeat.relayed !== 0) {
        return fail('relay-not-idempotent', JSON.stringify(repeat));
      }

      // 3. Open in HQ via `eln msg list --thread <host>:<id>` with an SSH trap seam (0 SSH calls allowed!).
      let sshCalls = 0;
      const sshTrap = (_host: string, _id: number): Message[] => {
        sshCalls += 1;
        return [];
      };
      const jsonRun = runMsgListCli(hqDb, SYNTHETIC_HOSTS, sshTrap, ['list', '--thread', `${remoteHost}:${first.id}`, '--json']);
      const textRun = runMsgListCli(hqDb, SYNTHETIC_HOSTS, sshTrap, ['list', '--thread', `${remoteHost}:${first.id}`]);
      const replyRun = runMsgListCli(hqDb, SYNTHETIC_HOSTS, sshTrap, ['list', '--thread', `${remoteHost}:${reply.id}`, '--json']);

      const rows = JSON.parse(jsonRun.out.join('\n') || '[]') as Message[];
      const replyRows = JSON.parse(replyRun.out.join('\n') || '[]') as Message[];
      const expectedRef = originRef(remoteHost, first.id);
      const expectedReplyRef = originRef(remoteHost, reply.id);
      const summaryLine = textRun.out.at(-1) ?? '';

      const observed = {
        remoteHost,
        remoteFirstId: first.id,
        remoteReplyId: reply.id,
        hqFirstId: receipt.records[0]?.targetId ?? null,
        sshCalls,
        rowCount: rows.length,
        replyRowCount: replyRows.length,
        hasOriginRef: rows[0]?.refs?.includes(expectedRef) === true,
        hasReplyOriginRef: rows[1]?.refs?.includes(expectedReplyRef) === true,
        summaryLine,
        exitCode: jsonRun.exitCode + textRun.exitCode + replyRun.exitCode,
      };
      ctx.recorder.event('relay-origin-id-tag', observed);

      const ok = observed.sshCalls === 0
        && observed.exitCode === 0
        && observed.rowCount === 2
        && observed.replyRowCount === 2
        && observed.hasOriginRef
        && observed.hasReplyOriginRef
        && summaryLine.includes(`${remoteHost}:${first.id} = 본부 #${receipt.records[0]?.targetId} · 중계본`);
      return ok ? { ok: true } : fail('hq-thread-mismatch', JSON.stringify(observed));
    } finally {
      remoteStore.close();
      hqStore.close();
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [relayOriginIdTag];
