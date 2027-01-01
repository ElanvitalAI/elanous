import { expect, test } from 'bun:test';
import { liveRoleLlmDeps } from '../../loop-agent/role-llm.js';
import type { AcpHandTurnOpts } from '../../acp/acp-hand-runner.js';
import { readVerdict } from './reader.js';
import { estateOf } from './next-captain.js';
import { hqReader } from './carry-live.js';
import type { ReaderOutside } from './ask-reader.js';
import { lookedAt, lookScript, type CarryBook } from './carry.js';
import { READER_BUSY, readerAnswer, readerRules, readerTurn, rememberReaderQuestions, takeSlot, writeReaderQuestion, type ReaderQuestion } from './ask-reader.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the live text client receives one redacted user turn without continuation or tools', async () => {
  const secret = 'sk-proj-' + 'a'.repeat(32), provider = {};
  let calls = 0;
  const reply = await readerTurn({ stream: async (messages: Array<{ role: 'system' | 'user'; content: string }>, opts: Record<string, unknown>) => {
    calls++;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('user');
    expect(messages[0]?.content).not.toContain(secret);
    expect(opts).toMatchObject({ provider, model: 'model', maxTokensExplicit: true });
    expect(opts.tools).toBeUndefined();
    return 'answer';
  } }, provider, 'model', `review ${secret}`);
  expect([calls, reply]).toEqual([1, 'answer']);
});

test('the real Claude text path denies even read tools for a grid question', async () => {
  const deps = liveRoleLlmDeps({
    spec: async () => ({ id: 'fake', label: 'Fake', command: 'fake', args: [], npmPackage: 'fake', npmVersion: '1' }),
    runTurn: async (opts: AcpHandTurnOpts) => {
      expect(opts.permission?.({ title: 'read', kind: 'read' })).toMatchObject({ decision: 'deny' });
      expect(opts.permission?.({ title: 'fetch', kind: 'fetch' })).toMatchObject({ decision: 'deny' });
      expect(opts.permission?.({ kind: 'read' } as never)).toMatchObject({ decision: 'deny' });
      expect(opts.permission?.({ kind: 'fetch' } as never)).toMatchObject({ decision: 'deny' });
      return { ok: true, pickedModel: 'model', text: 'answer', allowed: 0, denied: 0, durationMs: 0 };
    },
  });
  expect(await readerTurn(deps, deps.provider('claude', 'model'), 'model', 'question')).toBe('answer');
});

test('a bounded, redacted question is named by its piece and commit and is not overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-question-'));
  const q = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [{ id: 'D1', by: 'not seen' }], text: 'review this change' };
  expect(writeReaderQuestion(dir, q)).toBeNull();
  expect(writeReaderQuestion(dir, { ...q, text: 'different text' })).toBeNull();
  const saved = JSON.parse(readFileSync(join(dir, 'ask', `${q.envelope}-${q.head}.json`), 'utf8')) as typeof q;
  expect(saved).toEqual(q);
  const secret = 'sk-proj-' + 'a'.repeat(32), next = { ...q, head: 'd'.repeat(40), text: secret, open: [{ id: 'D1', by: secret }] };
  expect(writeReaderQuestion(dir, next)).toBeNull();
  expect(readFileSync(join(dir, 'ask', `${next.envelope}-${next.head}.json`), 'utf8')).not.toContain(secret);
  // source: #61692
  expect(writeReaderQuestion(dir, { ...q, head: 'c'.repeat(40), text: 'x'.repeat(100001) })).toContain('longer');
  expect(writeReaderQuestion(dir, { ...q, envelope: '../escape' })).toContain('not valid');
});

test('HQ remembers only the current kept question, once', () => {
  const q: ReaderQuestion = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [{ id: 'D1', by: 'not seen' }], text: 'review' };
  const book: { questions?: Record<string, ReaderQuestion>; kept?: Record<string, string[]> } = {};
  expect(rememberReaderQuestions(book, [q], () => q.head)).toBe(false);
  book.kept = { [q.envelope]: [q.head] };
  expect(rememberReaderQuestions(book, [q], () => 'c'.repeat(40))).toBe(false);
  expect(rememberReaderQuestions(book, [q], () => q.head)).toBe(true);
  expect(rememberReaderQuestions(book, [q], () => q.head)).toBe(false);
  expect(Object.keys(book.questions ?? {})).toEqual([`${q.envelope}-${q.head}`]);
});

test('the next captain receives only questions for the current kept commit', () => {
  const q: ReaderQuestion = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [{ id: 'D1', by: 'not seen' }], text: 'review' };
  const newer = { ...q, head: 'c'.repeat(40) };
  const book = { turn: 1, chunk: { base: 'd'.repeat(40), envelopes: [] }, rows: [{ settled: 'said', envelope: q.envelope, head: newer.head }], kept: { [q.envelope]: [q.head, newer.head] }, questions: { old: q, new: newer }, running: {}, seats: [] } as unknown as CarryBook;
  expect(estateOf(book).questions).toEqual([newer]);
  book.kept = { [q.envelope]: [q.head] };
  expect(estateOf(book).questions).toEqual([]);
});

test('a reader is an ordered, measured subscription and a notes-only maker is never asked', async () => {
  // Each case goes through the port HQ really uses; the answer is the maker that was asked.
  type Room = { maker: string; windows: (number | null)[]; billing?: string; cooling?: boolean };
  const room = (maker: string, windows: (number | null)[], extra: Partial<Room> = {}): Room => ({ maker, windows, ...extra });
  const asked = async (makers: string[], rooms: Room[]): Promise<string | null> => {
    const now = Date.now(), candidates = rooms.map(r => ({ id: r.maker, provider: r.maker, billing: r.billing ?? 'subscription', accounts: [], model: 'sim', signin: null }));
    let maker: string | null = null;
    const outside = { now, facts: { usage: rooms.flatMap(r => r.windows.map(usedPercent => ({ provider: r.maker, account: 'default', status: usedPercent === null ? 'unknown' : 'ok', usedPercent, observedAtMs: now }))), pace: {} },
      door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => candidates, ask: ({ candidates: [c] }: { candidates: typeof candidates }) => rooms.find(r => r.maker === c!.provider)!.cooling ? { ok: false } : { ok: true, ...c } },
      run: async (choice: { provider: string }) => { maker = choice.provider; return { state: 'done', summary: '', answeredBy: [] }; } } as unknown as ReaderOutside;
    const start = hqReader(mkdtempSync(join(tmpdir(), 'grid-reader-order-')), outside)({ envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers, open: [], text: 'review' });
    if (start) await start();
    return maker;
  };
  const rooms = [room('agy', [100]), room('claude', [30, 79]), room('grok', [40]), room('zai', [20])];
  expect(await asked(['codex'], rooms)).toBe('claude');
  expect(await asked(['codex', 'claude'], rooms)).toBe('claude');
  expect(await asked(['codex'], [room('claude', [1, 80]), room('grok', [69, null]), room('zai', [10])])).toBeNull();
  expect(await asked(['codex'], [room('zai', [10])])).toBeNull();
  expect(await asked(['codex'], [room('claude', [10], { billing: 'credit' }), room('grok', [10], { cooling: true })])).toBeNull();
  expect(await asked(['?'], rooms)).toBeNull();
  expect(await asked(['zai'], [room('zai', [10])])).toBeNull();
});

test('HQ reads only questions it has no answer and no word about, so waiting ones do not hide a new one', () => {
  const home = mkdtempSync(join(tmpdir(), 'grid-look-')), ask = join(home, 'look', 'ask'), id = (n: number) => `${String(n).repeat(64)}-${'b'.repeat(40)}`;
  mkdirSync(ask, { recursive: true });
  for (const n of [1, 2, 3, 4]) writeFileSync(join(ask, `${id(n)}.json`), JSON.stringify({ envelope: String(n).repeat(64), head: 'b'.repeat(40), text: 'x'.repeat(39_000) }));
  for (const n of [1, 2, 3]) writeFileSync(join(ask, `${id(n)}.status.json`), JSON.stringify({ reason: READER_BUSY }));
  const stdout = execFileSync('sh', ['-c', lookScript('~/look')], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect(lookedAt({ status: 0, stdout })!.questions!.map(q => q.envelope[0])).toEqual(['4']);
});

test('HQ uses the measured default login even when another login exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reader-login-')), now = Date.now();
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null };
  const login = (account: string, usedPercent: number) => ({ provider: 'claude', account, login: account, observedAtMs: now, windows: [{ pool: 'all models', window: 'week', usedPercent, resetsAt: null }] });
  const outside = { now, facts: { usage: [], logins: [login('default', 20), login('other', 100)], pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: ({ candidates }: { candidates: Array<typeof candidate> }) => ({ ok: true, ...candidates[0] }) },
    run: async () => ({ state: 'done', summary: '', answeredBy: [] }) } as unknown as ReaderOutside;
  const q: ReaderQuestion = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [], text: 'review' };
  const start = hqReader(root, outside)(q); expect(start).not.toBeNull(); await start!();
});

test('HQ limits started reader questions across commits of one piece', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reader-tries-')), now = Date.now();
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null };
  const outside = { now, facts: { usage: [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: 20, observedAtMs: now }], pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: () => ({ ok: true, ...candidate }) },
    run: async () => ({ state: 'done', summary: '', reply: 'unsure', answeredBy: [{ provider: 'claude', model: 'sim' }] }) } as unknown as ReaderOutside;
  const book = {} as CarryBook, reader = hqReader(root, outside, book, () => {});
  const q: ReaderQuestion = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [{ id: 'D1', by: 'not seen' }], text: 'review' };
  for (let n = 0; n < readerRules()!.tries; n++) await reader({ ...q, head: String(n).repeat(40) })!();
  expect(book.readerTries?.[q.envelope]).toBe(readerRules()!.tries);
  expect(reader({ ...q, head: 'c'.repeat(40) })).toBeNull();
});

const open = [{ id: 'D1', by: 'not seen' }];
const answer = (provider: string, say: string) => ({ state: 'done', summary: '', sessionId: 'reader', reply: `GRID_READ piece\nD1 ${say} a reason\nGRID_END`, answeredBy: [{ provider, model: 'model' }] });
const company = (b: { provider: string }) => b.provider;

test('an answer must name the current piece and commit and the actual maker', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grid-answer-'));
  const q = { envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open, text: 'review' };
  expect(writeReaderQuestion(dir, q)).toBeNull();
  const file = join(dir, 'ask', `${q.envelope}-${q.head}.answer.json`);
  const end = { ...answer('claude', 'yes'), reply: `GRID_READ ${q.envelope}\nD1 yes shown\nGRID_END` };
  writeFileSync(file, JSON.stringify({ envelope: q.envelope, head: 'c'.repeat(40), end }));
  expect(readerAnswer(dir, q.envelope, q.head, open, q.makers, company, false, ['maker'])).toBeNull();
  writeFileSync(file, JSON.stringify({ envelope: q.envelope, head: q.head, end }));
  expect(readerAnswer(dir, q.envelope, q.head, open, q.makers, company, false, ['maker'])).toMatchObject({ verdict: 'agreed', reader: ['claude'], models: ['model'] });
  writeFileSync(file, JSON.stringify({ envelope: q.envelope, head: q.head, end: { ...end, answeredBy: [{ provider: 'codex', model: 'model' }] } }));
  expect(readerAnswer(dir, q.envelope, q.head, open, q.makers, company, false, ['maker'])?.verdict).toBe('agreed');
});

test('the actual notes-only answer counts for nothing, neither yes nor no, even when another maker was requested', () => {
  for (const maker of ['glm', 'zai']) {
    expect(readVerdict(answer(maker, 'yes'), 'piece', open, ['codex'], company, false, ['maker']).verdict).toBe('unread');
    expect(readVerdict(answer(maker, 'no'), 'piece', open, ['codex'], company, false, ['maker']).verdict).toBe('unread');   // it may not review, so it sends no piece back
  }
  expect(readVerdict(answer('claude', 'yes'), 'piece', open, ['codex'], company, false, ['maker']).verdict).toBe('agreed');
  expect(readVerdict(answer('claude', 'no'), 'piece', open, ['codex'], company, false, ['maker']).verdict).toBe('objected');
  expect(readVerdict(answer('claude', 'yes'), 'piece', open, ['codex', '?'], company, false, ['maker']).verdict).toBe('unread');
});

test('a reading place of a process that ended is free again, one of a living process is not', () => {
  const slot = join(mkdtempSync(join(tmpdir(), 'grid-slot-')), '0');
  expect(takeSlot(slot)).toBe(true);
  expect(takeSlot(slot)).toBe(false);
  const ended = spawnSync('true').pid!;
  writeFileSync(join(slot, 'pid'), String(ended));
  expect(takeSlot(slot)).toBe(true);
  expect(readFileSync(join(slot, 'pid'), 'utf8')).toBe(String(process.pid));
  rmSync(join(slot, 'pid'));
  expect(takeSlot(slot)).toBe(false);
  const old = new Date(Date.now() - 120_000); utimesSync(slot, old, old);
  expect(takeSlot(slot)).toBe(true);
});

test('reading is asked at the brain door as a review, and a fast week alone does not stop it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reader-role-')), now = Date.now(), roles: string[] = [];
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null };
  const outside = { now, facts: { usage: [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: 64, observedAtMs: now }], pace: { 'claude:default': { ratio: 5 } } },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: ({ role }: { role: string }) => { roles.push(role); return role === 'review' ? { ok: true, ...candidate } : { ok: false }; } },
    run: async () => ({ state: 'done', summary: '', answeredBy: [] }) } as unknown as ReaderOutside;
  const start = hqReader(root, outside)({ envelope: 'a'.repeat(64), head: 'b'.repeat(40), makers: ['codex'], open: [], text: 'review' });
  expect(start).not.toBeNull(); expect(roles).toEqual(['review']); await start!();
});
