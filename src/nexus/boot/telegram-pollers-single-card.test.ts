// CROWN-CARD-SINGLE-CHANNEL-CALLBACK — scene: two interactive channels (main · conatus) to the same owner chat, no tokenRef/env.
// Before: each channel's scoped config resolved itself as «main» → both bots attached decision cards. Now only main does.
import { expect, test } from 'bun:test';
import { resolveChannelBotToken } from '../../channel-bot-token.js';
import type { UserConfig } from '../../user-config/types.js';
import { wireNexusTelegramQaPollers } from './telegram-pollers.js';

test('only the main channel bot carries decision cards (another channel = cards off)', () => {
  const main = '1000:main-secret'; const other = '2000:other-secret';
  const cfg = { telegram: { allowedUsers: [111], channels: [
    { name: 'main', chatId: 111, interactive: true, botToken: main },
    { name: 'conatus', chatId: 111, interactive: true, botToken: other },
  ] }, raw: {} } as unknown as UserConfig;
  const seen: Array<{ token: string; cards: unknown; mainResolves: boolean }> = [];
  wireNexusTelegramQaPollers(cfg, { dispatchTelegram: () => undefined } as never, {
    makeTelegramAgentRunTurn: (() => undefined) as never,
    resolveTelegramChannels: ((tg: { channels: Array<{ name: string; botToken: string }> }) => tg.channels) as never,
    interactivePollerTokens: ((chs: unknown[]) => chs) as never,
    createTriggerBot: (o) => {
      const scoped = o.userConfig as UserConfig;
      seen.push({ token: o.token, cards: (scoped.raw?.decisions as { cards?: unknown } | undefined)?.cards,
        mainResolves: resolveChannelBotToken('telegram', scoped).token === o.token });
      return { stop: async () => undefined } as never;
    },
  });
  expect(seen.map(s => s.token)).toEqual([main, other]);
  expect(seen[0]!.cards).toBeUndefined();
  expect(seen[1]!.cards).toBe(false);
  // The scoped config still «looks main» to the resolver — the cards switch is what keeps the second bot quiet.
  expect(seen[1]!.mainResolves).toBe(true);
});
