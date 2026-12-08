import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { interactivePollerTokens, resolveTelegramChannels } from '../../../domains/telegram-channels.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { reconcileHqLeaseServices, type HqServiceController } from '../../../hq/transfer.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { wireNexusTelegramQaPollers } from '../../../nexus/index.js';
import { createNexusTelegramTriggerBot } from '../../../nexus/api/telegram-trigger-bot.js';
import { renderTelegramServiceFile, telegramRunCommand } from '../../../telegram-service.js';
import { getUserConfig, resetUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

const redReason = 'Product Telegram does not relay ordinary OP-room updates into OP mail across HQ restart and relocation, or retire the legacy tg-op-bot service.';

const channels = [
  { name: 'main', botToken: '101:sim', chatId: 41, interactive: true, roles: ['default'] },
  { name: 'op-room', botToken: '202:sim', chatId: -10042, interactive: true, roles: ['qa'] },
  { name: 'op-room', botToken: '303:sim', chatId: -10042, interactive: true, roles: ['qa'] },
];
const telegramLabel = 'com.elanous.telegram';
const legacyLabel = 'ai.elanous.tg-op-bot';

export async function exchange(root: string, round: number) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    version: 1, telegram: { enabled: true, poller: 'standalone', allowedUsers: [7], channels },
  }));
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousConfigSource = getElanousConfigDirOverrideSource();
  const originalFetch = globalThis.fetch;
  const received: string[] = [];
  const sent: string[] = [];
  const roomText = `OP room dispatch ${round}`;
  const pending = new Map(channels.map(({ botToken, chatId }, index) => [botToken, {
    update_id: round * 10 + index,
    message: {
      message_id: round * 10 + (index === 0 ? 0 : 1),
      date: 1796000000,
      from: { id: 7, first_name: 'Operator', is_bot: false },
      chat: { id: chatId, type: index === 0 ? 'private' : 'supergroup' },
      text: index === 0 ? '/help' : roomText,
    },
  }]));
  const fetchDevice: typeof fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const match = /^https:\/\/api\.telegram\.org\/bot(\d+:sim)\/(\w+)$/.exec(String(input));
    if (!match) return new Response(null, { status: 503 });
    const [, token, method] = match;
    const botId = token!.split(':')[0];
    const body = JSON.parse(String(init?.body ?? '{}'));
    switch (method) {
      case 'getUpdates': {
        const update = pending.get(token!);
        if (update) {
          pending.delete(token!);
          received.push(`${botId}:${update.message.chat.id}:${update.update_id}`);
          return Response.json({ ok: true, result: [update] });
        }
        await Bun.sleep(10);
        return Response.json({ ok: true, result: [] });
      }
      case 'sendMessage':
      case 'editMessageText':
        if (body.text.includes('List available commands') || body.text === 'Sim brain reply') {
          sent.push(`${botId}:${body.chat_id}`);
        }
        return Response.json({ ok: true, result: { message_id: 90 } });
      default:
        return Response.json({ ok: true, result: true });
    }
  }, { preconnect: () => {} });

  try {
    process.env.ELANOUS_STATE_DIR = root;
    setElanousConfigDir(root);
    resetUserConfig();
    globalThis.fetch = fetchDevice;
    const pollers = wireNexusTelegramQaPollers(getUserConfig(), { dispatchTelegram: async () => [] }, {
      resolveTelegramChannels,
      interactivePollerTokens,
      createTriggerBot: opts => createNexusTelegramTriggerBot({ ...opts, fetchImpl: fetchDevice }),
      makeTelegramAgentRunTurn: () => async ({ sessionId }) => ({
        text: 'Sim brain reply',
        provider: 'sim', model: 'sim', usedTokens: 0, droppedMessages: 0, memoryIds: [],
        meta: {
          id: sessionId, title: 'Telegram scene', source: 'telegram', provider: 'sim', model: 'sim',
          createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z', messageCount: 2,
        },
      }),
    });
    try {
      for (let i = 0; i < 200 && sent.length < 3; i++) await Bun.sleep(10);
    } finally {
      await Promise.all(pollers.map(({ handle }) => handle.stop()));
    }
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const mail = store.list('OP').filter(message => message.body.includes(roomText)).map(message => message.to);
      return { received: received.sort(), sent: sent.sort(), mail };
    } finally {
      store.close();
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousConfig) setElanousConfigDir(previousConfig, previousConfigSource);
    else resetElanousConfigDir();
    resetUserConfig();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TELEGRAM-OP-ROOM-IN-PRODUCT',
  title: 'Product Telegram delivers OP room mail across bots, restart and HQ relocation',
  async run(ctx) {
    const oldHome = join(ctx.universeRoot, 'old-hq');
    const newHome = join(ctx.universeRoot, 'new-hq');
    const devices = new Map([
      ['old-hq', new Set([legacyLabel])],
      ['new-hq', new Set<string>()],
    ]);
    const controller: HqServiceController = {
      isLoaded: (host, label) => devices.get(host)!.has(label),
      retireLegacyTelegram: host => {
        devices.get(host)!.delete(legacyLabel);
        return { ok: true, detail: 'disabled and stopped' };
      },
      bootstrap: (host, label) => {
        devices.get(host)!.add(label);
        return { ok: true, detail: 'Started' };
      },
      bootout: (host, label) => {
        devices.get(host)!.delete(label);
        return { ok: true, detail: 'Stopped' };
      },
    };
    const reconcile = (host: string, holder: string, generation: number) => reconcileHqLeaseServices({
      host, hostNames: [host], now: 100,
      lease: { holder, generation, acquiredAt: 100, renewedAt: 100, ttlSeconds: 60 },
      controller,
    });
    const first = reconcile('old-hq', 'old-hq', 1);
    const initial = await exchange(oldHome, 1);
    ctx.recorder.event('telegram.initial-receipts', initial);
    const cold = reconcile('old-hq', 'new-hq', 2);
    const restarted = reconcile('old-hq', 'old-hq', 3);
    const restart = await exchange(oldHome, 2);
    const stopped = reconcile('old-hq', 'new-hq', 4);
    const moved = reconcile('new-hq', 'new-hq', 4);
    const relocated = await exchange(newHome, 3);
    const unit = renderTelegramServiceFile({
      platform: 'linux', home: newHome, logDir: join(newHome, 'logs'),
      command: telegramRunCommand(join(newHome, 'bin', 'bun'), join(newHome, 'bin', 'elanous.mjs'), () => false),
    });
    const lifecycle = [first, cold, restarted, stopped, moved].map(result =>
      result.items.find(item => item.label === telegramLabel)?.action);
    const localPaths = unit?.content.includes(join(newHome, 'bin', 'elanous.mjs')) === true
      && !unit.content.includes(oldHome) && !unit.content.replaceAll(newHome, '').includes('/Users/');
    const legacyRunning = [...devices.values()].some(services => services.has(legacyLabel));
    ctx.recorder.event('telegram.independent-verdict', {
      restart, relocated, lifecycle, localPaths, legacyRunning,
    });

    const same = (actual: unknown, expected: unknown) => JSON.stringify(actual) === JSON.stringify(expected);
    if (!same(initial.received, ['101:41:10', '202:-10042:11', '303:-10042:12'])
      || !same(initial.sent, ['101:41', '202:-10042', '303:-10042'])) {
      return { ok: false, diff: 'Expected independent send and receive receipts from bots 101, 202 and 303.' };
    }
    if (!same(lifecycle, ['bootstrap', 'bootout', 'bootstrap', 'bootout', 'bootstrap'])
      || !localPaths || !same(restart.received, ['101:41:20', '202:-10042:21', '303:-10042:22'])
      || !same(relocated.received, ['101:41:30', '202:-10042:31', '303:-10042:32'])
      || !same(restart.sent, ['101:41', '202:-10042', '303:-10042'])
      || !same(relocated.sent, ['101:41', '202:-10042', '303:-10042'])) {
      return { ok: false, diff: 'Expected product bots to resume on restart and relocation using the new HQ paths.' };
    }
    if (!same([initial.mail, restart.mail, relocated.mail], [['OP'], ['OP'], ['OP']]) || legacyRunning) {
      return { ok: false, reason: redReason, diff: `Expected one OP mailbox receipt per phase and a retired legacy service. Observed mail counts ${initial.mail.length}/${restart.mail.length}/${relocated.mail.length}, legacy running=${legacyRunning}.` };
    }
    return { ok: true };
  },
}];
