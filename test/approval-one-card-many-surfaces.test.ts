// APPROVAL-ONE-CARD-MANY-SURFACES ⊕ DESKTOP-AGENTS-ANSWER over the synthetic desktop world (SIM-DESKTOP-WORLD).
// One approval in pane pa1 (SEAT-A1 · host-a local) opens ONE card; the desktop Agents row, Telegram and the TUI keyboard each
// can answer it; the first answer wins and the other two surfaces see it closed. Expired and duplicate answers are refused,
// a remote row is never answered from here, and nothing is typed into the pane. Expectations are typed literals (OP rule 11).
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APPROVAL_APPROVED, type ApprovalOutcome } from '../src/graph-runner/approval-outcome.js';
import { withApprovalCard } from '../src/hitl/approval-card-handler.js';
import { answerCardFromTelegram, createTelegramCardRelay, parseCardCallback } from '../src/hitl/approval-card-telegram.js';
import { FileApprovalCardStore, verifyApprovalAnswer, type ApprovalCard } from '../src/hitl/store.js';
import { createElsAgentsRoute, type ElsAgentsRouteDeps } from '../src/nexus/api/els-agents-route.js';
import { paneApprovalCardHandler } from '../src/tui/approval-card-seam.js';
import { SimDesktopFixture } from './fixtures/sim-desktop-fixture.js';
import { agentsViewItems, answerNotice } from '../apps/pwa/src/components/agents/agents-list-view-items.js';

const OWNER_CHAT = 4242;
const tick = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A clock the test moves by hand. */
function clock(start = 1_000_000) { let at = start; return { now: () => at, advance: (ms: number) => { at += ms; } }; }

/** The keyboard prompt of the TUI: answers only when the test says so, or ends when cancelled. */
function keyboard() {
  let settle: ((outcome: ApprovalOutcome) => void) | undefined;
  const cancelled: string[] = [];
  return {
    local: (_command: string, _callId: string) => new Promise<ApprovalOutcome>((resolve) => { settle = resolve; }),
    press: (outcome: ApprovalOutcome) => settle?.(outcome),
    cancelLocal: (callId: string) => { cancelled.push(callId); settle?.({ approved: false, reason: 'host-cancelled' }); },
    cancelled,
  };
}

/** A fake Telegram bot: records posts/edits and lets the test tap a button. */
function fakeBot() {
  let handler: ((q: { id: string; userId: number; chatId?: number; data: string }) => Promise<void> | void) | undefined;
  const posts: { chatId: number; text: string; data: string[] }[] = [];
  const edits: { messageId: number; text: string }[] = [];
  const toasts: string[] = [];
  const cleared: number[] = [];
  return {
    bot: {
      onCallbackQuery: (h: typeof handler) => { handler = h; return () => { handler = undefined; }; },
      answerCallbackQuery: async (_id: string, opts: { text?: string } = {}) => { toasts.push(opts.text ?? ''); },
      sendInlineKeyboard: async (chatId: number, text: string, buttons: Array<Array<{ text: string; data: string }>>) => {
        posts.push({ chatId, text, data: buttons.flat().map((b) => b.data) });
        return { messageId: 700 + posts.length };
      },
      editMessageText: async (_chatId: number, messageId: number, text: string) => { edits.push({ messageId, text }); },
      clearMessageReplyMarkup: async (_chatId: number, messageId: number) => { cleared.push(messageId); },
    },
    tap: async (data: string, chatId = OWNER_CHAT) => { await handler?.({ id: `cb-${data.length}`, userId: 7, chatId, data }); },
    posts, edits, toasts, cleared,
  };
}

function world() {
  const sim = new SimDesktopFixture();
  const dir = mkdtempSync(join(tmpdir(), 'approval-card-'));
  const time = clock();
  const store = new FileApprovalCardStore(join(dir, 'cards'), time.now);
  const refusals: Record<string, unknown>[] = [];
  const deps: ElsAgentsRouteDeps = {
    list: async () => ({ exitCode: 0, message: sim.federatedList() }),
    stop: async () => { throw new Error('stop is not part of this test'); },
    refuse: (entry) => { refusals.push(entry); },
    cards: store,
  };
  const route = createElsAgentsRoute(deps);
  const keys = keyboard();
  const statuses: string[] = [];
  const ask = withApprovalCard({
    store, pane: 'pa1', seat: 'SEAT-A1', local: keys.local, cancelLocal: keys.cancelLocal,
    ttlMs: () => 60_000, title: (command) => `Run: ${command}`, log: () => undefined, pollMs: 5, setStatus: (line) => { statuses.push(line); },
  });
  return { sim, dir, time, store, route, keys, ask, refusals, statuses };
}

/** The open card of pane pa1 as the desktop row shows it. */
async function rowCard(route: ReturnType<typeof createElsAgentsRoute>) {
  const listed = await route.list();
  const view = listed.body as { agents: { pane: string; actions: { kind: string; via?: string; approvalId?: string; title?: string }[] }[] };
  const row = view.agents.find((agent) => agent.pane === 'pa1')!;
  return { row, approve: row.actions.find((action) => action.kind === 'approve') };
}

describe('one card · three surfaces · first answer wins', () => {
  test('desktop answers first → the TUI prompt closes with that answer, Telegram sees the card closed', async () => {
    const w = world();
    w.sim.approval('approval-1', 'git push origin feature');
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now });
    const asked = w.ask('git push origin feature', 'call-1', 'bash');
    await tick();

    const { approve } = await rowCard(w.route);
    expect(approve?.via).toBe('card');
    expect(approve?.title).toBe('Run: git push origin feature');
    const card = w.store.card(approve!.approvalId!) as ApprovalCard;
    expect(card.pane).toBe('pa1');
    expect(card.seat).toBe('SEAT-A1');
    await relay.cardOpened(card);
    expect(tg.posts).toEqual([{ chatId: OWNER_CHAT, text: 'SEAT-A1 asks for approval\nRun: git push origin feature', data: [`elanous-card:${card.approvalId}:yes`, `elanous-card:${card.approvalId}:no`] }]);

    const desk = await w.route.answer({ pane: 'pa1', approvalId: card.approvalId, decision: 'approve' }, 'bearer-match');
    expect(desk).toEqual({ status: 200, body: { ok: true, approvalId: card.approvalId, pane: 'pa1', approved: true } });
    expect(await asked).toEqual(APPROVAL_APPROVED);
    expect(w.keys.cancelled).toEqual(['call-1']);
    expect(w.statuses).toEqual(['Approved on the desktop (approval card)']);

    // Telegram: the message closes and a late tap is refused with where it was answered.
    await relay.cardSettled(card.approvalId);
    expect(tg.edits).toEqual([{ messageId: 701, text: 'Approved on the desktop' }]);
    expect(tg.cleared).toEqual([701]);
    await tg.tap(`elanous-card:${card.approvalId}:no`);
    expect(tg.toasts).toEqual(['Already answered — Approved on the desktop']);
    // The desktop row no longer offers the card (only the owner-key note while the pane still reads asking, then nothing);
    // a second desktop answer is refused with the first answer's record.
    expect((await rowCard(w.route)).approve?.via).toBe('owner-key');
    w.sim.approve('approval-1');
    expect((await rowCard(w.route)).approve).toBeUndefined();
    const again = await w.route.answer({ pane: 'pa1', approvalId: card.approvalId, decision: 'reject' }, 'bearer-match');
    expect(again).toEqual({ status: 409, body: { ok: false, code: 'already-answered', approvalId: card.approvalId, answeredOn: 'desktop', approved: true } });
    expect(answerNotice(again.body as { ok: boolean; code: string; answeredOn: string }, 'reject')).toBe('Already answered on desktop');
    expect(w.store.answerOf(card.approvalId)).toEqual({ approvalId: card.approvalId, approved: true, surface: 'desktop', by: 'desktop:bearer-match', at: 1_000_000 });
    relay.stop();
  });

  test('Telegram answers first (reject) → the TUI prompt closes declined, the desktop answer is refused', async () => {
    const w = world();
    w.sim.approval('approval-2', 'rm -rf build');
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now });
    const asked = w.ask('rm -rf build', 'call-2', 'bash');
    await tick();
    const { approve } = await rowCard(w.route);
    const id = approve!.approvalId!;
    await relay.cardOpened(w.store.card(id)!);

    await tg.tap(`elanous-card:${id}:no`);
    expect(tg.toasts).toEqual(['Rejected ✗']);
    expect(tg.edits).toEqual([{ messageId: 701, text: 'Rejected on Telegram' }]);
    expect(await asked).toEqual({ approved: false, reason: 'declined' });
    expect(w.keys.cancelled).toEqual(['call-2']);
    expect(w.statuses).toEqual(['Rejected on Telegram (approval card)']);

    const desk = await w.route.answer({ pane: 'pa1', approvalId: id, decision: 'approve' }, 'op-proxy');
    expect(desk.status).toBe(409);
    expect(desk.body).toEqual({ ok: false, code: 'already-answered', approvalId: id, answeredOn: 'telegram', approved: false });
    relay.stop();
  });

  test('the TUI keyboard answers first → recorded on the card as «tui»; desktop and Telegram are refused', async () => {
    const w = world();
    w.sim.approval('approval-3', 'bun test');
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now });
    const asked = w.ask('bun test', 'call-3', 'bash');
    await tick();
    const id = (await rowCard(w.route)).approve!.approvalId!;
    await relay.cardOpened(w.store.card(id)!);

    w.keys.press(APPROVAL_APPROVED);
    expect(await asked).toEqual(APPROVAL_APPROVED);
    expect(w.keys.cancelled).toEqual([]);
    expect(w.store.answerOf(id)).toEqual({ approvalId: id, approved: true, surface: 'tui', by: 'tui:keyboard', at: 1_000_000 });

    const desk = await w.route.answer({ pane: 'pa1', approvalId: id, decision: 'reject' }, 'temp-token');
    expect(desk.body).toEqual({ ok: false, code: 'already-answered', approvalId: id, answeredOn: 'tui', approved: true });
    expect(answerNotice(desk.body as { ok: boolean; code: string; answeredOn: string }, 'reject')).toBe('Already answered in its terminal');
    await tg.tap(`elanous-card:${id}:yes`);
    expect(tg.toasts).toEqual(['Already answered — Approved in its terminal']);
    relay.stop();
  });

  test('a desktop answer that lands while the keyboard is answering wins — the card holds the first answer', async () => {
    const w = world();
    const asked = withApprovalCard({
      store: w.store, pane: 'pa1', local: async () => {
        // The desktop answer reaches the card file before the keyboard's answer is recorded.
        const id = [...w.store.openByPane().values()][0]!.approvalId;
        w.store.answer({ approvalId: id, approved: false, surface: 'desktop', by: 'desktop:op-proxy' });
        return APPROVAL_APPROVED;
      },
      cancelLocal: () => undefined, ttlMs: () => 60_000, title: (command) => command, log: () => undefined, pollMs: 60_000,
    })('echo hi', 'call-4', 'bash');
    expect(await asked).toEqual({ approved: false, reason: 'declined' });
  });
});

describe('the verifier — expiry · once · surface · human · id · pane', () => {
  test('an expired card refuses every surface; a prompt that timed out closes the card', async () => {
    const w = world();
    const asked = w.ask('echo slow', 'call-5', 'bash');
    await tick();
    const id = (await rowCard(w.route)).approve!.approvalId!;
    w.time.advance(60_000);
    const desk = await w.route.answer({ pane: 'pa1', approvalId: id, decision: 'approve' }, 'bearer-match');
    expect(desk).toEqual({ status: 410, body: { ok: false, code: 'expired', approvalId: id } });
    expect(answerNotice(desk.body as { ok: boolean; code: string }, 'approve')).toBe('This approval has expired');
    expect(answerCardFromTelegram(w.store, { chatId: OWNER_CHAT, userId: 7, data: `elanous-card:${id}:yes` }, OWNER_CHAT).toast).toBe('This approval has expired');

    w.keys.press({ approved: false, reason: 'timeout' });
    expect(await asked).toEqual({ approved: false, reason: 'timeout' });
    expect(w.store.answerOf(id)).toEqual({ approvalId: id, approved: null, surface: 'closed', by: 'tui:prompt-ended', at: 1_060_000 });
    // After the close, even a fresh-clock answer is refused as already answered (closed).
    expect(w.store.answer({ approvalId: id, approved: true, surface: 'desktop', by: 'desktop:op-proxy' })).toEqual({
      accepted: false, reason: 'already-answered', record: { approvalId: id, approved: null, surface: 'closed', by: 'tui:prompt-ended', at: 1_060_000 },
    });
    expect(answerNotice({ ok: false, code: 'already-answered', answeredOn: 'closed' }, 'approve')).toBe('This approval was closed in its terminal');
  });

  test('an expired card’s phone message says so and loses its buttons — a late tap cleans it up once', async () => {
    const w = world();
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now });
    const card = w.store.open({ pane: 'pa1', title: 'Run: slow', kind: 'bash', ttlMs: 60_000 });
    await relay.cardOpened(card);
    expect(tg.posts).toHaveLength(1);

    w.time.advance(61_000);   // the waiting time is over, nobody answered
    await tg.tap(`elanous-card:${card.approvalId}:yes`);
    expect(tg.toasts).toEqual(['This approval has expired']);
    expect(tg.edits).toEqual([{ messageId: 701, text: 'Expired — the waiting time is over' }]);
    expect(tg.cleared).toEqual([701]);
    // One card, one expiry: another tap and another rescan edit nothing further.
    await tg.tap(`elanous-card:${card.approvalId}:yes`);
    expect(tg.toasts).toEqual(['This approval has expired', 'This approval has expired']);
    expect(tg.edits).toHaveLength(1);
    expect(tg.cleared).toHaveLength(1);
    relay.stop();
  });

  test('duplicate answers on one surface: only the first is recorded', () => {
    const w = world();
    const card = w.store.open({ pane: 'pa1', title: 'Run: x', kind: 'bash', ttlMs: 60_000 });
    expect(w.store.answer({ approvalId: card.approvalId, approved: true, surface: 'desktop', by: 'desktop:op-proxy' }).accepted).toBe(true);
    const second = w.store.answer({ approvalId: card.approvalId, approved: false, surface: 'desktop', by: 'desktop:op-proxy' });
    expect(second.accepted).toBe(false);
    expect(second.accepted ? null : second.reason).toBe('already-answered');
    expect(w.store.answerOf(card.approvalId)?.approved).toBe(true);
  });

  test('verifyApprovalAnswer refusals', () => {
    const card: ApprovalCard = { approvalId: 'ap-0123456789abcdef0123', pane: 'pa1', title: 't', kind: 'bash', surfaces: ['tui', 'desktop'], createdAt: 10, expiresAt: 20 };
    const ok = { approvalId: 'ap-0123456789abcdef0123', approved: true, surface: 'desktop' as const, by: 'desktop:op-proxy' };
    expect(verifyApprovalAnswer(card, ok, 15)).toBeNull();
    expect(verifyApprovalAnswer(card, { ...ok, approvalId: '../etc/passwd' }, 15)).toBe('invalid-id');
    expect(verifyApprovalAnswer(undefined, ok, 15)).toBe('unknown-card');
    expect(verifyApprovalAnswer(card, ok, 20)).toBe('expired');
    expect(verifyApprovalAnswer(card, { ...ok, surface: 'telegram', by: 'telegram:7' }, 15)).toBe('surface-not-allowed');
    expect(verifyApprovalAnswer(card, { ...ok, by: 'desktop:' }, 15)).toBe('not-human');
    expect(verifyApprovalAnswer(card, { ...ok, by: 'tui:keyboard' }, 15)).toBe('not-human');
  });

  test('a tap from another chat is refused before the store; malformed callback data is ignored', () => {
    const w = world();
    const card = w.store.open({ pane: 'pa1', title: 'Run: x', kind: 'bash', ttlMs: 60_000 });
    const stranger = answerCardFromTelegram(w.store, { chatId: 999, userId: 8, data: `elanous-card:${card.approvalId}:yes` }, OWNER_CHAT);
    expect(stranger.toast).toBe('Not allowed from this chat');
    expect(w.store.answerOf(card.approvalId)).toBeUndefined();
    expect(parseCardCallback(`elanous-card:${card.approvalId}:maybe`)).toBeNull();
    expect(parseCardCallback('elanous-card:ap-zz:yes')).toBeNull();
    expect(parseCardCallback(`elanous-hitl:${card.approvalId}:yes`)).toBeNull();
  });

  test('the desktop door refuses another pane\'s card id, a malformed id, a missing decision, and an unknown pane', async () => {
    const w = world();
    const other = w.store.open({ pane: 'pa2', title: 'Run: y', kind: 'bash', ttlMs: 60_000 });
    expect((await w.route.answer({ pane: 'pa1', approvalId: other.approvalId, decision: 'approve' }, 'op-proxy')).body)
      .toEqual({ ok: false, code: 'unknown-card', reason: `${other.approvalId} is not an approval card of pa1` });
    expect((await w.route.answer({ pane: 'pa1', approvalId: 'hitl-123', decision: 'approve' }, 'op-proxy')).status).toBe(400);
    expect((await w.route.answer({ pane: 'pa2', approvalId: other.approvalId }, 'op-proxy')).body)
      .toEqual({ ok: false, code: 'decision-required', reason: 'decision must be approve or reject' });
    expect((await w.route.answer({ pane: 'pz9', approvalId: other.approvalId, decision: 'approve' }, 'op-proxy')).status).toBe(404);
    expect(w.store.answerOf(other.approvalId)).toBeUndefined();
    expect(w.refusals.map((entry) => entry.action)).toEqual(['answer', 'answer', 'answer', 'answer']);
  });
});

describe('remote rows and rows without a card', () => {
  test('a remote row never joins a local card and is refused by the door; the PWA draws no live buttons for it', async () => {
    const w = world();
    // A card whose pane id equals the remote row's address must still not attach to the remote row.
    w.store.open({ pane: 'host-b:wb/tb1/pb1', title: 'Run: z', kind: 'bash', ttlMs: 60_000 });
    const listed = await w.route.list();
    const remote = (listed.body as { agents: { pane: string; reach: string; actions: { kind: string }[] }[] }).agents.find((agent) => agent.reach === 'up')!;
    expect(remote.pane).toBe('host-b:wb/tb1/pb1');
    expect(remote.actions.map((action) => action.kind)).toEqual(['stop']);
    const refused = await w.route.answer({ pane: 'host-b:wb/tb1/pb1', approvalId: 'ap-0123456789abcdef0123', decision: 'approve' }, 'op-proxy');
    expect(refused).toEqual({ status: 409, body: { ok: false, code: 'remote-answer', reason: 'host-b:wb/tb1/pb1 lives on host-b; answer it on that host' } });
    expect(answerNotice(refused.body as { ok: boolean; code: string }, 'approve')).toBe('Answer this approval on its host');
  });

  test('an asking row without a card keeps the disabled owner-key note; with a card it gets live Approve/Reject', async () => {
    const w = world();
    w.sim.approval('approval-6', 'echo a');
    const before = agentsViewItems((await w.route.list()).body as Parameters<typeof agentsViewItems>[0]);
    expect(before.rows[0]).toEqual({ key: 'host-a\u0000pa1', marks: '⚪✋', label: 'SEAT-A1 · ask [build unknown]', host: 'host-a', muted: false, stop: { pane: 'pa1', mode: 'quit' }, answerNote: 'Answer this approval in its terminal' });
    const card = w.store.open({ pane: 'pa1', seat: 'SEAT-A1', title: 'Run: echo a', kind: 'bash', ttlMs: 60_000 });
    const after = agentsViewItems((await w.route.list()).body as Parameters<typeof agentsViewItems>[0]);
    expect(after.rows[0]).toEqual({ key: 'host-a\u0000pa1', marks: '⚪✋', label: 'SEAT-A1 · ask [build unknown]', host: 'host-a', muted: false, stop: { pane: 'pa1', mode: 'quit' }, answer: { pane: 'pa1', approvalId: card.approvalId, title: 'Run: echo a' } });
  });
});

describe('TUI seam', () => {
  test('outside an els pane the keyboard prompt is unchanged (no card)', () => {
    const local = async (): Promise<ApprovalOutcome> => APPROVAL_APPROVED;
    expect(paneApprovalCardHandler({ local, cancelLocal: () => undefined, env: {} })).toBe(local);
  });

  test('inside an els pane the prompt opens one card under <state>/hitl/cards with the pane id and a masked title', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'approval-seam-'));
    let release: ((outcome: ApprovalOutcome) => void) | undefined;
    const handler = paneApprovalCardHandler({
      local: () => new Promise<ApprovalOutcome>((resolve) => { release = resolve; }), cancelLocal: () => undefined,
      env: { ELANOUS_ELS_PANE: 'pa1' }, stateRoot, seat: 'SEAT-A1',
    });
    const asked = handler('curl -H "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz0123" https://x', 'call-7', 'bash');
    await tick();
    const store = new FileApprovalCardStore(join(stateRoot, 'hitl', 'cards'));
    const card = store.openByPane().get('pa1')!;
    expect(card.seat).toBe('SEAT-A1');
    expect(card.title.includes('ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe(false);
    expect(card.title.startsWith('Run: curl')).toBe(true);
    release?.({ approved: false, reason: 'declined' });
    expect(await asked).toEqual({ approved: false, reason: 'declined' });
    expect(store.answerOf(card.approvalId)?.surface).toBe('tui');
    expect(existsSync(join(stateRoot, 'hitl', 'cards', `${card.approvalId}.answer.json`))).toBe(true);
    expect(JSON.parse(readFileSync(join(stateRoot, 'hitl', 'cards', `${card.approvalId}.answer.json`), 'utf8')).by).toBe('tui:keyboard');
  });
});

describe('review r1 fixes — whole answer file · in-flight Telegram post · the watcher wiring', () => {
  test('two stores on one directory: the first answer is published whole, the second sees it (no empty answer file)', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'approval-race-')), 'cards');
    const a = new FileApprovalCardStore(dir);
    const b = new FileApprovalCardStore(dir);
    const card = a.open({ pane: 'pa1', title: 'Run: x', kind: 'bash', ttlMs: 60_000 });
    const first = a.answer({ approvalId: card.approvalId, approved: true, surface: 'desktop', by: 'desktop:op-proxy' });
    const second = b.answer({ approvalId: card.approvalId, approved: false, surface: 'telegram', by: 'telegram:7' });
    expect(first.accepted).toBe(true);
    expect(second.accepted ? null : second.record?.surface).toBe('desktop');
    expect(JSON.parse(readFileSync(join(dir, `${card.approvalId}.answer.json`), 'utf8')).approved).toBe(true);
    expect(require('node:fs').readdirSync(dir).filter((name: string) => name.endsWith('.tmp'))).toEqual([]);
  });

  test('an answer that lands while the Telegram post is in flight still closes the message once it is sent', async () => {
    const w = world();
    const tg = fakeBot();
    let release: (() => void) | undefined;
    const slowSend = tg.bot.sendInlineKeyboard;
    tg.bot.sendInlineKeyboard = async (...args: Parameters<typeof slowSend>) => { await new Promise<void>((resolve) => { release = resolve; }); return slowSend(...args); };
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now });
    const card = w.store.open({ pane: 'pa1', title: 'Run: x', kind: 'bash', ttlMs: 60_000 });
    const posting = relay.cardOpened(card);
    w.store.answer({ approvalId: card.approvalId, approved: true, surface: 'desktop', by: 'desktop:op-proxy' });
    await relay.cardSettled(card.approvalId);
    release?.();
    await posting;
    expect(tg.edits).toEqual([{ messageId: 701, text: 'Approved on the desktop' }]);
    expect(tg.cleared).toEqual([701]);
    relay.stop();
  });

  test('the production watcher posts a new card and closes it after a desktop answer (no direct relay calls)', async () => {
    const w = world();
    const fs = require('node:fs') as typeof import('node:fs');
    fs.mkdirSync(join(w.dir, 'cards'), { recursive: true });
    const dir = fs.realpathSync(join(w.dir, 'cards'));   // FSEvents reports on the real path (/var → /private/var)
    const tg = fakeBot();
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, dir, now: w.time.now });
    const card = w.store.open({ pane: 'pa1', seat: 'SEAT-A1', title: 'Run: y', kind: 'bash', ttlMs: 60_000 });
    for (let i = 0; i < 250 && tg.posts.length === 0; i += 1) await tick(20);   // 출처: up to 5 s for an FS event under load
    expect(tg.posts.map((post) => post.text)).toEqual(['SEAT-A1 asks for approval\nRun: y']);
    await w.route.answer({ pane: 'pa1', approvalId: card.approvalId, decision: 'reject' }, 'op-proxy');
    for (let i = 0; i < 250 && tg.cleared.length === 0; i += 1) await tick(20);   // 출처: up to 5 s for an FS event under load
    expect(tg.edits).toEqual([{ messageId: 701, text: 'Rejected on the desktop' }]);
    relay.stop();
  }, 15_000);   // 출처: two 5 s FS-event waits + margin

  test('the waiting time ends with no tap and no answer anywhere: the phone message says so by itself, once', async () => {
    const w = world(), tg = fakeBot(), timers: { ms: number; run: () => void; off: boolean }[] = [];
    const after = (ms: number, run: () => void) => { const timer = { ms, run, off: false }; timers.push(timer); return () => { timer.off = true; }; };
    const relay = createTelegramCardRelay({ bot: tg.bot, chatId: OWNER_CHAT, store: w.store, now: w.time.now, after });
    const card = w.store.open({ pane: 'pa1', title: 'Run: y', kind: 'bash', ttlMs: 60_000 });
    const answered = w.store.open({ pane: 'pa2', title: 'Run: z', kind: 'bash', ttlMs: 60_000 });
    await relay.cardOpened(card); await relay.cardOpened(answered);
    expect(timers.map(timer => timer.ms)).toEqual([60_000, 60_000]);
    w.store.answer({ approvalId: answered.approvalId, approved: true, surface: 'desktop', by: 'desktop:op-proxy' });
    await relay.cardSettled(answered.approvalId);
    expect(timers.map(timer => timer.off)).toEqual([false, true]);
    w.time.advance(59_999); timers[0]!.run(); await tick(5);
    expect(tg.edits).toEqual([{ messageId: 702, text: 'Approved on the desktop' }]);   // a timer that rings early waits for the rest
    expect(timers[2]!.ms).toBe(1);
    w.time.advance(1); timers[2]!.run(); await tick(5);
    w.store.close(card.approvalId, 'tui:prompt-ended'); await relay.cardSettled(card.approvalId);
    expect(tg.edits.slice(1)).toEqual([{ messageId: 701, text: 'Expired — the waiting time is over' }]);
    expect(tg.cleared).toEqual([702, 701]);
    relay.stop();
  });
});
