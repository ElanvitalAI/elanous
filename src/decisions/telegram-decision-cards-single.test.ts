// CROWN-CARD-SINGLE-CHANNEL-CALLBACK — the card attach itself: only the main channel's bot carries cards (a non-main bot is refused
// even when it is first), one service per process (a second attach is refused and observed), after stop the main bot can attach
// again, and a tap on the main bot's card reaches the ledger.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { DecisionLedger } from './decision-ledger.js';
import { DecisionCardService, type CardRef, type CardView } from './decision-cards.js';
import { attachTelegramDecisionCards, telegramDecisionService } from './telegram-decision-cards.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const MAIN = '1000:main'; const OTHER = '2000:other';
const cfg = { telegram: { allowedUsers: [111], channels: [{ name: 'main', chatId: 111, botToken: MAIN }, { name: 'conatus', chatId: 111, botToken: OTHER }] }, raw: {} } as never;

function fakeBot() {
  let handler: ((q: { id: string; userId: number; chatId?: number; messageId?: number; data: string }) => Promise<void>) | null = null;
  const acks: string[] = [];
  const bot = {
    onCallbackQuery: (h: typeof handler) => { handler = h; return () => { handler = null; }; },
    answerCallbackQuery: async (_id: string, o: { text?: string }) => { acks.push(o.text ?? ''); },
    sendMessage: async () => null, sendInlineKeyboard: async () => ({ messageId: 7 }), editMessageWithKeyboard: async () => undefined,
    captureNextText: () => () => undefined, isPolling: () => false,
  };
  return { bot: bot as never, tap: (data: string) => handler?.({ id: 'q', userId: 111, chatId: 111, messageId: 1, data }), has: () => handler !== null, acks };
}

test('non-main bot refused even when first · main attaches · second attach refused · stop → re-attach · tap reaches the ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tg-single-')); dirs.push(dir);
  const now = () => new Date('2026-12-12T00:00:00Z');
  const ledger = new DecisionLedger({ stateDir: dir, now, resolveVersion: () => ({ released: null, dev: null }) as never });
  const sent: CardView[] = [];
  const service = new DecisionCardService({ transport: { platform: 'telegram', ownerChats: async () => ['111'],
    send: async (_c: string, v: CardView): Promise<CardRef> => { sent.push(v); return { chat: '111', message: String(sent.length) }; }, edit: async () => undefined, notify: async () => undefined },
    ownerIds: ['111'], ledger, now, signer: null });
  const logs: string[] = [];
  const spy = spyOn(debug, 'log').mockImplementation(((cat: string, ev: string, data?: { reason?: string }) => { if (cat === 'decisions.telegram') logs.push(`${ev}:${data?.reason ?? ''}`); }) as never);
  try {
    const other = fakeBot();
    attachTelegramDecisionCards(other.bot, cfg, { botToken: OTHER, ensureSigner: null });
    expect(other.has()).toBe(false);
    expect(telegramDecisionService()).toBeNull();
    expect(logs).toContain('not-attached:not-main');
    const anon = fakeBot();
    attachTelegramDecisionCards(anon.bot, cfg, { ensureSigner: null });
    expect(anon.has()).toBe(false);
    expect(logs).toContain('not-attached:no-bot-token');

    const main = fakeBot();
    const stop = attachTelegramDecisionCards(main.bot, cfg, { botToken: MAIN, service, ensureSigner: null });
    expect(telegramDecisionService()).toBe(service);
    const second = fakeBot();
    attachTelegramDecisionCards(second.bot, cfg, { botToken: MAIN, ensureSigner: null });
    expect(second.has()).toBe(false);
    expect(logs).toContain('not-attached:second-bot');

    const e = ledger.raise({ title: '시험', category: 'scope', scqa: { s: '상황.', c: '문제.' }, options: [{ key: 'a', label: '예', consequence: '진행' }, { key: 'b', label: '아니오', consequence: '멈춤' }],
      recommendation: { option: 'a', why: '권고' }, raisedBy: { agent: 'OP' } });
    await service.tick();
    expect(sent).toHaveLength(1);
    await main.tap(`dec:${e.id}:a`);
    expect(ledger.show(e.id).status).toBe('decided');
    expect(ledger.show(e.id).decidedBy).toEqual({ kind: 'human', via: 'telegram', platformUserId: '111' });

    stop();
    expect(telegramDecisionService()).toBeNull();
    const again = fakeBot();
    const stop2 = attachTelegramDecisionCards(again.bot, cfg, { botToken: MAIN, service, ensureSigner: null });
    expect(again.has()).toBe(true);
    stop2();
  } finally { spy.mockRestore(); }
});

test('no «main» name: the first declared channel is main · no channels: telegram.botToken is main', () => {
  const unnamed = { telegram: { allowedUsers: [111], channels: [{ name: 'alpha', chatId: 111, botToken: MAIN }, { name: 'beta', chatId: 111, botToken: OTHER }] }, raw: {} } as never;
  const b = fakeBot();
  attachTelegramDecisionCards(b.bot, unnamed, { botToken: OTHER, ensureSigner: null });
  expect(b.has()).toBe(false);
  const single = { telegram: { allowedUsers: [111], botToken: MAIN }, raw: {} } as never;
  const c = fakeBot();
  attachTelegramDecisionCards(c.bot, single, { botToken: OTHER, ensureSigner: null });
  expect(c.has()).toBe(false);
  expect(telegramDecisionService()).toBeNull();
});
