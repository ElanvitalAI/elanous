import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCeoChannel, type CeoInbound } from '../../../els/ceo-channel.js';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const EXPECT_LIVE = resolve(import.meta.dir, '../../worlds/expect/ops/ceo-tg-to-els-op-live.json');
const SHARD_YAML = join(SIM_WORLD_PACK_ROOT, 'packs/ops/ceo-tg-to-els-op-live-gate.yaml');
const SHARD_EXPECT = join(SIM_WORLD_PACK_ROOT, 'expect/ops/ceo-tg-to-els-op-live-gate.json');

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('CEO-TG-TO-ELS-OP-LIVE-3: OP-channel scene & failure verification', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`ops/CEO-TG-TO-ELS-OP-LIVE-OPS gate scene passes on legacy & graph engines (seed ${seed})`, async () => {
      const runDir = mkTemp(`ceo-op-gate-s${seed}-`);
      const out = await runSimWorldPackInProcess({
        world: 'ops',
        packRoot: SIM_WORLD_PACK_ROOT,
        only: 'CEO-TG-TO-ELS-OP-LIVE-OPS',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }, 30_000);
  }

  test('all three CEO-TG-ELS-OP-* scenes (round trip + 2 inactive failure modes) pass on both engines', async () => {
    const runDir = mkTemp('ceo-op-three-axes-');
    const allRows: Array<{ engine: string; actual: string; verdict: string }> = [];
    for (const sceneId of ['CEO-TG-ELS-OP-1', 'CEO-TG-ELS-OP-2', 'CEO-TG-ELS-OP-3']) {
      const out = await runSimWorldPackInProcess({
        world: 'ops',
        packRoot: SIM_WORLD_PACK_ROOT,
        only: sceneId,
        seed: 1,
        engine: 'both',
        expectFile: EXPECT_LIVE,
        expectBaseFile: null,
        runDir,
      });
      allRows.push(...out.rows);
    }
    expect(allRows).toHaveLength(6);
    expect(allRows.every((row) => row.actual === 'pass' && row.verdict === 'pass')).toBe(true);
  }, 30_000);

  test('verifies inactive-channel delivery failure records durable outbox receipt & recovers cleanly on retry', async () => {
    const root = mkTemp('ceo-op-inactive-unit-');
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const replies: string[] = [];
    let channelUp = false;

    const channel = createCeoChannel({
      stateDir: join(root, 'state'),
      allow: () => ['chat-op'],
      now: () => 2_000_000,
      arm: () => ({ cancel: () => {} }),
      log: (event, data) => { events.push({ event, data }); },
      post: () => undefined,
      sendReply: async (_inbound, text) => {
        if (!channelUp) return false;
        replies.push(text);
        return true;
      },
    });

    try {
      const key = { source: 'telegram' as const, chatId: 'chat-op', messageId: 'm-gate-1' };
      const inbound: CeoInbound = { ...key, senderId: 'ceo-1', threadId: '888', text: 'Gate check', at: 1_999_000 };
      const denied: CeoInbound = { ...key, senderId: 'stranger-1', chatId: 'chat-stranger', messageId: 'm-denied', text: 'Ignore me', at: 1_999_500 };

      expect((await channel.receive(denied)).status).toBe('rejected');
      expect((await channel.receive(inbound)).status).toBe('accepted');

      const grant = { ingressId: 'b'.repeat(64), sessionId: 'sim-gate', turnRunId: 'turn-gate' };
      expect(channel.markSeen(key)).toBe(true);
      channel.acceptIngress(key, grant.ingressId, grant);
      expect(await channel.markAnswered(key, 'OK', grant)).toBe(false);
      expect(channel.counts()).toEqual({ waiting: 0, answered: 0, outbox: 1 });
      expect(events.some((e) => e.event === 'answer-send-failed')).toBe(true);

      channelUp = true;
      expect(await channel.retryOutbox()).toBe(1);
      expect(events.some((e) => e.event === 'outbox-retried')).toBe(true);
      expect(replies).toEqual(['OK']);
      expect(channel.counts()).toEqual({ waiting: 0, answered: 1, outbox: 0 });
    } finally {
      channel.stop();
    }
  });

  test('CEO-TG-TO-ELS-OP-LIVE-OPS is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('CEO-TG-TO-ELS-OP-LIVE-OPS');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['ops/CEO-TG-TO-ELS-OP-LIVE-OPS']?.expect).toBe('green');
  });
});
