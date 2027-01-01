import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { DecisionCardService, type CardTransport } from './decision-cards.js';
import { DecisionLedger, type RaiseInput } from './decision-ledger.js';
import { WEB_PUSH_URGENT_WINDOW_MS, DECISION_IN_CARD, webPushUrgency } from './web-push-decision-cards.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const start = new Date('2026-10-02T03:00:00Z');
const input = (overrides: Partial<RaiseInput> = {}): RaiseInput => ({
  title: '사이트 히어로 문구', category: 'scope', scqa: { s: '상황', c: '문제' },
  options: [{ key: 'a', label: '옵션 비공개 A', consequence: '결과 A' }, { key: 'b', label: '옵션 비공개 B', consequence: '결과 B' }],
  recommendation: { option: 'a', why: '권고 이유' }, raisedBy: { agent: 'OP' }, ...overrides,
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'webpush-dec-')); dirs.push(dir);
  const payloads: { tag: string }[] = [];
  const ledger = new DecisionLedger({ stateDir: dir, now: () => start, resolveVersion: () => ({ released: '0.2.8', dev: '0.2.9-dev.0' }) as never });
  // What a card says to a person is the door's (src/notices/decision-notices.ts); here only which decisions reach it, and how often.
  const transport: CardTransport = { platform: 'webpush', ownerChats: async () => ['notices'], edit: async () => undefined, notify: async () => undefined,
    send: async (_chat, view) => { const id = DECISION_IN_CARD.exec(view.text)![1]!; payloads.push({ tag: `decision-${id}` }); return { chat: 'notices', message: id }; } };
  return { ledger, transport, payloads, dir };
}

describe('AN1a web push decision cards', () => {
  test('webPushUrgency distinguishes no deadline, unreadable deadline, near deadline and irreversible category', () => {
    const f = fixture();
    const entry = f.ledger.raise(input());
    expect(webPushUrgency(entry, start)).toBe('not-urgent');
    expect(webPushUrgency({ ...entry, dueAt: 'not-a-date' }, start)).toBe('due-unreadable');
    expect(webPushUrgency({ ...entry, dueAt: '' }, start)).toBe('due-unreadable');
    expect(webPushUrgency({ ...entry, dueAt: new Date(start.getTime() + 3600_000).toISOString() }, start)).toBe('due-soon');
    expect(webPushUrgency({ ...entry, category: 'secret' }, start)).toBe('irreversible');
    expect(webPushUrgency({ ...entry, dueAt: start.toISOString() }, start)).toBe('due-soon');
    // DESKTOP-HITL-CARD: a delegated Elan ask earns the badge, not the phone; a first-class one rings as before.
    expect(webPushUrgency({ ...entry, dueAt: start.toISOString(), refs: ['tier:delegated'] }, start)).toBe('tier-quiet');
    expect(webPushUrgency({ ...entry, dueAt: start.toISOString(), refs: ['tier:first_class'] }, start)).toBe('due-soon');
    expect(WEB_PUSH_URGENT_WINDOW_MS).toBe(24 * 3600_000);
    expect(webPushUrgency({ ...entry, dueAt: new Date(start.getTime() + WEB_PUSH_URGENT_WINDOW_MS).toISOString() }, start)).toBe('due-soon');
    expect(webPushUrgency({ ...entry, dueAt: new Date(start.getTime() + WEB_PUSH_URGENT_WINDOW_MS + 1).toISOString() }, start)).toBe('not-urgent');
  });

  test('urgency-filtered push sends only irreversible and due-soon decisions', async () => {
    const f = fixture();
    let current = start;
    const service = new DecisionCardService({ transport: f.transport, ownerIds: [], ledger: f.ledger, now: () => current,
      sendFilter: (entry, now) => webPushUrgency(entry, now) !== 'not-urgent' });
    await service.tick();
    current = new Date(start.getTime() + 1000);
    const ordinary = f.ledger.raise(input({ title: '게시판 결정' }));
    const money = f.ledger.raise(input({ title: '지출 결정', category: 'money' }));
    const near = f.ledger.raise(input({ title: '임박한 결정', dueAt: new Date(current.getTime() + 3 * 3600_000).toISOString() }));
    expect((await service.tick()).sent).toBe(2);
    expect(f.payloads.map(payload => payload.tag).sort()).toEqual([`decision-${money.id}`, `decision-${near.id}`].sort());
    expect(f.payloads.some(payload => payload.tag === `decision-${ordinary.id}`)).toBe(false);
    const state = JSON.parse(readFileSync(join(f.dir, 'decisions', 'cards-webpush.json'), 'utf8')) as { cards: Record<string, unknown> };
    expect(state.cards[ordinary.id]).toBeUndefined();
  });

  test('deferred deadline is rechecked each tick and observed only once across restarts', async () => {
    const f = fixture();
    let current = start;
    const options = { transport: f.transport, ownerIds: [], ledger: f.ledger, now: () => current,
      sendFilter: (entry: ReturnType<DecisionLedger['raise']>, now: Date) => webPushUrgency(entry, now) !== 'not-urgent', deferredReason: webPushUrgency };
    const service = new DecisionCardService(options);
    const logs: unknown[][] = [];
    const spy = spyOn(debug, 'log').mockImplementation(((...args: unknown[]) => { logs.push(args); }) as typeof debug.log);
    try {
      await service.tick();
      current = new Date(start.getTime() + 1000);
      const e = f.ledger.raise(input({ dueAt: new Date(current.getTime() + 30 * 3600_000).toISOString() }));
      expect((await service.tick()).sent).toBe(0);
      expect(f.payloads).toHaveLength(0);
      const state = JSON.parse(readFileSync(join(f.dir, 'decisions', 'cards-webpush.json'), 'utf8')) as { cards: Record<string, unknown> };
      expect(state.cards[e.id]).toBeUndefined();
      await service.tick();
      await new DecisionCardService(options).tick();
      current = new Date(current.getTime() + 7 * 3600_000);
      expect((await new DecisionCardService(options).tick()).sent).toBe(1);
      expect(f.payloads.map(payload => payload.tag)).toEqual([`decision-${e.id}`]);
      expect(logs.filter(args => args[0] === 'decisions.webpush' && args[1] === 'push-deferred' && (args[2] as { id?: string }).id === e.id)).toEqual([
        ['decisions.webpush', 'push-deferred', { id: e.id, urgency: 'not-urgent' }],
      ]);
    } finally { spy.mockRestore(); }
  });

  test('unreadable due date fails open without crashing the push payload', async () => {
    const f = fixture();
    let current = start;
    const service = new DecisionCardService({ transport: f.transport, ownerIds: [], ledger: f.ledger, now: () => current,
      sendFilter: (entry, now) => webPushUrgency(entry, now) !== 'not-urgent' });
    await service.tick();
    current = new Date(start.getTime() + 1000);
    const e = f.ledger.raise(input());
    const list = f.ledger.list.bind(f.ledger);
    const listSpy = spyOn(f.ledger, 'list').mockImplementation((filters) => list(filters).map(entry => entry.id === e.id ? { ...entry, dueAt: 'not-a-date' } : entry));
    try {
      expect((await service.tick()).sent).toBe(1);
      expect(f.payloads).toEqual([{ tag: `decision-${e.id}` }]);
    } finally { listSpy.mockRestore(); }
  });
});
