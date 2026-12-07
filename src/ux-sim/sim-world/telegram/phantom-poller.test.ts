import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramBot } from '../../../telegram.js';
import {
  lintTelegramPollers,
  telegramPollerKey,
  tryAcquireTelegramPollLock,
  type TelegramPollLockMeta,
} from '../../../telegram-poll-lock.js';

test('TELEGRAM-409-PHANTOM-POLLER traces the first 409 and lints concurrent host ledgers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'telegram-poller-'));
  try {
    const token = '123:synthetic-secret';
    const first = tryAcquireTelegramPollLock(token, 'nexus', { root, host: 'primary.sim', now: () => 0 });
    const second = tryAcquireTelegramPollLock(token, 'telegram-run', { root: join(root, 'other'), host: 'competitor.sim' });
    expect(first.ok && second.ok).toBe(true);
    const read = (path: string): TelegramPollLockMeta => JSON.parse(readFileSync(path, 'utf8'));
    const owner = read(first.path);
    expect(owner).toMatchObject({ host: 'primary.sim', label: 'nexus', startedAt: new Date(0).toISOString() });
    expect(tryAcquireTelegramPollLock(token, 'telegram-run', { root, host: 'primary.sim' }).ok).toBe(false);

    const calls: string[] = [];
    const logs: string[] = [];
    const bot = new TelegramBot({
      token, allowedUsers: [], onMessage: async () => {},
      log: line => logs.push(line),
      sleepImpl: async () => {},
      fetchImpl: (async (url: RequestInfo | URL) => {
        const method = String(url).split('/').at(-1)!;
        calls.push(method);
        if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { url: '' } });
        if (calls.filter(call => call === 'getUpdates').length === 1) {
          return Response.json({ ok: false, error_code: 409 }, { status: 409 });
        }
        bot.stop();
        return Response.json({ ok: true, result: [] });
      }) as typeof fetch,
    });
    await bot.start();
    expect(calls).toEqual(['getUpdates', 'getWebhookInfo', 'getUpdates']);
    const conflict = logs.find(line => line.includes('409 Conflict'));
    expect(conflict).toContain('webhook=none');
    expect(conflict).toContain(`pollerKey=${telegramPollerKey(token)}`);
    expect(logs.join('\n')).not.toContain(token);
    expect(lintTelegramPollers([owner])).toEqual([]);
    expect(lintTelegramPollers([owner, read(second.path)])).toEqual([
      { botId: '123', holders: [owner, read(second.path)] },
    ]);
    const lint = (paths: string[]) => Bun.spawnSync([
      process.execPath, 'run', new URL('../../../../scripts/telegram-poller-lint.ts', import.meta.url).pathname, ...paths,
    ]);
    expect(lint([first.path]).exitCode).toBe(0);
    const duplicate = lint([first.path, second.path]);
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr.toString()).toContain('competitor.sim');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
