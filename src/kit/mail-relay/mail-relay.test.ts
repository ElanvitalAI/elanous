import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMsgListCommand } from '../../cli/msg-list-cli.js';
import { MsgStore, type Message } from '../../msg/msg-store.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import {
  buildRelayedEnvelope,
  findRelayedMessageByOrigin,
  isRelayLoopMessage,
  msgStoreAsRemotePort,
  relayMessagesBetweenStores,
  relayRemoteStoreToHq,
} from './index.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

describe('RELAY-ORIGIN-ID-TAG mail-relay kit', () => {
  test('relays remote ledger mail with origin:<host>:<id> so HQ msg list --thread <host>:<id> runs with 0 SSH calls', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-relay-origin-'));
    const remoteStore = new MsgStore(join(dir, 'remote.db'));
    const hqStore = new MsgStore(join(dir, 'hq.db'));
    try {
      const m1 = remoteStore.post({ from: 'HAND-01', to: 'OP', kind: 'request', body: 'remote finding #1' });
      const m2 = remoteStore.post({ from: 'HAND-02', to: 'OP', kind: 'status', replyTo: m1.id, body: 'remote reply #2' });

      const receipt = relayRemoteStoreToHq({
        remoteHost: 'remote-box',
        hqHost: 'hq',
        seats: ['OP'],
        remoteStore,
        hqStore,
      });
      expect(receipt.relayed).toBe(2);
      expect(receipt.failed).toBe(0);
      expect(receipt.records[0]?.originRef).toBe(`origin:remote-box:${m1.id}`);
      expect(receipt.records[1]?.originRef).toBe(`origin:remote-box:${m2.id}`);
      expect(receipt.records[1]?.replyToTargetId).toBe(receipt.records[0]?.targetId);
      expect(findRelayedMessageByOrigin(hqStore, 'remote-box', m1.id)?.id).toBe(receipt.records[0]?.targetId);

      // HQ `eln msg list --thread remote-box:<id>` must open local relayed copy with 0 SSH calls.
      let sshCalls = 0;
      const out: string[] = [];
      const program = new Command();
      program.exitOverride();
      registerMsgListCommand(program, {
        openStore: () => new MsgStore(join(dir, 'hq.db')),
        hosts: () => ['remote-box'],
        remote: () => { sshCalls += 1; return []; },
        cacheReads: false,
        out: { log: line => { out.push(String(line)); }, error: () => {} },
      });
      program.parse(['list', '--thread', `remote-box:${m1.id}`, '--json'], { from: 'user' });
      expect(sshCalls).toBe(0);
      const rows = JSON.parse(out.join('\n')) as Message[];
      expect(rows).toHaveLength(2);
      expect(rows[0]?.refs).toContain(`origin:remote-box:${m1.id}`);
      expect(rows[1]?.refs).toContain(`origin:remote-box:${m2.id}`);

      // Unrelayed ID falls back to remote reader seam.
      out.length = 0;
      program.parse(['list', '--thread', 'remote-box:999', '--json'], { from: 'user' });
      expect(sshCalls).toBe(1);
    } finally {
      remoteStore.close();
      hqStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('prevents ping-pong loops, skips pre-cutoff backlog, stays idempotent, and does not ack on target post failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-relay-guards-'));
    const remoteStore = new MsgStore(join(dir, 'remote.db'));
    const hqStore = new MsgStore(join(dir, 'hq.db'));
    try {
      const looped = remoteStore.post({
        from: 'OP',
        to: 'OP',
        kind: 'coord',
        body: 'already from hq',
        refs: ['origin:hq:77'],
      });
      expect(isRelayLoopMessage(remoteStore.getMessage(looped.id)!, 'hq')).toBe(true);

      const fresh = remoteStore.post({ from: 'HAND-05', to: 'OP', kind: 'report', body: 'fresh remote report' });
      const env = buildRelayedEnvelope('remote-box', remoteStore.getMessage(fresh.id)!);
      expect(env.refs).toContain(`origin:remote-box:${fresh.id}`);
      expect(env.body).toBe(`[@remote-box #${fresh.id}] fresh remote report`);

      // Failure injection: target post throws -> source message is NOT acked and cursor does not skip it.
      const failedReceipt = relayMessagesBetweenStores({
        sourceHost: 'remote-box',
        targetHost: 'hq',
        seats: ['OP'],
        source: msgStoreAsRemotePort(remoteStore),
        target: {
          post: () => { throw new Error('hq db busy'); },
          findByOrigin: () => null,
        },
      });
      expect(failedReceipt.skippedLoop).toBe(1);
      expect(failedReceipt.failed).toBe(1);
      expect(failedReceipt.relayed).toBe(0);
      expect(remoteStore.getCursor('OP')).toBe(looped.id);
      expect(remoteStore.list('OP', remoteStore.getCursor('OP'), 10, { includeAcked: false }).map(m => m.id)).toEqual([fresh.id]);

      // Recovery tick relays cleanly and subsequent tick skips as duplicate.
      const recovered = relayRemoteStoreToHq({
        remoteHost: 'remote-box',
        hqHost: 'hq',
        seats: ['OP'],
        remoteStore,
        hqStore,
        ackOnSuccess: false,
      });
      expect(recovered.relayed).toBe(1);
      const duplicate = relayRemoteStoreToHq({
        remoteHost: 'remote-box',
        hqHost: 'hq',
        seats: ['OP'],
        remoteStore,
        hqStore,
        ackOnSuccess: false,
      });
      expect(duplicate.relayed).toBe(0);
      expect(duplicate.skippedDuplicate).toBe(1);
    } finally {
      remoteStore.close();
      hqStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('sim-world fed-org/RELAY-ORIGIN-ID-TAG passes across seeds 1..5 and both engines (legacy + graph)', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'relay-origin-sim-5x2-'));
    const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
    const expectFile = join(packRoot, 'expect', 'fed-org.json');
    try {
      for (const seed of SEEDS) {
        const out = await runSimWorldPackInProcess({
          world: 'fed-org',
          only: 'RELAY-ORIGIN-ID-TAG',
          seed,
          engine: 'both',
          packRoot,
          expectFile,
          expectBaseFile: null,
          runDir: join(runRoot, `s${seed}`),
        });
        expect(out.rows).toHaveLength(2);
        for (const row of out.rows) {
          expect({
            scene: row.scenario,
            seed: row.seed,
            engine: row.engine,
            actual: row.actual,
            verdict: row.verdict,
          }).toEqual({
            scene: 'RELAY-ORIGIN-ID-TAG',
            seed,
            engine: row.engine,
            actual: 'pass',
            verdict: 'pass',
          });
        }
      }
    } finally {
      rmSync(runRoot, { recursive: true, force: true });
    }
  });
});
