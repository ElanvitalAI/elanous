// GATE-DESK-ROOM-PHASE-SLOW golden scene — the room view (byte-offset fold ⊕ memo) answers exactly what the whole-ledger read
// answers: world actors (finishWorld vs foldWorld), slot lease records and the latest RES slot capacity, across
//   ① first read (full fold · memo saved) ② appends (memory) ③ a new process (memo ⊕ tail) ④ a half-written last line
//   ⑤ compaction (tmp ⊕ rename → new inode, fewer rows) ⑥ an in-place shrink ⑦ an in-place rewrite of the same size.
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import {
  latestSlotCapacityPolicy, readResourceLedger, recordSlotCapacityPolicy, recordWorldEvents, releaseSlotLease, requestSlotLease,
  slotLeaseRecords, type ResourceLedgerEvent, type SlotLeaseRequest,
} from './resource-ledger.js';
import { lastRoomViewRead, readRoomLedgerView, readWorldView, resetRoomViewMemory, roomViewMemoPath } from './room-view.js';
import { liveWorkNextDisk, workNextDiskSnapshot } from '../kit/work-pull/host-disk.js';

test('an unread local work disk is not replaced by a ledger reading', () => {
  const actors = [{ kind: 'host' as const, host: 'machine', meta: { diskGc: { freeMbNow: 123456 } } }];
  expect(workNextDiskSnapshot('machine', actors, 20480, null).freeMb).toBeNull();
  expect(workNextDiskSnapshot('machine', actors, 20480).freeMb).toBe(123456);
});
import type { WorldLedgerEvent } from './world-ledger-events.js';
import { finishWorld, foldWorld } from './world-registry.js';

const dirs: string[] = [];
afterEach(() => { resetRoomViewMemory(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempLedger = (): string => { const d = mkdtempSync(join(tmpdir(), 'room-view-')); dirs.push(d); return join(d, 'events.jsonl'); };

const t0 = Date.parse('2026-12-18T10:00:00.000Z');
const iso = (min: number): string => new Date(t0 + min * 60_000).toISOString();
const NOW = new Date(t0 + 90 * 60_000);
const HOSTS = ['msb1', 'minim5', 'mbpo'] as const;

/** One batch of world rows at minute `m`: owner facts with partial meta patches · a discover row that must not override an owner
 *  field · a sweep (ok and failed) with appeared/gone/beats · a process actor that goes away. */
function worldBatch(m: number): WorldLedgerEvent[] {
  const rows: WorldLedgerEvent[] = [];
  HOSTS.forEach((h, i) => {
    rows.push({ event: 'world-actor', at: iso(m), by: 'loop:guardian/lease', actor: { id: `host:${h}`, kind: 'host', mode: 'owner', registered: true, host: h,
      meta: { load1: (m * 7 + i) % 30, ncpu: 32, capacity: { cores: 32, load1: (m + i) % 30 }, lastHeartbeatAt: iso(m) } } });
    if (m % 3 === i) rows.push({ event: 'world-actor', at: iso(m), by: 'loop:guardian/lease', actor: { id: `host:${h}`, kind: 'host', mode: 'owner', meta: { unreachableSince: null, healthNote: m % 2 ? `note ${m}` : null } } });
    rows.push({ event: 'world-actor', at: iso(m), by: 'sweep', actor: { id: `host:${h}`, kind: 'host', mode: 'discover', purpose: `discovered ${m}`, host: h } });
  });
  rows.push({ event: 'world-actor', at: iso(m), by: 'OP', actor: { id: `process:p${m}`, kind: 'process', mode: 'owner', registered: true, host: 'msb1', heartbeatSource: 'seen', slaMin: 30 } });
  rows.push({ event: 'world-sweep', at: iso(m), by: 'loop:guardian', scope: 'msb1', ok: m % 4 !== 0, ...(m % 4 === 0 ? { error: 'ssh timeout' } : {}),
    appeared: [`process:p${m}`], gone: m > 0 ? [`process:p${m - 1}`] : [], beats: { [`host:msb1`]: iso(m) }, counts: { process: 1 } });
  return rows;
}

const lease = (requestId: string, host: string): SlotLeaseRequest => ({ requestId, kind: 'gate-slot', host, runId: `run-${requestId}`, consumer: 'pregate',
  purpose: 'remote-pregate', ttlMs: 3_600_000, env: { imageFresh: true, namespace: 'elanous-test', providersAvailable: 2 } });

function grow(path: string, from: number, to: number): void {
  for (let m = from; m < to; m++) {
    recordWorldEvents(worldBatch(m), path);
    if (m % 5 === 0) recordSlotCapacityPolicy({ kind: 'gate-slot', host: HOSTS[m % 3]!, capacity: 1 + (m % 4) }, new Date(Date.parse(iso(m))), path);
    if (m % 7 === 0) {
      const d = requestSlotLease(lease(`r${m}`, HOSTS[m % 3]!), { now: new Date(Date.parse(iso(m))), path, policy: { capacity: 8, version: 'sim', writtenBy: 'RES' } });
      if (m % 14 === 0 && d.status === 'granted') releaseSlotLease(d.leaseId, 'sim done', new Date(Date.parse(iso(m))), path);
    }
  }
}

/** The golden comparison: every answer the room derives, whole-ledger vs room view. */
function expectSame(path: string): void {
  const all = readResourceLedger(path) as ResourceLedgerEvent[];
  const view = readRoomLedgerView(path);
  expect(JSON.stringify(finishWorld(view.worldFold, NOW))).toBe(JSON.stringify(foldWorld(all, NOW)));
  expect(JSON.stringify(slotLeaseRecords(view.slotEvents))).toBe(JSON.stringify(slotLeaseRecords(all)));
  for (const h of HOSTS) expect(latestSlotCapacityPolicy(view.slotEvents, 'gate-slot', h)).toEqual(latestSlotCapacityPolicy(all, 'gate-slot', h));
}

test('room view ≡ whole-ledger read across appends · memo restart · half line · compaction · shrink · rewrite', () => {
  const path = tempLedger();
  grow(path, 0, 30);
  expect(slotLeaseRecords(readResourceLedger(path)).length).toBeGreaterThan(0);

  // ① first read folds from the head and saves the memo
  expectSame(path);
  expect(lastRoomViewRead()?.source).toBe('full');
  const memoAt = JSON.parse(readFileSync(roomViewMemoPath(path), 'utf8')).size as number;
  expect(memoAt).toBe(statSync(path).size);

  // ② appends continue in memory from the offset
  grow(path, 30, 45);
  expectSame(path);
  expect(lastRoomViewRead()).toMatchObject({ source: 'memory', fromBytes: memoAt });

  // ③ a fresh process: the memo (older offset) ⊕ the tail since it
  resetRoomViewMemory();
  expectSame(path);
  expect(lastRoomViewRead()).toMatchObject({ source: 'memo', fromBytes: memoAt });

  // ④ a writer mid-append: the partial line waits, then counts once complete
  const line = JSON.stringify(worldBatch(45)[0]);
  appendFileSync(path, line.slice(0, 40));
  readRoomLedgerView(path);
  const partialEnd = statSync(path).size;
  expect(lastRoomViewRead()!.fromBytes + lastRoomViewRead()!.tailBytes).toBeLessThan(partialEnd);
  appendFileSync(path, `${line.slice(40)}\n`);
  expectSame(path);

  // ⑤ compaction: rows leave via tmp ⊕ rename (new inode) — folded from the head again
  const kept = readFileSync(path, 'utf8').split('\n').filter((l, i) => l && i % 9 !== 4);
  writeFileSync(`${path}.tmp`, `${kept.join('\n')}\n`); renameSync(`${path}.tmp`, path);
  grow(path, 46, 50);
  expectSame(path);
  expect(lastRoomViewRead()).toMatchObject({ source: 'full', why: 'ledger replaced (new inode)' });

  // ⑥ an in-place shrink (same inode)
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  writeFileSync(path, `${lines.slice(0, Math.floor(lines.length / 2)).join('\n')}\n`);
  expectSame(path);
  expect(lastRoomViewRead()?.source).toBe('full');
  grow(path, 50, 55);
  expectSame(path);

  // ⑦ an in-place rewrite of the same size that changes a folded value at the head (signature mismatch → full)
  const text = readFileSync(path, 'utf8');
  const flipped = text.replace('"ncpu":32', '"ncpu":16');
  expect(flipped.length).toBe(text.length);
  writeFileSync(path, flipped);
  expectSame(path);
  expect(lastRoomViewRead()?.source).toBe('full');

  // a corrupt memo is only a cache miss
  resetRoomViewMemory();
  writeFileSync(roomViewMemoPath(path), '{not json');
  expectSame(path);
  expect(lastRoomViewRead()).toMatchObject({ source: 'full', why: 'no memo' });
});

test('no ledger → an empty view (no memo written)', () => {
  const path = tempLedger();
  const v = readRoomLedgerView(path);
  expect(finishWorld(v.worldFold, NOW).actors).toEqual([]);
  expect(v.slotEvents).toEqual([]);
});

// WORLD-READERS-USE-VIEW: a short-lived program that needs the world only (here the work puller's disk check) starts from the memo.
test('a new process that needs the world only does not read the whole ledger', () => {
  const root = mkdtempSync(join(tmpdir(), 'world-view-')); dirs.push(root);
  const path = join(root, 'resource-ledger', 'events.jsonl');
  grow(path, 0, 20);
  recordWorldEvents([{ event: 'world-actor', at: iso(20), by: 'loop:guardian/macrophage', actor: { id: 'host:msb1', kind: 'host', mode: 'owner', meta: { diskGc: { freeMbNow: 1234 } } } }], path);
  readWorldView(path, NOW);
  grow(path, 21, 23);
  resetRoomViewMemory(); // a new process
  const saved = { state: process.env.ELANOUS_STATE_DIR, remote: process.env.ELANOUS_REMOTE_HOST };
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_REMOTE_HOST = 'msb1';
  try { expect(liveWorkNextDisk(NOW.getTime())).toMatchObject({ host: 'msb1', freeMb: 1234 }); }
  finally {
    for (const [key, value] of [['ELANOUS_STATE_DIR', saved.state], ['ELANOUS_REMOTE_HOST', saved.remote]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const read = lastRoomViewRead()!;
  expect(read.path).toBe(path);
  expect(read.source).toBe('memo');
  expect(read.tailBytes).toBeLessThan(statSync(path).size / 2);
  expect(JSON.stringify(readWorldView(path, NOW))).toBe(JSON.stringify(foldWorld(readResourceLedger(path), NOW)));
});
