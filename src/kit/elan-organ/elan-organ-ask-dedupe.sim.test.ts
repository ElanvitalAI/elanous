// ELAN-ORGAN-ASK-DEDUPE — an organ asks the person once per question; its parts join that one ask (ask-desk.ts). Literal expectations.
//   SAME-CARD    3 parts reach the same declared card → 1 decision card · 3 answered · human.needed 1 · human.joined 2 · replied answered 3
//   TWO-CARDS    a different card is a different question → 2 decision cards
//   REFUSED      the decision path refuses the raise → every waiting part answers null (needsApproval as before) · one raise attempt
//   NO-PATH      no decision path in the world → null for every part · still one human.needed line
//   LATE-PART    a part that reaches an already-answered card takes the answer at once — no second ask
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAskDedupe } from '../../ux-sim/sim-world/elan/elan-organ-ask-dedupe.js';
import { createAskDesk, type AskDeskEvent, type OrganAskPort } from './ask-desk.js';

const card = (elan: string, text = 'booth area 36㎡ confirmed?') => ({ elan, template: 't', node: 'ask-scope', card: text });

test('SAME-CARD: three parts, one declared card → one decision card, the one answer reaches all three', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ask-same-'));
  try {
    const r = await runAskDedupe(root, () => 'booth area 36㎡ confirmed by the client?');
    expect(r.raised).toBe(1);
    expect(r.cards).toEqual(['booth area 36㎡ confirmed by the client?']);
    expect(r.answers).toEqual(['admin:approved', 'design:approved', 'mice:approved']);
    expect(r.types).toEqual(['human.needed', 'human.joined', 'human.joined', 'human.replied']);
    expect(r.answered).toEqual([3]);
    expect(r.touches).toBe(1);
    expect(r.dissolved).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('TWO-CARDS: a different card is its own question', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ask-two-'));
  try {
    const r = await runAskDedupe(root, (role) => (role === 'admin' ? 'budget cap 80M KRW?' : 'booth area 36㎡ confirmed by the client?'));
    expect(r.raised).toBe(2);
    expect(r.answers).toEqual(['admin:approved', 'design:approved', 'mice:approved']);
    expect(r.touches).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('REFUSED: a refused raise answers every waiting part null — raised once', async () => {
  let raises = 0; const events: AskDeskEvent[] = [];
  const port: OrganAskPort = { async raise() { raises += 1; return { refused: 'ledger locked' }; }, async answer() { return null; } };
  const desk = createAskDesk({ organ: 'o', run: 'o@1', port, sleep: async () => undefined, event: (e) => events.push(e) });
  const out = await Promise.all(['a', 'b', 'c'].map(e => desk.portFor({ role: e }).ask(card(e))));
  expect(out).toEqual([null, null, null]);
  expect(raises).toBe(1);
  expect(events.map(e => e.type)).toEqual(['human.joined', 'human.joined', 'human.refused']);
  expect(desk.touches()).toBe(0);
});

test('NO-PATH: no decision path → null for every part, one human.needed line', async () => {
  const events: AskDeskEvent[] = [];
  const desk = createAskDesk({ organ: 'o', run: 'o@1', port: null, sleep: async () => undefined, event: (e) => events.push(e) });
  const out = await Promise.all(['a', 'b'].map(e => desk.portFor({ role: e }).ask(card(e))));
  expect(out).toEqual([null, null]);
  expect(events.filter(e => e.type === 'human.needed').length).toBe(1);
});

test('LATE-PART: an answered card answers a later part at once — no second ask', async () => {
  let raises = 0; let answered = false;
  const port: OrganAskPort = { async raise() { raises += 1; return { id: 'D-1', options: [] }; }, async answer() { return answered ? { answer: 'rejected', by: 'human' } : null; } };
  const desk = createAskDesk({ organ: 'o', run: 'o@1', port, sleep: async () => { answered = true; }, event: () => undefined });
  expect(await desk.portFor({ role: 'admin' }).ask(card('elan-admin-1'))).toBe('rejected');
  expect(await desk.portFor({ role: 'admin' }).ask(card('elan-admin-2'))).toBe('rejected');
  expect(raises).toBe(1);
  expect(desk.asks().map(a => `${a.decision}:${a.askedBy.join('+')}:${a.joined}`)).toEqual(['D-1:elan-admin-1+elan-admin-2:1']);
});
