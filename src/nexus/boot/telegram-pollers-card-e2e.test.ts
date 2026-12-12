// CROWN-CARD-SINGLE-CHANNEL-CALLBACK — the real poller path (wireNexusTelegramQaPollers → createNexusTelegramTriggerBot → botFromConfig
// → decision cards), only the Telegram HTTP API faked: two interactive channels to the same owner chat → cards attach on the main bot
// only · a card goes out through the main bot only (0 through the other) · the owner's tap on it reaches the ledger.
// State is the test-isolated root (bunfig preload) — never the live ledger.
import { afterEach, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { debug } from '../../debug/log.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { telegramDecisionService } from '../../decisions/telegram-decision-cards.js';
import { createNexusTelegramTriggerBot, type NexusTelegramTriggerBotHandle } from '../api/telegram-trigger-bot.js';
import type { UserConfig } from '../../user-config/types.js';
import { wireNexusTelegramQaPollers } from './telegram-pollers.js';
import { interactivePollerTokens, resolveTelegramChannels } from '../../domains/telegram-channels.js';

setDefaultTimeout(30_000);
const handles: NexusTelegramTriggerBotHandle[] = [];
afterEach(async () => { for (const h of handles.splice(0)) await h.stop().catch(() => undefined); });

test('real poller path: cards on the main bot only · one send via main · 0 via the other · tap → ledger', async () => {
  const MAIN = '1000:main-fake'; const OTHER = '2000:other-fake';
  const calls: Array<{ bot: string; method: string; body: Record<string, unknown> }> = [];
  let msg = 100;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const m = /\/bot(\d+):[^/]+\/(\w+)$/.exec(String(url));
    const body = init?.body && typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    if (m) calls.push({ bot: m[1]!, method: m[2]!, body });
    const result = m?.[2] === 'sendMessage' ? { message_id: ++msg, chat: { id: 111 } } : true;
    return new Response(JSON.stringify({ ok: true, result }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const cfg = { telegram: { enabled: true, allowedUsers: [111], channels: [
    { name: 'main', chatId: 111, interactive: true, botToken: MAIN },
    { name: 'conatus', chatId: 111, interactive: true, botToken: OTHER },
  ] }, discord: { enabled: false, allowedUsers: [] }, raw: {} } as unknown as UserConfig;
  const attached: string[] = [];
  const spy = spyOn(debug, 'log');
  try {
    wireNexusTelegramQaPollers(cfg, { dispatchTelegram: async () => undefined } as never, {
      makeTelegramAgentRunTurn: (() => async () => ({ text: '' })) as never,
      resolveTelegramChannels, interactivePollerTokens,
      createTriggerBot: (o) => { const h = createNexusTelegramTriggerBot({ ...o, poll: false, fetchImpl, apiBase: 'http://tg.invalid', log: () => {} }); if (h) handles.push(h); return h; },
    });
    expect(handles).toHaveLength(2);
    for (let i = 0; i < 100 && !telegramDecisionService(); i++) await Bun.sleep(20);
    await Bun.sleep(100); // the other bot's (refused) attach import settles too
    for (const c of spy.mock.calls) if (c[0] === 'decisions.telegram' && c[1] === 'attached') attached.push('attached');
    expect(attached).toHaveLength(1);
    const service = telegramDecisionService()!;
    const ledger = new DecisionLedger();
    await service.tick(); // baseline («since»)
    await Bun.sleep(5);
    const e = ledger.raise({ title: '단일 채널 시험', category: 'scope', scqa: { s: '상황.', c: '문제.' },
      options: [{ key: 'a', label: '예', consequence: '진행' }, { key: 'b', label: '아니오', consequence: '멈춤' }],
      recommendation: { option: 'a', why: '권고' }, raisedBy: { agent: 'OP' }, refs: ['tier:first_class'] });
    calls.length = 0;
    await service.tick();
    const cards = calls.filter(c => c.method === 'sendMessage' && String(c.body.text ?? '').includes(e.id));
    expect(cards.map(c => c.bot)).toEqual(['1000']);
    const mainBot = handles.find(h => (h.bot as unknown as { token: string }).token === MAIN)!.bot as unknown as { callbackHandlers: Set<(q: unknown) => Promise<void>> };
    for (const h of mainBot.callbackHandlers) await h({ id: 'cb1', userId: 111, chatId: 111, messageId: msg, data: `dec:${e.id}:a` });
    expect(ledger.show(e.id).status).toBe('decided');
    expect(ledger.show(e.id).decidedBy).toEqual({ kind: 'human', via: 'telegram', platformUserId: '111' });
  } finally { spy.mockRestore(); }
});
