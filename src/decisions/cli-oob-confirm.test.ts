// CROWN-DECISION-CLI-OOB-CONFIRM — scenes: CLI 개시 → 대표 텔레그램 확인 카드 YES(두 번) → via cli+telegram 기록 · nonce 재사용 거부 ·
// 만료 · 다른 채팅 거부 · NO · 위조 payload · 일괄 · ssh Touch ID 거부 · 다시 보내기 · 옛 CLI 거부 그대로.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as cardStatus from './card-status.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { DecisionLedger, type RaiseInput } from './decision-ledger.js';
import { DecisionCardService, readCardStatus, requestResend, type CardRef, type CardTransport, type CardView } from './decision-cards.js';
import { applyCliConfirm, buildCliConfirmRaise, checkCliConfirmItems, CLI_CONFIRM_POLICY_FILE, loadCliConfirmPolicy, parseCliConfirmItems, parseCliConfirmPolicy, type CliConfirmPolicy } from './cli-oob-confirm.js';
import { touchIdRefusal } from './cli-touch-id.js';
import { HUMAN_DECIDE_REFUSED, registerDecisionsCommands } from '../cli/decisions-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const OWNER = '111';
const POLICY: CliConfirmPolicy = loadCliConfirmPolicy();

function world(realClock = false, postDecisionNotice?: () => number) {
  let t = Date.parse('2026-12-12T00:00:00Z');
  const now = () => (realClock ? new Date(Date.now() + (t - Date.parse('2026-12-12T00:00:00Z'))) : new Date(t));
  const dir = mkdtempSync(join(tmpdir(), 'cli-oob-')); dirs.push(dir);
  const ledger = new DecisionLedger({ stateDir: dir, now, resolveVersion: () => ({ released: '0.4.12', dev: '0.4.13-dev.0' }) as never, ...(postDecisionNotice ? { postDecisionNotice } : {}) });
  const transport = new (class implements CardTransport {
    platform = 'telegram' as const;
    sent: Array<{ chat: string; view: CardView }> = [];
    async ownerChats() { return [OWNER]; }
    async send(chat: string, view: CardView): Promise<CardRef | null> { this.sent.push({ chat, view }); return { chat, message: String(this.sent.length) }; }
    async edit() { /* recorded elsewhere */ }
    async notify() { /* none */ }
  })();
  const service = new DecisionCardService({ transport, ownerIds: [OWNER], ledger, now, signer: null });
  const raise = (over: Partial<RaiseInput> = {}) => ledger.raise({
    title: '보안 경로 서명', category: 'security', scqa: { s: '서명이 필요하다.', c: '대표만 정한다.' },
    options: [{ key: 'a', label: '예', consequence: '진행' }, { key: 'b', label: '아니오', consequence: '멈춤' }],
    recommendation: { option: 'a', why: '권고' }, raisedBy: { agent: 'OP' }, ...over,
  });
  const confirmCard = (items: Array<{ id: string; choice: string }>) => {
    const entries = checkCliConfirmItems(items, (x) => ledger.show(x), POLICY);
    return ledger.raise(buildCliConfirmRaise(items, entries, { agent: 'OP', host: 'mshq', ssh: false, tty: true, now: now(), req: 'abcdef012345' }, POLICY).input);
  };
  /** Buttons of the newest message for a card (data strings). */
  const buttons = (id: string): string[] => transport.sent.filter(s => s.view.text.includes(id)).at(-1)!.view.buttons.flat().map(b => b.data);
  return { dir, ledger, service, transport, raise, confirmCard, buttons, advance: (ms: number) => { t += ms; } };
}

describe('CLI start ⊕ out-of-band Telegram confirmation', () => {
  test('YES (two-step) in the owner private chat records every listed decision via cli+telegram · batch of two', async () => {
    const w = world();
    const d1 = w.raise(); const d2 = w.raise({ title: '두 번째' });
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }, { id: d2.id, choice: 'b' }]);
    await w.service.tick();
    const yes = w.buttons(card.id).find(b => /:a:n/.test(b))!;
    const first = await w.service.tap(OWNER, yes, { chatId: OWNER });
    expect(first.kind).toBe('confirm');
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    const done = await w.service.tap(OWNER, ok, { chatId: OWNER });
    expect(done.kind).toBe('decided');
    for (const [id, choice] of [[d1.id, 'a'], [d2.id, 'b']] as const) {
      const e = w.ledger.show(id);
      expect(e.status).toBe('decided');
      expect(e.choice).toBe(choice);
      expect(e.decidedBy).toEqual({ kind: 'human', via: 'cli+telegram', platformUserId: OWNER });
    }
  });

  test('a replayed (stale-nonce) callback is refused', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]);
    await w.service.tick();
    const yes = w.buttons(card.id).find(b => /:a:n/.test(b))!;
    expect((await w.service.tap(OWNER, yes, { chatId: OWNER })).kind).toBe('confirm');
    // The nonce of an accepted tap is consumed — the same callback again is a replay.
    const info = w.buttons(card.id).find(b => /:info:n/.test(b))!;
    expect((await w.service.tap(OWNER, info, { chatId: OWNER })).kind).toBe('info');
    expect(await w.service.tap(OWNER, info, { chatId: OWNER })).toEqual({ kind: 'refused', reason: 'stale' });
    expect(await w.service.tap(OWNER, `dec:${card.id}:a:ok:n00000000`, { chatId: OWNER })).toEqual({ kind: 'refused', reason: 'stale' });
    expect(w.ledger.show(d1.id).status).toBe('open');
  });

  test('a tap from another chat (a group) or another user is refused', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]);
    await w.service.tick();
    const yes = w.buttons(card.id).find(b => /:a:n/.test(b))!;
    expect(await w.service.tap(OWNER, yes, { chatId: '-100500' })).toEqual({ kind: 'refused', reason: 'private-chat-only' });
    expect((await w.service.tap('999', yes, { chatId: '999' })).kind).toBe('refused');
    expect(w.ledger.show(d1.id).status).toBe('open');
  });

  test('expired: a YES after the deadline records nothing · the tick withdraws the card', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]);
    await w.service.tick();
    const yes = w.buttons(card.id).find(b => /:a:n/.test(b))!;
    const first = await w.service.tap(OWNER, yes, { chatId: OWNER });
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    w.advance(11 * 60_000);
    expect((await w.service.tap(OWNER, ok, { chatId: OWNER })).kind).toBe('closed');
    expect(w.ledger.show(d1.id).status).toBe('open');
    expect(w.ledger.show(card.id).status).toBe('withdrawn');
    const w2 = world();
    const e2 = w2.raise();
    const c2 = w2.confirmCard([{ id: e2.id, choice: 'a' }]);
    await w2.service.tick();
    w2.advance(11 * 60_000);
    await w2.service.tick();
    expect(w2.ledger.show(c2.id).status).toBe('withdrawn');
  });

  test('NO records nothing', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]);
    await w.service.tick();
    const no = w.buttons(card.id).find(b => /:b:n/.test(b))!;
    const first = await w.service.tap(OWNER, no, { chatId: OWNER });
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    expect((await w.service.tap(OWNER, ok, { chatId: OWNER })).kind).toBe('decided');
    expect(w.ledger.show(card.id).choice).toBe('b');
    expect(w.ledger.show(d1.id).status).toBe('open');
  });

  test('a forged payload (body shows one decision, payload names another) records nothing', async () => {
    const w = world();
    const shown = w.raise({ title: '보이는 것' }); const hidden = w.raise({ title: '숨긴 것' });
    const entries = checkCliConfirmItems([{ id: shown.id, choice: 'a' }], (x) => w.ledger.show(x), POLICY);
    const { input } = buildCliConfirmRaise([{ id: shown.id, choice: 'a' }], entries, { agent: 'x', host: 'h', ssh: false, tty: true, now: new Date('2026-12-12T00:00:00Z'), req: 'abcdef012345' }, POLICY);
    const card = w.ledger.raise({ ...input, pendingQuestion: input.pendingQuestion!.replace(`"id":"${shown.id}"`, `"id":"${hidden.id}"`) });
    await w.service.tick();
    const first = await w.service.tap(OWNER, w.buttons(card.id).find(b => /:a:n/.test(b))!, { chatId: OWNER });
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    const out = await w.service.tap(OWNER, ok, { chatId: OWNER });
    expect(out.kind === 'decided' && out.toast).toContain('payload-mismatch');
    expect(w.ledger.show(shown.id).status).toBe('open');
    expect(w.ledger.show(hidden.id).status).toBe('open');
  });

  test('the request is refused up front: closed · duplicate · a confirm card · over the limit · bad batch line', () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]);
    expect(() => checkCliConfirmItems([{ id: d1.id, choice: 'a' }, { id: d1.id, choice: 'b' }], (x) => w.ledger.show(x), POLICY)).toThrow('twice');
    expect(() => checkCliConfirmItems([{ id: card.id, choice: 'a' }], (x) => w.ledger.show(x), POLICY)).toThrow('confirm card');
    expect(() => checkCliConfirmItems([{ id: d1.id, choice: 'z' }], (x) => w.ledger.show(x), POLICY)).toThrow('option not found');
    expect(() => checkCliConfirmItems([{ id: d1.id, choice: 'a' }], (x) => w.ledger.show(x), { maxItems: 0 })).toThrow('too many');
    expect(parseCliConfirmItems('# 묶음\nD-20261211-07=a\nD-20261211-11 b\n')).toEqual([{ id: 'D-20261211-07', choice: 'a' }, { id: 'D-20261211-11', choice: 'b' }]);
    expect(() => parseCliConfirmItems('D-1=a')).toThrow('invalid batch line');
  });

  test('Touch ID path: refused over ssh · without a TTY · when the policy is off · off macOS', () => {
    const ok = { env: {}, stdinTty: true, stdoutTty: true, platform: 'darwin', enabled: true };
    expect(touchIdRefusal(ok)).toBeNull();
    expect(touchIdRefusal({ ...ok, env: { SSH_CONNECTION: '1.2.3.4 22 5.6.7.8 22' } })).toContain('ssh');
    expect(touchIdRefusal({ ...ok, env: { SSH_TTY: '/dev/ttys001' } })).toContain('ssh');
    expect(touchIdRefusal({ ...ok, stdinTty: false })).toContain('TTY');
    expect(touchIdRefusal({ ...ok, enabled: false })).toContain('정책');
    expect(touchIdRefusal({ ...ok, platform: 'linux' })).toContain('macOS');
  });

  test('the shipped policy parses · a missing key is an error', () => {
    expect(loadCliConfirmPolicy(CLI_CONFIRM_POLICY_FILE).touchId.enabled).toBe(false);
    expect(() => parseCliConfirmPolicy(readFileSync(CLI_CONFIRM_POLICY_FILE, 'utf8').replace(/^expire_min:.*$/m, ''))).toThrow('expire_min');
  });

  test('resend: the bot sends the card again with a fresh nonce · the old buttons stop working', async () => {
    const w = world();
    const d1 = w.raise({ refs: ['card:v2'] });
    await w.service.tick();
    const old = w.buttons(d1.id).find(b => /:info:n/.test(b))!;
    requestResend(join(w.ledger.path, '..'), 'telegram', [d1.id]);
    const before = w.transport.sent.length;
    await w.service.tick();
    expect(w.transport.sent.length).toBe(before + 1);
    expect(await w.service.tap(OWNER, old, { chatId: OWNER })).toEqual({ kind: 'refused', reason: 'stale' });
    expect((await w.service.tap(OWNER, w.buttons(d1.id).find(b => /:info:n/.test(b))!, { chatId: OWNER })).kind).toBe('info');
    await w.service.tick();
    expect(w.transport.sent.length).toBe(before + 1); // consumed once
  });

  test('old CLI path unchanged: decide without --human or --auto is refused · --also needs --human', async () => {
    const w = world();
    const d1 = w.raise();
    const program = new Command().exitOverride();
    registerDecisionsCommands(program, { stateDir: join(w.ledger.path, '..', '..'), resolveVersion: () => ({ released: null, dev: null }) as never });
    await expect(program.parseAsync(['node', 'x', 'decisions', 'decide', d1.id, 'a'])).rejects.toThrow(HUMAN_DECIDE_REFUSED);
    await expect(program.parseAsync(['node', 'x', 'decisions', 'decide', d1.id, 'a', '--also', `${d1.id}=b`])).rejects.toThrow('require --human');
    expect(w.ledger.show(d1.id).status).toBe('open');
  });

  test('end to end: the real `decide --human --also` CLI waits · two owner taps · CLI reports both recorded (exit 0)', async () => {
    const w = world(true);
    const d1 = w.raise(); const d2 = w.raise({ title: '두 번째' });
    await w.service.tick(); // baseline
    const lines: string[] = [];
    const program = new Command().exitOverride();
    registerDecisionsCommands(program, { stateDir: w.dir, resolveVersion: () => ({ released: null, dev: null }) as never }, { log: (l: string) => lines.push(l) });
    process.exitCode = 0;
    const run = program.parseAsync(['node', 'x', 'decisions', 'decide', d1.id, 'a', '--human', '--also', `${d2.id}=b`, '--agent', 'OP']);
    let card = '';
    for (let i = 0; i < 50 && !card; i++) { await Bun.sleep(50); card = w.ledger.list({ status: 'open' }).find(e => e.title.startsWith('CLI 결정 확인'))?.id ?? ''; }
    expect(card).not.toBe('');
    await w.service.tick();
    const first = await w.service.tap(OWNER, w.buttons(card).find(b => /:a:n/.test(b))!, { chatId: OWNER });
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    expect((await w.service.tap(OWNER, ok, { chatId: OWNER })).kind).toBe('decided');
    await run;
    expect(process.exitCode ?? 0).toBe(0);
    const out = lines.join('\n');
    expect(out).toContain(`확인 카드 ${card}: YES`);
    expect(out).toContain(`✓ ${d1.id} → decided A (cli+telegram)`);
    expect(out).toContain(`✓ ${d2.id} → decided B (cli+telegram)`);
    expect(w.ledger.show(d2.id).decidedBy).toEqual({ kind: 'human', via: 'cli+telegram', platformUserId: OWNER });
  }, 20_000);

  test('a confirm card is never signed on another platform (Discord tap refused · targets stay open)', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]).id;
    const discord = new DecisionCardService({ transport: { platform: 'discord', ownerChats: async () => [OWNER], send: (c: string, v: CardView) => w.transport.send(c, v), edit: async () => undefined, notify: async () => undefined }, ownerIds: [OWNER], ledger: w.ledger, now: () => new Date('2026-12-12T00:00:00Z'), signer: null, statePath: join(w.dir, 'decisions', 'cards-discord.json') });
    await discord.tick();
    const sent = w.transport.sent.filter(s => s.view.text.includes(card)).at(-1)!.view.buttons.flat().map(b => b.data);
    const first = await discord.tap(OWNER, sent.find(b => /:a:n/.test(b))!, { chatId: OWNER });
    const ok = first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '';
    expect((await discord.tap(OWNER, ok, { chatId: OWNER })).kind).toBe('refused');
    expect(w.ledger.show(card).status).toBe('open');
    expect(w.ledger.show(d1.id).status).toBe('open');
  });

  test('recorded but the answer/seat notice failed → reported as a follow-up with its retry command', () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]).id;
    const decided = { ...w.ledger.show(card), status: 'decided' as const, choice: 'a', decidedAt: '2026-12-12T00:01:00Z', decidedBy: { kind: 'human' as const, via: 'telegram' as const, platformUserId: OWNER } };
    const ledger = { show: (id: string) => w.ledger.show(id), decideWithDelivery: () => ({ entry: w.ledger.show(d1.id), delivery: { ok: false, questionId: 'q', reason: 'x' }, notice: { status: 'failed', seat: 'OP', reason: 'y' } }) };
    const out = applyCliConfirm(ledger as never, decided, OWNER);
    expect(out.results[0]!.warn).toContain(`retry-answer ${d1.id}`);
    expect(out.results[0]!.warn).toContain(`retry-notify ${d1.id}`);
  });

  test('crash after the YES, before applying: the next tick finishes it once (marker · no second write)', async () => {
    const w = world();
    const d1 = w.raise();
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]).id;
    w.advance(60_000);
    w.ledger.decide(card, 'a', { kind: 'human', via: 'telegram', platformUserId: OWNER });
    await w.service.tick();
    expect(w.ledger.show(d1.id).decidedBy).toEqual({ kind: 'human', via: 'cli+telegram', platformUserId: OWNER });
    const marks = () => (readCardStatus(w.dir).get(card) ?? []).filter(l => l.startsWith('🧾'));
    expect(marks()).toEqual(['🧾 CLI 적용 1/1건']);
    await w.service.tick();
    expect(marks().length).toBe(1);
  });

  test('resend of a plain (non-v2) card also mints a nonce: the old nonce-less buttons stop working', async () => {
    const w = world();
    const d1 = w.raise({ category: 'scope' });
    await w.service.tick();
    const old = w.buttons(d1.id).find(b => b.endsWith(':memo'))!;
    expect(old).toBe(`dec:${d1.id}:memo`);
    requestResend(join(w.ledger.path, '..'), 'telegram', [d1.id]);
    await w.service.tick();
    expect(await w.service.tap(OWNER, old, { chatId: OWNER })).toEqual({ kind: 'refused', reason: 'stale' });
  });

  test('resend that fails to send stays requested for the next tick', async () => {
    const w = world();
    const d1 = w.raise({ refs: ['card:v2'] });
    await w.service.tick();
    requestResend(join(w.ledger.path, '..'), 'telegram', [d1.id]);
    const send = w.transport.send.bind(w.transport);
    w.transport.send = async () => null;
    await w.service.tick();
    w.transport.send = send;
    const before = w.transport.sent.length;
    await w.service.tick();
    expect(w.transport.sent.length).toBe(before + 1);
  });

  test('end to end: recorded but the seat notice failed → that item is ✗ with its retry command · exit 3 · marker written last', async () => {
    const w = world(true, () => { throw new Error('우편 실패'); });
    const d1 = w.raise({ raisedBy: { agent: 'OP', track: 'OP' } });
    await w.service.tick();
    const lines: string[] = [];
    const program = new Command().exitOverride();
    registerDecisionsCommands(program, { stateDir: w.dir, resolveVersion: () => ({ released: null, dev: null }) as never }, { log: (l: string) => lines.push(l) });
    process.exitCode = 0;
    const run = program.parseAsync(['node', 'x', 'decisions', 'decide', d1.id, 'a', '--human', '--agent', 'OP']);
    let card = '';
    for (let i = 0; i < 50 && !card; i++) { await Bun.sleep(50); card = w.ledger.list({ status: 'open' }).find(e => e.title.startsWith('CLI 결정 확인'))?.id ?? ''; }
    await w.service.tick();
    const first = await w.service.tap(OWNER, w.buttons(card).find(b => /:a:n/.test(b))!, { chatId: OWNER });
    await w.service.tap(OWNER, first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '', { chatId: OWNER });
    await run;
    expect(process.exitCode).toBe(3);
    process.exitCode = 0;
    const out = lines.join('\n');
    expect(out).toContain(`✗ ${d1.id} → decided A (cli+telegram)`);
    expect(out).toContain(`retry-notify ${d1.id}`);
    const status = readCardStatus(w.dir).get(card)!;
    expect(status.at(-1)!.startsWith('🧾 CLI 적용')).toBe(true);
    expect(status.slice(0, -1).some(l => l.startsWith(`✗ ${d1.id} `))).toBe(true);
  }, 20_000);

  test('forced read between the writes: a reader at any moment sees the marker only after every failure line', async () => {
    const w = world(false, () => { throw new Error('우편 실패'); });
    const d1 = w.raise({ raisedBy: { agent: 'OP', track: 'OP' } });
    const card = w.confirmCard([{ id: d1.id, choice: 'a' }]).id;
    await w.service.tick();
    const real = cardStatus.appendCardStatus;
    const seenAtEachWrite: string[][] = [];
    const spy = spyOn(cardStatus, 'appendCardStatus').mockImplementation(((root: string, id: string, line: string, now?: Date) => {
      real(root, id, line, now);
      seenAtEachWrite.push([...(cardStatus.readCardStatus(w.dir).get(card) ?? [])]); // what a waiting CLI would read right now
    }) as never);
    try {
      const first = await w.service.tap(OWNER, w.buttons(card).find(b => /:a:n/.test(b))!, { chatId: OWNER });
      await w.service.tap(OWNER, first.kind === 'confirm' ? first.view.buttons[0]![0]!.data : '', { chatId: OWNER });
    } finally { spy.mockRestore(); }
    expect(seenAtEachWrite.length).toBeGreaterThanOrEqual(2);
    for (const view of seenAtEachWrite) {
      if (view.some(l => l.startsWith('🧾'))) expect(view.some(l => l.startsWith(`✗ ${d1.id} `))).toBe(true);
    }
    expect(seenAtEachWrite[0]!.some(l => l.startsWith('🧾'))).toBe(false);
  });
});
