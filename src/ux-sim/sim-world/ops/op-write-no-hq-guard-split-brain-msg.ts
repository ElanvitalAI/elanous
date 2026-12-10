// OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-4 — Msg post rejects non-HQ ledger writes
// Drives the real `msg post` CLI command (`registerMsgCommands`) inside `ctx.universeRoot`
// against lease fixtures to prove non-HQ writes are rejected without local store mutation while HQ writes succeed.
import { Command } from 'commander';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerMsgCommands } from '../../../cli/msg-cli.js';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore, serializeLease } from '../../../hq/lease.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

function hqFixture(dir: string, hostName: string, holder: string): HqDeps {
  mkdirSync(dir, { recursive: true });
  const store = fileLeaseStore(join(dir, 'lease.json'), () => 100);
  if (!store.cas(null, serializeLease({ holder, generation: 3, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))) {
    throw new Error('failed to seed lease fixture');
  }
  return {
    store,
    config: { hostName, standby: 'hq-standby' },
    hostPath: join(dir, 'absent-host'),
    localPath: join(dir, 'local.json'),
    seenPath: join(dir, 'seen-generation'),
    now: () => 100,
    log: (() => {}) as unknown as NonNullable<HqDeps['log']>,
  };
}

async function runPost(root: string, hostName: string, holder: string, body: string) {
  const dbPath = join(root, 'msg', 'messages.db');
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exits: number[] = [];
  let opens = 0;
  const program = new Command();
  registerMsgCommands(program, {
    openStore: () => {
      opens += 1;
      return new MsgStore(dbPath);
    },
    out: { log: (line) => stdout.push(line), error: (line) => stderr.push(line) },
    readStdin: async () => '',
    setExitCode: (code) => exits.push(code),
    registerLogSink: async () => undefined,
    callerSeat: () => null,
    saveAckDigest: async () => {},
    wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
    hq: hqFixture(root, hostName, holder),
  });
  await program.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'info', body, '--json'], { from: 'user' });
  return { dbPath, stdout, stderr, exits, opens, dbExists: existsSync(dbPath) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-MSG',
    title: 'Msg post rejects non-HQ ledger writes',
    async run(ctx) {
      ctx.recorder.step('non-hq-rejected');
      const nonHqRoot = join(ctx.universeRoot, `non-hq-s${ctx.seed}`);
      const nonHq = await runPost(nonHqRoot, 'worker-1', 'hq-1', `blocked split-brain seed=${ctx.seed}`);
      ctx.recorder.event('msg-hq-guard.non-hq', { exits: nonHq.exits, opens: nonHq.opens, dbExists: nonHq.dbExists, stderr: nonHq.stderr });
      if (nonHq.exits[0] !== 4 || nonHq.opens !== 0 || nonHq.dbExists
        || !nonHq.stderr.some((line) => line.includes('Ledger writes require headquarters; send the request to headquarters.'))) {
        return {
          ok: false,
          diff: `non-HQ msg post was not rejected cleanly: ${JSON.stringify(nonHq)}`,
          reason: 'non-HQ msg post wrote locally or exited without HQ refusal',
        };
      }

      ctx.recorder.step('hq-accepted');
      const hqRoot = join(ctx.universeRoot, `hq-s${ctx.seed}`);
      const hq = await runPost(hqRoot, 'hq-1', 'hq-1', `authoritative hq seed=${ctx.seed}`);
      const store = new MsgStore(hq.dbPath, { readOnly: true });
      let storedBodies: string[] = [];
      try {
        storedBodies = store.list('TC').map((m) => m.body);
      } finally {
        store.close();
      }
      ctx.recorder.event('msg-hq-guard.hq', { exits: hq.exits, opens: hq.opens, dbExists: hq.dbExists, storedBodies });
      if (hq.exits.length !== 0 || hq.stderr.length !== 0 || hq.opens < 1 || !hq.dbExists || storedBodies[0] !== `authoritative hq seed=${ctx.seed}`) {
        return {
          ok: false,
          diff: `HQ msg post failed: ${JSON.stringify({ ...hq, storedBodies })}`,
          reason: 'HQ msg post did not persist message',
        };
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
      return { ok: true };
    },
  },
];
