// MAIL-INFO-AUTO-CONSUME (0.4.3 P0 · 대표 12-01 16:2x) — information is consumed by its delivery receipt, only work requests owe
// an ack. Expectations are literals (rule 11): kinds, ids, counts and output lines are written out, never derived from the policy.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { MsgStore } from './msg-store.js';
import { postWaitRetry } from './msg-wait-contract.js';
import { registerMsgListCommand } from '../cli/msg-list-cli.js';
import { registerMsgConsumeCommand } from '../cli/msg-consume-cli.js';
import { mailAckRequired, parseMailConsume } from '../kit/mail-importance/consume.js';

const FIXED = new Date('2026-12-01T07:30:00.000Z');
const stores: MsgStore[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const open = (path = ':memory:') => { const store = new MsgStore(path, { now: () => FIXED }); stores.push(store); return store; };
const tmpPath = () => { const dir = mkdtempSync(join(tmpdir(), 'mail-consume-')); dirs.push(dir); return join(dir, 'messages.db'); };
const ackRow = (store: MsgStore, id: number, seat: string) =>
  (store.db.query('SELECT status FROM msg_message_acks WHERE message_id = ? AND recipient = ?').get(id, seat) as { status: string } | null)?.status ?? null;

// ── ① the transition table: kind × receipt → ack row (consumed) or still owed ───────────────────────────────────────
const TABLE: Array<{ kind: string | undefined; intent?: 'request' | 'info' | 'alert' | 'decision'; needsAck?: boolean; delivered: string | null; seen: string | null }> = [
  { kind: 'info', delivered: 'acked', seen: 'acked' },
  { kind: 'report', delivered: 'acked', seen: 'acked' },
  { kind: 'announce', delivered: 'acked', seen: 'acked' },
  { kind: 'bulletin', delivered: 'acked', seen: 'acked' },
  { kind: 'reminder', intent: 'request', needsAck: true, delivered: 'acked', seen: 'acked' },
  { kind: 'event', delivered: 'acked', seen: 'acked' },
  { kind: undefined, intent: 'info', delivered: null, seen: 'acked' },
  { kind: 'request', intent: 'request', needsAck: true, delivered: null, seen: 'acked' },
  { kind: 'question', delivered: null, seen: 'acked' },
  { kind: 'coord', intent: 'info', delivered: null, seen: 'acked' },
  { kind: undefined, intent: 'alert', delivered: null, seen: 'acked' },
  { kind: undefined, intent: 'decision', delivered: null, seen: 'acked' },
];

for (const row of TABLE) {
  test(`kind ${row.kind ?? '(none)'}/${row.intent ?? '-'}: delivered → ${row.delivered ?? 'owed'} · seen → ${row.seen}`, () => {
    const store = open();
    const a = store.post({ from: 'DSP', to: 'HAND-AGY-1', body: `a ${row.kind}`, ...(row.kind ? { kind: row.kind } : {}), ...(row.intent ? { intent: row.intent } : {}), ...(row.needsAck ? { needsAck: true } : {}) });
    const b = store.post({ from: 'DSP', to: 'HAND-AGY-1', body: `b ${row.kind}`, ...(row.kind ? { kind: row.kind } : {}), ...(row.intent ? { intent: row.intent } : {}), ...(row.needsAck ? { needsAck: true } : {}) });
    store.recordReceipt({ messageId: a.id, recipient: 'HAND-AGY-1', state: 'delivered', source: 'tui-queue' });
    store.recordReceipt({ messageId: b.id, recipient: 'HAND-AGY-1', state: 'seen', source: 'tui-queue' });
    expect(ackRow(store, a.id, 'HAND-AGY-1')).toBe(row.delivered);
    expect(ackRow(store, b.id, 'HAND-AGY-1')).toBe(row.seen);
  });
}

test('pure rule: request · question · coord owe an ack; info · report · bulletin · reminder do not; unknown kind falls back to needsAck/intent', () => {
  expect(mailAckRequired({ kind: 'request' })).toBe(true);
  expect(mailAckRequired({ kind: 'question' })).toBe(true);
  expect(mailAckRequired({ kind: 'coord', intent: 'info', needsAck: false })).toBe(true);
  expect(mailAckRequired({ kind: 'report', intent: 'info' })).toBe(false);
  expect(mailAckRequired({ kind: 'bulletin' })).toBe(false);
  expect(mailAckRequired({ kind: 'reminder', intent: 'request', needsAck: true })).toBe(false);
  expect(mailAckRequired({ kind: 'evidence', intent: 'info', needsAck: false })).toBe(false);
  expect(mailAckRequired({ kind: 'evidence', intent: 'info', needsAck: true })).toBe(true);
  expect(mailAckRequired({ kind: 'reply', intent: 'request' })).toBe(true);
});

test('policy YAML: the consume block replaces the lists · a missing block keeps the defaults', () => {
  const p = parseMailConsume('version: 1\nconsume:\n  ack_required_kinds: [request]\n  consume_on_delivery_kinds: [info, coord]\n  consume_states: [seen]\n');
  expect(p).toEqual({ ackRequiredKinds: ['request'], consumeOnDeliveryKinds: ['info', 'coord'], consumeStates: ['seen'] });
  expect(mailAckRequired({ kind: 'coord' }, p)).toBe(false);
  const d = parseMailConsume('version: 1\n');
  expect(d.ackRequiredKinds).toEqual(['request', 'question', 'ask', 'coord']);
  expect(d.consumeStates).toEqual(['delivered', 'seen']);
});

test('seat counter: info backlog 0 · request · coord counted', () => {
  const store = open();
  store.post({ from: 'ORCHESTRATOR', to: 'HAND-AGY-1', body: 'tick', kind: 'info' });
  store.post({ from: 'DSP', to: 'HAND-AGY-1', body: '[손 완료] PR #1', kind: 'report' });
  store.post({ from: 'TC', to: 'HAND-AGY-1', body: 'rebase #2', kind: 'request', intent: 'request', needsAck: true });
  store.post({ from: 'DSP', to: 'HAND-AGY-1', body: 'pull CELL-A', kind: 'coord', intent: 'decision', needsAck: true });
  store.post({ from: 'TC', to: 'HAND-AGY-1', body: '[⏳ reminder] #3', kind: 'reminder', intent: 'request', needsAck: true });
  store.post({ from: 'TC', to: 'HAND-AGY-1', body: 'plain words, no kind' });
  expect(store.unreadCount('HAND-AGY-1')).toBe(6);
  expect(store.actionableUnreadCount('HAND-AGY-1')).toBe(2);
  // boards (els ls badge · world lens): named information is not «미확인»; the kindless conversation still is
  expect(store.unconsumedUnreadCount('HAND-AGY-1')).toBe(3);
});

// ── ② eln msg list default = what the seat owes · --all shows consumed ──────────────────────────────────────────────
async function runList(path: string, ...args: string[]): Promise<{ stdout: string[]; stderr: string[] }> {
  const stdout: string[] = []; const stderr: string[] = [];
  const program = new Command();
  const msg = program.command('msg');
  registerMsgListCommand(msg, { openStore: () => new MsgStore(path, { now: () => FIXED }), cacheReads: false,
    out: { log: l => stdout.push(l), error: l => stderr.push(l) }, setExitCode: () => {} });
  await program.parseAsync(['msg', 'list', ...args], { from: 'user' });
  return { stdout, stderr };
}

test('msg list --to: consumed information leaves the default view · --all marks it consumed', async () => {
  const path = tmpPath();
  const seed = new MsgStore(path, { now: () => FIXED });
  try {
    seed.post({ from: 'ORCHESTRATOR', to: 'HAND-AGY-1', body: 'tick', kind: 'info' });
    seed.post({ from: 'TC', to: 'HAND-AGY-1', body: 'rebase #41118', kind: 'request', intent: 'request', needsAck: true });
    seed.post({ from: 'DSP', to: 'HAND-AGY-1', body: 'PASS #41118', kind: 'report' });
    seed.recordReceipt({ messageId: 3, recipient: 'HAND-AGY-1', state: 'delivered', source: 'tui-queue' });
  } finally { seed.close(); }
  const plain = await runList(path, '--to', 'HAND-AGY-1');
  expect(plain.stdout.length).toBe(3);
  expect(plain.stdout[0]).toStartWith('#1 2026-12-01T07:30:00.000Z ORCHESTRATOR → HAND-AGY-1');
  expect(plain.stdout[1]).toStartWith('#2 2026-12-01T07:30:00.000Z TC → HAND-AGY-1 [request]');
  expect(plain.stdout[2]).toBe('+0 더 · --after 2');
  expect(plain.stderr).toEqual([]);
  const json = await runList(path, '--to', 'HAND-AGY-1', '--json');
  expect((JSON.parse(json.stdout[0]!) as Array<{ id: number }>).map(m => m.id)).toEqual([1, 2]);
  const all = await runList(path, '--to', 'HAND-AGY-1', '--all', '--json');
  expect((JSON.parse(all.stdout[0]!) as Array<{ id: number; ackState: string }>).map(m => [m.id, m.ackState])).toEqual([[1, 'unread'], [2, 'unread'], [3, 'consumed']]);
});

// ── ③ backlog: dry-run · apply (undo file first) · undo ──────────────────────────────────────────────────────────────
async function runConsume(path: string, ...args: string[]): Promise<{ stdout: string[]; stderr: string[] }> {
  const stdout: string[] = []; const stderr: string[] = [];
  const program = new Command();
  const msg = program.command('msg');
  registerMsgConsumeCommand(msg, { openStore: () => new MsgStore(path, { now: () => FIXED }), now: () => FIXED,
    out: { log: l => stdout.push(l), error: l => stderr.push(l) }, setExitCode: () => {} });
  await program.parseAsync(['msg', 'consume-backlog', ...args], { from: 'user' });
  return { stdout, stderr };
}

test('consume-backlog: dry-run changes nothing · --yes consumes info only (broadcast too) · --undo restores exactly', async () => {
  const path = tmpPath();
  const seed = new MsgStore(path, { now: () => FIXED });
  try {
    seed.post({ from: 'ORCHESTRATOR', to: 'HAND-AGY-1', body: 'tick 1', kind: 'info' });
    seed.post({ from: 'DSP', to: 'HAND-AGY-1', body: 'PASS #1', kind: 'report' });
    seed.post({ from: 'TC', to: 'HAND-AGY-1', body: 'rebase #1', kind: 'request', intent: 'request', needsAck: true });
    seed.post({ from: 'OP', to: 'ALL', body: 'cut 04:00', kind: 'bulletin' });
    seed.post({ from: 'DSP', to: 'HAND-CC-2', body: 'PASS #2', kind: 'report' });
    seed.post({ from: 'UX', to: 'HAND-CC-2', body: 'answer?', kind: 'question' });
    seed.post({ from: 'TC', to: 'HAND-AGY-1', body: 'plain words, no kind' });
  } finally { seed.close(); }
  const dry = await runConsume(path, '--to', 'HAND-AGY-1', '--json');
  expect(JSON.parse(dry.stdout[0]!)).toEqual({ dryRun: true, total: 3, seats: [{ seat: 'HAND-AGY-1', count: 3, top: '1× ORCHESTRATOR/info · 1× DSP/report · 1× OP/bulletin' }] });
  const check = open(path);
  expect(check.unreadCount('HAND-AGY-1')).toBe(5);
  const applied = await runConsume(path, '--to', 'HAND-AGY-1', '--yes', '--json');
  const out = JSON.parse(applied.stdout[0]!) as { applied: boolean; consumed: number; undo: string };
  expect(out.applied).toBe(true);
  expect(out.consumed).toBe(3);
  expect(existsSync(out.undo)).toBe(true);
  expect(JSON.parse(readFileSync(out.undo, 'utf8'))).toEqual({ version: 1, kind: 'consume-backlog', at: '2026-12-01T07:30:00.000Z', seats: { 'HAND-AGY-1': [1, 2, 4] } });
  // the request and the kindless conversation stay
  expect(check.unreadCount('HAND-AGY-1')).toBe(2);
  // another seat keeps its own report, question and the broadcast unread
  expect(check.unreadCount('HAND-CC-2')).toBe(3);
  const again = await runConsume(path, '--to', 'HAND-AGY-1', '--json');
  expect(JSON.parse(again.stdout[0]!)).toEqual({ dryRun: true, total: 0, seats: [] });
  const undone = await runConsume(path, '--undo', out.undo, '--json');
  expect(JSON.parse(undone.stdout[0]!)).toEqual({ undone: true, restored: 3, seats: [{ seat: 'HAND-AGY-1', restored: 3 }] });
  expect(check.unreadCount('HAND-AGY-1')).toBe(5);
});

test('consume-backlog without --to walks every inbox with unread mail', async () => {
  const path = tmpPath();
  const seed = new MsgStore(path, { now: () => FIXED });
  try {
    seed.post({ from: 'DSP', to: 'HAND-AGY-1', body: 'PASS #1', kind: 'report' });
    seed.post({ from: 'DSP', to: 'HAND-CC-2', body: 'PASS #2', kind: 'report' });
    seed.post({ from: 'UX', to: 'HAND-CC-2', body: 'answer?', kind: 'question' });
  } finally { seed.close(); }
  const applied = await runConsume(path, '--yes', '--json');
  const out = JSON.parse(applied.stdout[0]!) as { consumed: number; seats: Array<{ seat: string; count: number }> };
  expect(out.consumed).toBe(2);
  expect(out.seats).toEqual([{ seat: 'HAND-AGY-1', count: 1 }, { seat: 'HAND-CC-2', count: 1 }]);
  const check = open(path);
  expect(check.unreadCount('HAND-CC-2')).toBe(1);
});

// ── ④ reminder: none once the original is taken ───────────────────────────────────────────────────────────────────
test('wait reminder: written while the original is open · suppressed once the counterpart acked it', () => {
  const store = open();
  const open1 = store.post({ from: 'TC', to: 'HAND-AGY-1', body: 'which branch?', kind: 'question' });
  const r1 = postWaitRetry(store, { messageId: open1.id, asker: 'TC', counterpart: 'HAND-AGY-1' }, 30 * 60_000);
  expect(r1.fresh).toBe(true);
  expect(r1.mail.kind).toBe('reminder');
  const taken = store.post({ from: 'UX', to: 'HAND-AGY-1', body: 'which file?', kind: 'question' });
  store.recordReceipt({ messageId: taken.id, recipient: 'HAND-AGY-1', state: 'seen', source: 'tui-queue' });
  const r2 = postWaitRetry(store, { messageId: taken.id, asker: 'UX', counterpart: 'HAND-AGY-1' }, 30 * 60_000);
  expect(r2.fresh).toBe(false);
  expect(r2.mail.id).toBe(3);
  const reminders = store.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE kind = 'reminder'").get() as { n: number };
  expect(reminders.n).toBe(1);
});

// ── ⑤ sim: 30 mixed mails → after delivery, the hand owes only the requests ─────────────────────────────────────────
test('sim: 30 mixed mails delivered to a hand → unacked = the 6 request/question/coord rows', () => {
  const store = open();
  const kinds = ['info', 'report', 'bulletin', 'announce', 'event', 'request', 'reminder', 'info', 'report', 'question',
    'info', 'report', 'bulletin', 'event', 'coord', 'info', 'report', 'request', 'announce', 'info',
    'report', 'event', 'info', 'request', 'report', 'bulletin', 'info', 'question', 'report', 'info'];
  expect(kinds.length).toBe(30);
  for (const [i, kind] of kinds.entries()) {
    const m = store.post({ from: 'DSP', to: 'HAND-AGY-1', body: `mail ${i + 1}`, kind });
    store.recordReceipt({ messageId: m.id, recipient: 'HAND-AGY-1', state: 'delivered', source: 'tui-queue' });
  }
  expect(store.unreadCount('HAND-AGY-1')).toBe(6);
  expect(store.actionableUnreadCount('HAND-AGY-1')).toBe(6);
  expect(store.list('HAND-AGY-1', 0, 100).map(m => m.id)).toEqual([6, 10, 15, 18, 24, 28]);
  expect(store.unconsumedUnreadCount('HAND-AGY-1')).toBe(6);
});
