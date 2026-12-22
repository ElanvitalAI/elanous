import { expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replayNotifyFloor } from './GOAL-CEO-NOTIFY-NOISE-FLOOR-PROOF.js';
import { flushDeferred, sendTelegramDirect } from '../../../domains/outbound-alert.js';
import { notifyNoise } from '../../../domains/ceo-notify-floor.js';
import type { UserConfig } from '../../../user-config/types.js';

test('CEO floor at real report/photo and fallback entry points', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-floor-'));
  try {
    expect(await replayNotifyFloor(root)).toEqual({ afterApproved: 0, afterRecovered: 0, beforeCause: 0, afterDown: 1, total: 4,
      noise: { day: '2026-12-21', byKind: { 'op-report': { dropped: 6, sent: 4 } } } });
    const queue = join(root, 'deferred.jsonl');
    writeFileSync(queue, ['[self-update] OP seat update approved.', '[incident] Service outage'].map(text =>
      JSON.stringify({ ts: new Date().toISOString(), kind: 'ops-alert', text, origin: { channel: 'telegram', chatId: 1 } })).join('\n') + '\n');
    const batches: string[] = [];
    expect(flushDeferred(queue, { sendBatch: text => { batches.push(text); return true; } })).toBe(1);
    expect(batches).toHaveLength(1); expect(batches[0]).not.toContain('approved');
    const sendRaw = mock(() => true);
    const config = { telegram: { botToken: '123:synthetic', homeChannel: 1, allowedUsers: [1] } } as UserConfig;
    const notifyContext = { root, now: new Date('2026-12-22T00:00:00Z') };
    for (const kind of ['op-report', 'ops-alert']) sendTelegramDirect('[self-update] OP seat update approved.', kind, { config, sendRaw, notifyContext });
    expect(sendRaw).toHaveBeenCalledTimes(0);
    sendTelegramDirect('[incident] Service outage', 'ops-alert', { config, sendRaw, notifyContext });
    expect(sendRaw).toHaveBeenCalledTimes(1);
    expect(notifyNoise(notifyContext.now, root).byKind).toEqual({ 'op-report': { dropped: 1, sent: 0 }, 'ops-alert': { dropped: 1, sent: 1 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
