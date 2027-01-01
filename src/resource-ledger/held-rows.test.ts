import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from './compact.js';
import { join } from 'node:path';
import { ledgerTestRoot } from '../ux-sim/sim-world/ops/ledger-test-root.js';
import { isMeasurementOnly, maskHeldRow, readHeldRows, writeHeldRows } from './held-overlay.js';
import { foldWorld } from './world-registry.js';
import { decideWorldEvents, isLedgerSnapshot, readResourceLedger, readResourceLedgerShared, readResourceLedgerWithObservations, recordWorldEvents, recordWorldEventsWith } from './resource-ledger.js';
import { readResourceLedgerKinds } from './kind-reader.js';
import { readWorldView } from './room-view.js';
import type { WorldActorEvent } from './world-ledger-events.js';

const scratch = ledgerTestRoot();
const at = '2026-01-01T00:00:00.000Z';
const row = (meta: Record<string, unknown>, time = at): WorldActorEvent => ({ event: 'world-actor', at: time, by: 'loop:heal/readiness', actor: { id: 'host:sim', kind: 'host', mode: 'owner', meta } });
/** One allocation that ended long ago: a compaction moves its three rows. */
const who = { kind: 'seat', id: 'SIM', source: 'env:ELANOUS_TRACK', chain: [] };
const allocation = [
  { event: 'alloc.reserve', at, id: 'old', who, purpose: { kind: 'work' }, resource: { type: 'llm', provider: 'codex' }, amount: {}, ttlMs: 3600000, consumer: 'test' },
  { event: 'alloc.grant', at, id: 'old', resource: { type: 'llm', provider: 'codex' }, expiresAt: at, mode: 'granted', reason: 'test', alerts: [] },
  { event: 'alloc.release', at, id: 'old', by: 'test', usage: { basis: 'caller' } },
];

test('measurement-only updates are held while ledger readers see the latest host', () => {
  const dir = mkdtempSync(join(scratch, 'held-rows-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    const update = row({ load1: 2 }, '2026-01-01T00:01:00.000Z');
    expect(recordWorldEventsWith(ledger, () => [update])).toEqual([update]);
    expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(foldWorld(readResourceLedger(ledger), new Date(at)).actors[0]?.meta.load1).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('two-stage world planners see held measurements in their locked tail', () => {
  const dir = mkdtempSync(join(scratch, 'held-planner-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    let observed: unknown;
    recordWorldEventsWith(ledger, prefix => prefix, (prefix, tail) => {
      observed = foldWorld([...prefix, ...tail], new Date(at)).actors[0]?.meta.load1;
      return [];
    });
    expect(observed).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('held row retains its original measurement timestamp after a later real change', () => {
  const dir = mkdtempSync(join(scratch, 'held-original-at-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1, role: 'a' })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    recordWorldEvents([{ ...row({ role: 'b' }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN' }], ledger);
    const rows = readResourceLedger(ledger);
    expect(rows[rows.length - 1]!.at).toBe('2026-01-01T00:01:00.000Z');
    expect(foldWorld(rows, new Date(at)).actors[0]!.updatedAt).toBe('2026-01-01T00:02:00.000Z');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an appended actor preserves the timestamp and fields from ledger order', () => {
  const dir = mkdtempSync(join(scratch, 'held-order-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1, role: 'a' })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    recordWorldEvents([{ ...row({ role: 'b' }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN' }], ledger);
    const host = foldWorld(readResourceLedger(ledger), new Date(at)).actors[0]!;
    expect(host.meta).toEqual({ load1: 2, role: 'b' });
    expect(host.updatedAt).toBe('2026-01-01T00:02:00.000Z');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('held discovery followed by owner measurement preserves the owner fields', () => {
  const dir = mkdtempSync(join(scratch, 'held-modes-'));
  try {
    const actual = join(dir, 'events.jsonl');
    const reference = join(dir, 'reference.jsonl');
    const events: WorldActorEvent[] = [
      { ...row({ load1: 1 }), actor: { ...row({ load1: 1 }).actor, registered: true, purpose: 'owner-purpose' } },
      { ...row({ load1: 2 }, '2026-01-01T00:01:00.000Z'), actor: { ...row({ load1: 2 }).actor, mode: 'discover', purpose: 'discovery-purpose' } },
      row({ load1: 3 }, '2026-01-01T00:02:00.000Z'),
    ];
    for (const event of events) {
      recordWorldEventsWith(actual, () => [event]);
      recordWorldEvents([event], reference);
      expect(foldWorld(readResourceLedger(actual), new Date(at))).toEqual(foldWorld(readResourceLedger(reference), new Date(at)));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('multiple writers match append-only world across all live readers', () => {
  const dir = mkdtempSync(join(scratch, 'held-readers-'));
  try {
    const actual = join(dir, 'events.jsonl');
    const reference = join(dir, 'reference.jsonl');
    const events: WorldActorEvent[] = [
      row({ load1: 1, role: 'worker', bodyRoom: { at, used: 1 } }),
      { ...row({ bodyRoom: { at: '2026-01-01T00:01:00.000Z', used: 2 } }, '2026-01-01T00:01:00.000Z'), by: 'loop:guardian/body-room' },
      row({ load1: 2 }, '2026-01-01T00:02:00.000Z'),
      { ...row({ load1: 3 }, '2026-01-01T00:03:00.000Z'), by: 'GUARDIAN' },
      row({ load1: 4 }, '2026-01-01T00:04:00.000Z'),
    ];
    for (const event of events) {
      expect(decideWorldEvents(actual, () => [event])).toBe(1);
      recordWorldEvents([event], reference);
      const expected = foldWorld(readResourceLedger(reference), new Date(at));
      expect(foldWorld(readResourceLedger(actual), new Date(at))).toEqual(expected);
      const shared = readResourceLedgerShared(actual);
      expect(foldWorld(shared, new Date(at))).toEqual(expected);
      expect(readWorldView(actual, new Date(at))).toEqual(expected);
      expect(isLedgerSnapshot(shared)).toBe(true);
      expect(readResourceLedgerShared(actual)).toBe(shared);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unauthorized capability field cannot mask a held readiness measurement', () => {
  const dir = mkdtempSync(join(scratch, 'held-capability-'));
  try {
    const actual = join(dir, 'events.jsonl');
    const reference = join(dir, 'reference.jsonl');
    const readiness = (when: string, measured: string): WorldActorEvent => ({
      ...row({ capability: { result: 'pass', at: measured } }, when), by: 'loop:heal/readiness',
    });
    const events: WorldActorEvent[] = [
      readiness(at, at),
      readiness('2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z'),
      { ...row({ role: 'worker', capability: { result: 'fail' } }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN' },
    ];
    for (const event of events) {
      recordWorldEventsWith(actual, () => [event]);
      recordWorldEvents([event], reference);
      expect(foldWorld(readResourceLedger(actual), new Date(at))).toEqual(foldWorld(readResourceLedger(reference), new Date(at)));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('missing or truncated held files leave readers with old ledger measurements', () => {
  const dir = mkdtempSync(join(scratch, 'held-missing-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    const held = `${ledger}.held.json`;
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    const initial = foldWorld(readResourceLedger(ledger), new Date(at));
    expect(initial.actors[0]!.meta.load1).toBe(2);
    rmSync(held);
    expect(foldWorld(readResourceLedger(ledger), new Date(at)).actors[0]!.meta.load1).toBe(1);
    expect(foldWorld(readResourceLedgerShared(ledger), new Date(at)).actors[0]!.updatedAt).toBe(at);
    writeFileSync(held, '{');
    expect(readWorldView(ledger, new Date(at)).actors[0]!.meta.load1).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('decision builder reruns when the held snapshot changes before its lock', () => {
  const dir = mkdtempSync(join(scratch, 'held-builder-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    let calls = 0;
    decideWorldEvents(ledger, () => {
      calls += 1;
      if (calls === 1) recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
      return [row({ load1: 3 }, '2026-01-01T00:02:00.000Z')];
    });
    expect(calls).toBe(2);
    expect(foldWorld(readResourceLedger(ledger), new Date(at)).actors[0]!.meta.load1).toBe(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a held owner measurement does not revert a later actor kind change', () => {
  const dir = mkdtempSync(join(scratch, 'held-kind-'));
  try {
    const actual = join(dir, 'events.jsonl'), reference = join(dir, 'reference.jsonl');
    const events: WorldActorEvent[] = [
      { ...row({ load1: 1 }), actor: { ...row({ load1: 1 }).actor, mode: 'owner' } },
      { ...row({ load1: 2 }, '2026-01-01T00:01:00.000Z'), actor: { ...row({ load1: 2 }).actor, mode: 'owner' } },
      { ...row({ role: 'vm' }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN', actor: { ...row({ role: 'vm' }).actor, mode: 'owner', kind: 'vm' } },
    ];
    for (const event of events) {
      recordWorldEventsWith(actual, () => [event]);
      recordWorldEvents([event], reference);
      expect(foldWorld(readResourceLedger(actual), new Date(at))).toEqual(foldWorld(readResourceLedger(reference), new Date(at)));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('older appended measurements cannot make a newer held measurement stale', () => {
  const dir = mkdtempSync(join(scratch, 'held-older-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 3 }, '2026-01-01T00:03:00.000Z')]);
    recordWorldEvents([{ ...row({ load1: 2 }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN' }], ledger);
    const host = readWorldView(ledger, new Date('2026-01-01T00:03:00.000Z')).actors[0]!;
    expect(host.meta.load1).toBe(3);
    expect(host.updatedAt).toBe('2026-01-01T00:03:00.000Z');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a verdict that changes twice in one batch is written twice, also when its own time is before the held one', () => {
  const dir = mkdtempSync(join(scratch, 'held-batch-order-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    const ready = (time: string) => row({ readiness: { verdict: 'ready', at: time } }, time);
    recordWorldEventsWith(ledger, () => [ready(at)]);
    recordWorldEventsWith(ledger, () => [ready('2026-01-01T00:03:00.000Z')]);
    recordWorldEventsWith(ledger, () => [
      { ...row({ readiness: { verdict: 'bad', at: '2026-01-01T00:02:00.000Z' } }, '2026-01-01T00:02:00.000Z'), by: 'GUARDIAN' },
      ready('2026-01-01T00:04:00.000Z'),
    ]);
    expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(readWorldView(ledger, new Date(at)).actors[0]!.meta.readiness).toEqual({ verdict: 'ready', at: '2026-01-01T00:04:00.000Z' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a real change is seen when a process that does not know the held file appends it', () => {
  // The later row in the ledger wins, also when its own time is earlier (it waited for the lock).
  for (const when of ['2026-01-01T00:02:00.000Z', '2026-01-01T00:00:59.000Z']) {
    const dir = mkdtempSync(join(scratch, 'held-older-version-'));
    try {
      const ledger = join(dir, 'events.jsonl');
      recordWorldEventsWith(ledger, () => [row({ load1: 1, role: 'worker', isolated: null })]);
      recordWorldEventsWith(ledger, () => [row({ load1: 2, role: 'worker', isolated: null }, '2026-01-01T00:01:00.000Z')]);
      appendFileSync(ledger, `${JSON.stringify({ ...row({ isolated: 'disk' }, when), by: 'GUARDIAN' })}\n`);
      for (const world of [foldWorld(readResourceLedger(ledger), new Date(at)), foldWorld(readResourceLedgerShared(ledger), new Date(at)), readWorldView(ledger, new Date(at))]) {
        expect(world.actors[0]!.meta).toMatchObject({ isolated: 'disk', load1: 2, role: 'worker' });
      }
      const next = row({ load1: 3, role: 'worker' }, '2026-01-01T00:03:00.000Z');
      recordWorldEventsWith(ledger, () => [next]);
      expect(readWorldView(ledger, new Date(at)).actors[0]!.meta).toMatchObject({ isolated: 'disk', load1: 3 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('held rows of another ledger file are not laid over this one', () => {
  const dir = mkdtempSync(join(scratch, 'held-replaced-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    writeFileSync(`${ledger}.new`, readFileSync(ledger));
    renameSync(`${ledger}.new`, ledger);
    expect(readWorldView(ledger, new Date(at)).actors[0]!.meta.load1).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('compaction keeps the held file and the overlaid world unchanged', () => {
  const dir = mkdtempSync(join(scratch, 'held-compact-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    appendFileSync(ledger, allocation.map(event => `${JSON.stringify(event)}\n`).join(''));
    const now = new Date('2026-12-06T06:00:00.000Z');
    const before = readWorldView(ledger, now), held = readHeldRows(ledger);
    const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
    expect(compactResourceLedger(ledger, { ...policy, minBytes: 0 }, now).outcome).toBe('compacted');
    expect(held).toHaveLength(1);
    expect(readHeldRows(ledger)).toEqual(held);
    expect(readWorldView(ledger, now)).toEqual(before);
    expect(foldWorld(readResourceLedgerShared(ledger), now)).toEqual(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failure right after the exchange loses no row, says so, and the next run puts the held rows in place', () => {
  for (const meanwhile of ['nothing', 'a newer measurement', 'a small ledger'] as const) {
    const dir = mkdtempSync(join(scratch, 'held-exchange-'));
    try {
      const ledger = join(dir, 'events.jsonl'), now = new Date('2026-12-06T06:00:00.000Z');
      recordWorldEventsWith(ledger, () => [row({ load1: 1, diskFreeGb: 9 })]);
      recordWorldEventsWith(ledger, () => [row({ load1: 2, diskFreeGb: 8 }, '2026-01-01T00:01:00.000Z')]);
      const old = allocation.map(event => JSON.stringify(event));
      appendFileSync(ledger, [...old, old[0]].map(line => `${line}\n`).join(''));   // one row stands twice
      const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(Boolean);
      const before = lines(ledger).sort(), held = readHeldRows(ledger);
      expect(held).toHaveLength(1);
      const policy = { ...parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')), minBytes: 0 };
      const broken = compactResourceLedger(ledger, policy, now, { exchanged: () => { throw new Error('disk full'); } });
      expect(broken).toMatchObject({ outcome: 'compacted', heldRows: 'not written', why: 'exchanged, held rows not written: disk full', movedRows: 4 });
      expect(lines(broken.segment!)).toHaveLength(4);
      expect([...lines(broken.segment!), ...lines(ledger)].sort()).toEqual(before);   // each row as often as before
      expect(readHeldRows(ledger)).toEqual(held);   // readers see them while they wait
      const newer = meanwhile === 'a newer measurement';
      if (newer) recordWorldEventsWith(ledger, () => [row({ load1: 3 }, '2026-01-01T00:02:00.000Z')]);
      const next = compactResourceLedger(ledger, meanwhile === 'a small ledger' ? { ...policy, minBytes: 1e9 } : policy, now);
      expect(next).toMatchObject({ outcome: meanwhile === 'a small ledger' ? 'skipped' : 'nothing', heldRows: 'written' });
      expect(readWorldView(ledger, now).actors[0]!.meta).toMatchObject({ load1: newer ? 3 : 2, diskFreeGb: 8 });
      expect([...lines(broken.segment!), ...lines(ledger)].sort()).toEqual(before);
      expect(readdirSync(dir).filter(name => name.includes('.next') || name.includes('.tmp'))).toEqual([]);
      expect(compactResourceLedger(ledger, policy, now).heldRows).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('held rows that cannot be prepared stop the run before the exchange: the ledger stays the same file', () => {
  const dir = mkdtempSync(join(scratch, 'held-prepare-'));
  try {
    const ledger = join(dir, 'events.jsonl'), now = new Date('2026-12-06T06:00:00.000Z');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    appendFileSync(ledger, allocation.map(event => `${JSON.stringify(event)}\n`).join(''));
    const state = () => [readFileSync(ledger, 'utf8'), statSync(ledger).ino, readHeldRows(ledger)];
    const before = state(), blocked = `${ledger}.held.json.next`;
    const policy = { ...parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')), minBytes: 0 };
    const report = compactResourceLedger(ledger, policy, now, { beforeLock: () => mkdirSync(blocked) });   // a folder there: the write fails for real
    expect(report.outcome).toBe('error');
    expect(state()).toEqual(before);
    expect(readdirSync(join(dir, 'archive'))).toEqual([]);
    rmSync(blocked, { recursive: true });
    expect(compactResourceLedger(ledger, policy, now)).toMatchObject({ outcome: 'compacted', heldRows: 'written', movedRows: 3 });
    expect(readHeldRows(ledger)).toEqual(before[2] as WorldActorEvent[]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('two processes measuring the same host keep both updates', async () => {
  const dir = mkdtempSync(join(scratch, 'held-race-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1, bodyRoom: { at, used: 1 } })]);
    const atNext = '2026-01-01T00:01:00.000Z';
    const updates = [
      row({ load1: 2 }, atNext),
      { ...row({ bodyRoom: { at: atNext, used: 2 } }, atNext), by: 'loop:guardian/body-room' },
    ];
    const script = 'const m=await import(process.argv[1]);const row=JSON.parse(process.argv[3]);m.recordWorldEventsWith(process.argv[2],()=>[row]);';
    const moduleUrl = new URL('./resource-ledger.ts', import.meta.url).href;
    const children = updates.map(update => Bun.spawn([process.execPath, '-e', script, moduleUrl, ledger, JSON.stringify(update)], { stdout: 'pipe', stderr: 'pipe' }));
    expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0]);
    const host = readWorldView(ledger, new Date(atNext)).actors[0]!;
    expect(host.meta.load1).toBe(2);
    expect(host.meta.bodyRoom).toEqual({ at: atNext, used: 2 });
    expect(readFileSync(ledger, 'utf8').trim().split('\n')).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('observation and kind readers overlay held host rows only for world-actor', () => {
  const dir = mkdtempSync(join(scratch, 'held-other-readers-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    recordWorldEventsWith(ledger, () => [row({ load1: 1 })]);
    recordWorldEventsWith(ledger, () => [row({ load1: 2 }, '2026-01-01T00:01:00.000Z')]);
    const expected = foldWorld(readResourceLedger(ledger), new Date(at));
    expect(foldWorld(readResourceLedgerWithObservations(ledger).events, new Date(at))).toEqual(expected);
    expect(foldWorld(readResourceLedgerKinds(['world-actor'], ledger), new Date(at))).toEqual(expected);
    expect(readResourceLedgerKinds(['alloc.reserve'], ledger)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('measurement paths are ignored but readiness verdicts are not', () => {
  const original = row({ load1: 1, readiness: { verdict: 'pass', checks: { probe: { at, elapsedMs: 1, result: 'pass' } } } });
  const host = foldWorld([original], new Date(at)).actors[0]!;
  expect(isMeasurementOnly(row({ load1: 2, readiness: { verdict: 'pass', checks: { probe: { at: '2026-01-01T00:01:00.000Z', elapsedMs: 2, result: 'pass' } } } }), host)).toBe(true);
  expect(isMeasurementOnly(row({ readiness: { verdict: 'fail', checks: { probe: { at, elapsedMs: 2, result: 'fail' } } } }), host)).toBe(false);
  expect(isMeasurementOnly(original, undefined)).toBe(false);
});

test('held rows round trip, malformed rows fall back and overwritten keys are masked', () => {
  const dir = mkdtempSync(join(scratch, 'held-rows-'));
  try {
    const ledger = join(dir, 'events.jsonl');
    const held = row({ load1: 1, role: 'old' });
    writeFileSync(ledger, '');
    writeHeldRows(ledger, [held]);
    expect(readHeldRows(ledger)).toEqual([held]);
    const masked = maskHeldRow(held, row({ role: 'new' }, '2026-01-01T00:01:00.000Z'));
    expect(masked.actor.meta).toEqual({ load1: 1 });
    writeFileSync(`${ledger}.held.json`, '[');
    expect(readHeldRows(ledger)).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
