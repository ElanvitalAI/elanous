// SEAT-QUEUE-RESET — temp ledger · literal expectations (rule 11). The TUI boundary half is the sim scene OP-QUEUE-RESET.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from './msg-store.js';
import { parseKeepClasses, queueKeepClassOf, queueResetSignalPath, runSeatQueueReset, writeQueueResetDone, readQueueResetSignal } from './seat-queue-reset.js';
import { stewardQueueResetTick } from '../kit/mail-route/steward-queue-reset.js';
import { readStewardMailPolicy } from '../kit/mail-route/steward-mail.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function world() {
  const dir = mkdtempSync(join(tmpdir(), 'seat-queue-reset-'));
  dirs.push(dir);
  return { msgPath: join(dir, 'messages.db'), instanceRoot: join(dir, 'instance') };
}

test('keep classes come from structured fields only', () => {
  expect(queueKeepClassOf({ crownDirective: 'CD-1', kind: 'info', intent: 'info' })).toBe('crown');
  expect(queueKeepClassOf({ origin: { kind: 'human' }, kind: 'coord' })).toBe('crown');
  expect(queueKeepClassOf({ kind: 'request', intent: 'decision', refs: ['block:b1', 'reason:HUMAN_DECISION'] })).toBe('hand-raise');
  expect(queueKeepClassOf({ kind: 'report', intent: 'info', priority: 1 })).toBe('p0');
  expect(queueKeepClassOf({ kind: 'alert' })).toBe('p0');
  expect(queueKeepClassOf({ kind: 'question', intent: 'request' })).toBe('decision');
  expect(queueKeepClassOf({ kind: 'request', intent: 'request' })).toBe('p1');
  expect(queueKeepClassOf({ kind: 'status', intent: 'info' })).toBeNull();
  expect([...parseKeepClasses('crown,p0')]).toEqual(['crown', 'p0']);
  expect(() => parseKeepClasses('crown,bogus')).toThrow('unknown class «bogus»');
});

test('dry run changes nothing; apply folds the rest into one card, keeps the classes, writes the signal', () => {
  const w = world();
  const store = new MsgStore(w.msgPath);
  try {
    const info = [1, 2, 3].map((i) => store.post({ from: 'HAND-1', to: 'OP', kind: 'status', intent: 'info', body: `status ${i}` }).id);
    const req = store.post({ from: 'TC', to: 'OP', kind: 'request', intent: 'request', body: 'land order?' }).id;
    const keep = parseKeepClasses(undefined);
    const dry = runSeatQueueReset(store, { seat: 'OP', keep, by: 'CLAUDE-OP', now: new Date('2026-11-30T06:00:00Z'), apply: false, instanceRoot: w.instanceRoot });
    expect([dry.before, dry.folded, dry.kept.map((k) => k.id), dry.receiptPath]).toEqual([4, 3, [req], null]);
    expect(existsSync(queueResetSignalPath(w.instanceRoot, 'OP'))).toBe(false);
    const r = runSeatQueueReset(store, { seat: 'OP', keep, by: 'CLAUDE-OP', now: new Date('2026-11-30T06:00:00Z'), apply: true, instanceRoot: w.instanceRoot });
    expect([r.before, r.folded, r.after]).toEqual([4, 3, 3]);
    expect(info.map((id) => store.messageStatus('OP', id))).toEqual(['acked', 'acked', 'acked']);
    expect(store.messageStatus('OP', req)).toBe('delivered');
    const signal = readQueueResetSignal(w.instanceRoot, 'OP')!;
    expect([signal.foldedIds, signal.keptIds, signal.by]).toEqual([info, [req], 'CLAUDE-OP']);
    const receipt = JSON.parse(readFileSync(r.receiptPath!, 'utf8')) as { mode: string; ids: number[] };
    expect([receipt.mode, receipt.ids]).toEqual(['fold-into-card', info]);
    const donePath = writeQueueResetDone(w.instanceRoot, signal, { appliedAt: '2026-11-30T06:01:00Z', before: 4, after: 1, seatMailBefore: 4, seatMailAfter: 1, dropped: 3 });
    expect(existsSync(donePath)).toBe(true);
    expect(readQueueResetSignal(w.instanceRoot, 'OP')).toBeNull();
  } finally { store.close(); }
});

test('steward automatic reset: over 30 for 20 min → one reset ⊕ one incident · outcome read from the boundary report', () => {
  const w = world();
  const store = new MsgStore(w.msgPath);
  const policy = readStewardMailPolicy();
  expect(policy.queueReset).toEqual({ unreadOver: 30, sustainMs: 1_200_000, outcomeMs: 1_800_000, keep: ['crown', 'p0', 'p1', 'hand-raise', 'decision'] });
  const watchPath = join(w.instanceRoot, 'steward', 'queue-reset-watch.json');
  try {
    for (let i = 0; i < 40; i += 1) store.post({ from: 'HAND-2', to: 'OP', kind: 'report', intent: 'info', body: `r ${i}` });
    store.post({ from: 'HAND-3', to: 'OP', kind: 'request', intent: 'decision', refs: ['block:b9', 'reason:HUMAN_DECISION'], body: '✋' });
    const t0 = Date.parse('2026-11-30T06:00:00Z');
    const tick = (ms: number) => stewardQueueResetTick(store, { policy, now: new Date(t0 + ms), watchPath, instanceRoot: w.instanceRoot });
    expect(tick(0).find((r) => r.seat === 'OP')).toEqual({ seat: 'OP', action: 'watching', unread: 41 });
    expect(tick(10 * 60_000).find((r) => r.seat === 'OP')).toEqual({ seat: 'OP', action: 'watching', unread: 41 });
    const reset = tick(20 * 60_000).find((r) => r.seat === 'OP')!;
    expect(reset).toMatchObject({ seat: 'OP', action: 'reset', unread: 41, kept: 1 });
    const incidents = store.list('GUARDIAN').filter((m) => m.from === 'COS' && m.kind === 'incident');
    expect(incidents).toHaveLength(1);
    const signal = readQueueResetSignal(w.instanceRoot, 'OP')!;
    writeQueueResetDone(w.instanceRoot, signal, { appliedAt: new Date(t0 + 21 * 60_000).toISOString(), before: 41, after: 1, seatMailBefore: 41, seatMailAfter: 1, dropped: 40 });
    expect(tick(30 * 60_000).find((r) => r.action === 'outcome')).toEqual({ seat: 'OP', action: 'outcome', ok: true, seatMailAfter: 1, kept: 1 });
  } finally { store.close(); }
});
