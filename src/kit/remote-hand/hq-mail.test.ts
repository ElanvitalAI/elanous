// REMOTE-SEAT-MAIL-HQ — unit cases (expected values are independent literals, never rebuilt with the product's own helpers).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchReplMessageTool } from '../../repl/ops-msg-bridge.js';
import { createSeatMailHeaderHook } from '../../tui/seat-mail-boot.js';
import type { SeatMailMessageRead } from '../../tui/seat-message-receipts.js';
import { HqLedgerUnreachable } from './hq-ledger.js';
import { createHqMailClient, fileOutbox, parseSseBlocks, wrapperFacts, type OutboxItem, type OutboxStore } from './hq-mail-client.js';
import { FALLBACK_HQ_MAIL_POLICY, hqMailPolicyPath, parseHqMailPolicy, type HqMailPolicy } from './hq-mail-policy.js';
import { createHqMailStreamServer } from './hq-mail-stream.js';
import { applySeatMailOps } from './hq-tool-door.js';
import { remoteHandWrapper } from './index.js';
import { replayPostArgs, replayTrapped, selectTrapped, type TrappedRow } from './trapped-mail-replay.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'hq-mail-')); roots.push(d); return d; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('hq-mail.yaml: the shipped numbers (seconds → ms) and the code fallback agree', () => {
  const p = parseHqMailPolicy(readFileSync(hqMailPolicyPath(), 'utf8'));
  expect(p).toEqual({
    holderTtlSeconds: 60, holderAskMinMs: 5000,
    keepaliveMs: 15000, silenceMs: 45000, bellDebounceMs: 250, reconnectInitialMs: 1000, reconnectMaxMs: 60000,
    connectTimeoutMs: 8000, offlineReadMs: 60000, writeBatchMs: 1000, outboxMaxItems: 2000, trappedReplayMaxAgeMs: 172800000,
  });
  expect(FALLBACK_HQ_MAIL_POLICY).toEqual(p);
  expect(() => parseHqMailPolicy('version: 1\nkeepaliveSeconds: 30\nsilenceSeconds: 30\n')).toThrow('silenceSeconds must exceed keepaliveSeconds');
});

test('parseSseBlocks: inbox · bus · keepalive comment · a partial tail stays', () => {
  const r = parseSseBlocks('event: inbox\ndata: {"a":1}\n\n: ka\n\nevent: bus\ndata: [1]\n\nevent: inbox\ndata: {"b"');
  expect(r.events).toEqual([{ event: 'inbox', data: '{"a":1}' }, { event: 'bus', data: '[1]' }]);
  expect(r.rest).toBe('event: inbox\ndata: {"b"');
});

const READ: SeatMailMessageRead = { seat: 'HAND-33', messages: [{ id: 7, from: 'OP', body: 'hello' }], unreadTotal: 1, latestId: 7, cursor: 0 };

test('stream server: bad seat 400 · first frame = the read · a bell ring → one more frame (debounced) · bus · keepalive', async () => {
  let ring: (() => void) | null = null;
  let busOut: ((items: unknown[]) => void) | null = null;
  let reads = 0;
  const policy: HqMailPolicy = { ...FALLBACK_HQ_MAIL_POLICY, keepaliveMs: 30, bellDebounceMs: 10 };
  const server = createHqMailStreamServer({
    read: (seat) => { reads += 1; return { ...READ, seat }; },
    watchBell: (_s, onRing) => { ring = onRing; return () => { ring = null; }; },
    watchBus: (_s, onItems) => { busOut = onItems; return () => { busOut = null; }; },
    policy: () => policy,
  });
  expect(server.handle(new Request('http://h/hq/mail/stream?seat=../x')).status).toBe(400);
  const ctrl = new AbortController();
  const res = server.handle(new Request('http://h/hq/mail/stream?seat=hand-33', { signal: ctrl.signal }));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/event-stream');
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  const pump = (async () => { for (;;) { const c = await reader.read(); if (c.done) return; text += dec.decode(c.value); } })();
  await sleep(5);
  ring!(); ring!(); ring!(); // three rings inside the window = one read
  busOut!([{ id: 'b1' }]);
  await sleep(80);
  expect(reads).toBe(2);
  expect(text).toContain('event: inbox\ndata: {"seat":"HAND-33","messages":[{"id":7,"from":"OP","body":"hello"}],"unreadTotal":1,"latestId":7,"cursor":0}\n\n');
  expect(text.split('event: inbox').length - 1).toBe(2);
  expect(text).toContain('event: bus\ndata: [{"id":"b1"}]\n\n');
  expect(text).toContain(': ka\n\n');
  expect(server.stats().open).toBe(1);
  await reader.cancel();
  await pump.catch(() => {});
  expect(server.stats().open).toBe(0);
  expect(ring).toBeNull(); // unsubscribed
});

function memOutbox(): OutboxStore & { items: OutboxItem[] } {
  const o = { items: [] as OutboxItem[], list: () => [...o.items], append: (i: readonly OutboxItem[]) => { o.items.push(...i); }, replace: (i: readonly OutboxItem[]) => { o.items = [...i]; } };
  return o;
}

test('client: receipts inside one window = one door call · HQ unreachable → outbox ⊕ «offline» banner · back → replay', async () => {
  const calls: Array<{ id: string; args: unknown }> = [];
  let up = true;
  const outbox = memOutbox();
  const client = createHqMailClient({
    seat: 'hand-33', outbox, resolveBase: async () => null,
    policy: () => ({ ...FALLBACK_HQ_MAIL_POLICY, writeBatchMs: 10, offlineReadMs: 5_000 }),
    door: async (id, args) => { if (!up) throw new HqLedgerUnreachable(id, 'ssh down'); calls.push({ id, args }); return id === 'seat-mail-read' ? READ : { applied: 1, skipped: 0 }; },
  });
  expect(() => client.read(0)).toThrow('HQ inbox for HAND-33 not received yet (connecting)');
  expect(client.bannerLine()).toBe('HQ mail connecting…');
  client.receipts.record({ messageId: 7, recipient: 'HAND-33', state: 'delivered', queueItemId: 'q1' });
  client.receipts.ack!({ messageId: 7, recipient: 'HAND-33' });
  await sleep(40);
  expect(calls).toEqual([{ id: 'seat-mail-receipts', args: { ops: [
    { op: 'record', messageId: 7, recipient: 'HAND-33', state: 'delivered', queueItemId: 'q1' },
    { op: 'ack', messageId: 7, recipient: 'HAND-33' },
  ] } }]);
  up = false;
  client.receipts.recordDone!({ messageId: 7, recipient: 'HAND-33' });
  await sleep(40);
  expect(client.status().link).toBe('offline');
  expect(client.queueTool('msg_post', { from: 'HAND-33', to: 'OP', body: 'r' })).toBe(2);
  expect(client.bannerLine()).toMatch(/^⚠ HQ mail offline since \d\d:\d\d · 2 queued \(1 posts\) · replays to HQ on reconnect · nothing is written to this host's ledger$/);
  up = true;
  expect(await client.flushOutbox()).toBe(2);
  expect(calls.slice(1)).toEqual([
    { id: 'seat-mail-receipts', args: { ops: [{ op: 'done', messageId: 7, recipient: 'HAND-33' }] } },
    { id: 'msg_post', args: { from: 'HAND-33', to: 'OP', body: 'r' } },
  ]);
  expect(outbox.items).toEqual([]);
  client.stop();
});

test('client: a write HQ refused (not unreachable) is dropped, never queued · the outbox cap drops receipt ops before posts', async () => {
  const outbox = memOutbox();
  const client = createHqMailClient({
    seat: 'HAND-33', outbox, resolveBase: async () => null,
    policy: () => ({ ...FALLBACK_HQ_MAIL_POLICY, writeBatchMs: 5, outboxMaxItems: 2 }),
    door: async () => { throw new Error('HQ: seat-mail-receipts: ops must be a list'); },
  });
  client.receipts.record({ messageId: 1, recipient: 'HAND-33', state: 'seen', queueItemId: 'q' });
  await sleep(30);
  expect(outbox.items).toEqual([]);
  outbox.items.push({ kind: 'op', op: { op: 'ack', messageId: 1, recipient: 'HAND-33' }, at: 1 }, { kind: 'op', op: { op: 'ack', messageId: 2, recipient: 'HAND-33' }, at: 2 });
  client.queueTool('msg_post', { from: 'HAND-33', to: 'OP', body: 'keep me' });
  expect(outbox.items.map((i) => (i.kind === 'tool' ? i.tool : i.op.messageId))).toEqual([2, 'msg_post']);
});

test('fileOutbox: append · list · replace (atomic) · a damaged line is skipped', () => {
  const path = join(tmp(), 'o', 'HAND-33.jsonl');
  const o = fileOutbox(path);
  expect(o.list()).toEqual([]);
  o.append([{ kind: 'tool', tool: 'msg_ack', args: { to: 'HAND-33', id: 3 }, at: 5 }]);
  require('node:fs').appendFileSync(path, '{broken\n');
  expect(o.list()).toEqual([{ kind: 'tool', tool: 'msg_ack', args: { to: 'HAND-33', id: 3 }, at: 5 }]);
  o.replace([]);
  expect(readFileSync(path, 'utf8')).toBe('');
});

test('door: a receipt batch applies only to the wrapper seat', () => {
  const done: string[] = [];
  const port = { read: () => null, writer: () => ({
    record: (i: { messageId: number; state: string }) => { done.push(`record ${i.messageId} ${i.state}`); },
    recordStarted: (i: { messageId: number }) => { done.push(`started ${i.messageId}`); },
    recordDone: (i: { messageId: number }) => { done.push(`done ${i.messageId}`); },
    ack: (i: { messageId: number }) => { done.push(`ack ${i.messageId}`); },
  }) };
  const r = applySeatMailOps('HAND-33', [
    { op: 'record', messageId: 4, recipient: 'hand-33', state: 'seen', queueItemId: 'q' },
    { op: 'ack', messageId: 4, recipient: 'OP' },
    { op: 'started', messageId: 5, recipient: 'HAND-33', eventId: 'e' },
    { op: 'done', messageId: 0, recipient: 'HAND-33' },
    { op: 'ack', messageId: 6, recipient: 'HAND-33' },
  ], port);
  expect(r).toEqual({ applied: 3, skipped: 2 });
  expect(done).toEqual(['record 4 seen', 'started 5', 'ack 6']);
  expect(() => applySeatMailOps('HAND-33', 'x', port)).toThrow('seat-mail-receipts: ops must be a list');
});

test('wrapperFacts: the gate domain and the HQ that made the hand, from the door-written wrapper', () => {
  const text = remoteHandWrapper('mshq', 'HAND-33', '/home/u/elanous-hq/seats', { gateDomain: 'tail42c899.ts.net' });
  expect(wrapperFacts(text)).toEqual({ gateDomain: 'tail42c899.ts.net', madeBy: 'mshq' });
  expect(wrapperFacts(remoteHandWrapper('gcp1', 'UX', '/h/seats'))).toEqual({ gateDomain: null, madeBy: 'gcp1' });
});

const ROWS: TrappedRow[] = [
  { id: 172, from: 'UX', to: 'HAND-33', body: 'DESKTOP-MY-APP-RUN 시나리오', createdAt: '2026-12-03T11:13:00.291Z', kind: 'decision', intent: 'decision' },
  { id: 173, from: 'HAND-33', to: 'UX', body: '막힘 보고', createdAt: '2026-12-03T11:13:49.252Z', kind: 'report', intent: 'info', replyTo: 172 },
  { id: 90, from: 'HAND-33', to: 'DSP', body: '옛 글', createdAt: '2026-12-01T00:00:00.000Z' },
  { id: 176, from: 'UX', to: 'TC', body: 'Win·Mac 실기 경로 요청', createdAt: '2026-12-03T11:14:58.965Z', kind: 'request', intent: 'request', doneWhen: 'owners named' },
];

test('trapped replay: selection (marker · age · seat) and the HQ post args', () => {
  const since = Date.parse('2026-12-02T12:00:00.000Z');
  expect(selectTrapped(ROWS, { replayed: new Set([176]), sinceMs: since }).map((r) => r.id)).toEqual([172, 173]);
  expect(selectTrapped(ROWS, { replayed: new Set(), sinceMs: since, seat: 'ux' }).map((r) => r.id)).toEqual([172, 176]);
  expect(replayPostArgs(ROWS[1]!, 'gcp3')).toEqual({
    from: 'HAND-33', to: 'UX', body: '[gcp3 원장에 갇혔던 우편 #173 · 2026-12-03T11:13:49.252Z · 답장 대상 gcp3#172 · HQ 로 재전송]\n막힘 보고',
    kind: 'report', intent: 'info',
  });
  expect(replayPostArgs(ROWS[3]!, 'gcp3')).toEqual({
    from: 'UX', to: 'TC', body: '[gcp3 원장에 갇혔던 우편 #176 · 2026-12-03T11:14:58.965Z · HQ 로 재전송]\nWin·Mac 실기 경로 요청',
    kind: 'request', intent: 'request', doneWhen: 'owners named',
  });
});

test('trapped replay: marks each row HQ took · HQ refusal is reported · unreachable stops with nothing past it marked', async () => {
  const marked: number[] = [];
  const marker = { read: () => new Set(marked), add: (ids: readonly number[]) => { marked.push(...ids); } };
  const rows = [ROWS[0]!, ROWS[1]!, ROWS[3]!];
  const seen: number[] = [];
  const out = await replayTrapped(rows, { host: 'gcp3', marker, post: async (row) => {
    seen.push(row.id);
    if (row.id === 173) throw new Error('HQ: body too long');
    if (row.id === 176) throw new HqLedgerUnreachable('msg_post', 'ssh down');
    return { ok: true };
  } });
  expect(out).toEqual({ replayed: [172], refused: [{ id: 173, error: 'Error: HQ: body too long' }], stoppedAt: 176, planned: 3 });
  expect(marked).toEqual([172]);
  expect(seen).toEqual([172, 173, 176]);
  expect((await replayTrapped(rows, { host: 'gcp3', marker, dryRun: true, post: async () => { throw new Error('never'); } })).planned).toBe(3);
});

test('REPL mail door: a remote hand runs MsgList/MsgPost on HQ · an unreachable post is queued · an unreachable read is refused', async () => {
  const calls: string[] = [];
  let up = true;
  const queued: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const hq = {
    hqEln: () => '/s/HAND-33/.hq-bin/eln',
    call: async (_h: string, id: string) => { if (!up) throw new HqLedgerUnreachable(id, 'ssh down'); calls.push(id); return { ok: true, via: 'hq' }; },
    queue: () => ({ queueTool: (tool: 'msg_post' | 'msg_ack', args: Record<string, unknown>) => { queued.push({ tool, args }); return queued.length; } }),
  };
  expect(await dispatchReplMessageTool('MsgList', { to: 'HAND-33' }, { hq })).toEqual({ ok: true, via: 'hq' });
  expect(await dispatchReplMessageTool('MsgPost', { from: 'HAND-33', to: 'OP', body: 'x' }, { hq })).toEqual({ ok: true, via: 'hq' });
  expect(calls).toEqual(['msg_list', 'msg_post']);
  up = false;
  const r = await dispatchReplMessageTool('MsgPost', { from: 'HAND-33', to: 'OP', body: 'y' }, { hq });
  expect(r.queued).toBe(true);
  expect(r.outbox).toBe(1);
  expect(queued).toEqual([{ tool: 'msg_post', args: { from: 'HAND-33', to: 'OP', body: 'y' } }]);
  await expect(dispatchReplMessageTool('MsgList', { to: 'HAND-33' }, { hq })).rejects.toThrow('HQ 원장 연결 실패 (msg_list)');
});

test('header: a remote seat shows HQ unread with the banner — never this host ledger', () => {
  let banner: string | null = '⚠ HQ mail offline since 11:20 · 1 queued';
  const hook = createSeatMailHeaderHook('/nowhere', {}, null, null, { seat: 'HAND-33', unread: () => 4, banner: () => banner });
  expect(hook(null, null)).toBe('HAND-33 · mail 4 (HQ) · ⚠ HQ mail offline since 11:20 · 1 queued');
  banner = null;
  expect(hook(null, null)).toBe('HAND-33 · mail 4 (HQ)');
});
