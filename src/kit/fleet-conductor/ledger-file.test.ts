import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCards, nodeRead, nodeVerify, readLedger, releaseLock, type ConductorDeps, type ConductorPorts } from './graph-nodes.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';
import { liveSupplyPickable } from '../supply-pickable/live.js';
import { conductorLedgerIsWhole, mergeAcceptedGoalRows, readConductorLedger, writeConductorLedger } from './ledger-file.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/accepted-goal-never-vanishes.js';

test('a stale save keeps an accepted ask row already written by intake', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-ledger-merge-'));
  try {
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify({ goals: { 'ASK-1': { id: 'ASK-1', askRunId: 'run-1', status: 'verified', at: '2026-12-26T00:00:02Z' } } }));
    const stale = { OTHER: { id: 'OTHER', status: 'verified', at: '2026-12-26T00:00:01Z' } };
    expect(Object.keys(mergeAcceptedGoalRows(file, stale))).toEqual(['OTHER', 'ASK-1']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('accepted invalid goal stays rejected after real verification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-verify-'));
  try {
    const at = '2026-12-26T00:00:00.000Z';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { ASK: { id: 'ASK', askRunId: 'run-1', status: 'written', goal: 'invalid', at, progressAt: at } } }));
    const deps = { dir, runId: 'test', now: new Date(at), policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
    expect(nodeVerify(deps).fail).toEqual(['ASK']);
    expect(readLedger(deps).goals.ASK.status).toBe('card');
    expect(readLedger(deps).goals.ASK.rejected?.cause).toBeTruthy();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('accepted card remains carded and is not sent twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-cards-'));
  try {
    const at = '2026-12-26T00:00:00.000Z';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { ASK: { id: 'ASK', askRunId: 'run-1', status: 'card', route: 'goal', attempts: Number(false), at, progressAt: at } } }));
    const sent: string[] = [];
    const deps = { dir, runId: 'test', now: new Date(at), policy: loadFleetConductorPolicy(), ports: { mail: (id: string) => sent.push(id) } } as unknown as ConductorDeps;
    expect(nodeCards(deps).cards).toEqual(['ASK']);
    expect(readLedger(deps).goals.ASK.status).toBe('carded');
    expect(nodeCards(deps).cards).toEqual([]);
    expect(sent).toEqual(['fleet-card:ASK:0']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('merged accepted goal scene runs both sides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: dir, readProduct() {}, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable ledger is never treated as an empty first run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-ledger-'));
  try {
    expect(readLedger({ dir }).goals).toEqual({});
    const file = join(dir, 'ledger.json');
    for (const broken of ['{broken', 'null', '[]']) {
      writeFileSync(file, broken);
      expect(() => readLedger({ dir })).toThrow('Unreadable conductor ledger');
      expect(readFileSync(file, 'utf8')).toBe(broken);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nodeRead replaces stale supply with an unread result without changing a corrupt ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conductor-unread-supply-'));
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-26T00:00:00.000Z');
  const deps = { dir, runId: 'test', now, policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
  try {
    const ledger = join(dir, 'ledger.json');
    for (const broken of ['{broken', 'null', '[]']) {
      writeFileSync(ledger, broken);
      writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), capacity: { room: 1 }, candidates: [{ id: 'STALE' }], supply: { at: now.toISOString(), read: true, pickable: 10 } }));
      expect(await nodeRead(deps)).toEqual({ outcome: 'error', why: 'ledger-unreadable' });
      expect(readFileSync(ledger, 'utf8')).toBe(broken);
      expect(() => readLedger(deps)).toThrow('Unreadable conductor ledger');
      const candidates = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
      expect(candidates.candidates).toEqual([]);
      expect(candidates.supply).toMatchObject({ read: false, pickable: null, unread: 'ledger-unreadable' });
      // source: #59914 — test policy input for unread supply check
      expect(liveSupplyPickable(root, +now, { floor: 1, freshMin: 60 })).toMatchObject({ pickableGoals: null, pickablePerIdle: null, why: 'fleet conductor ledger unreadable' });
    }
  } finally { releaseLock(deps); rmSync(root, { recursive: true, force: true }); }
});

test('nodeRead records supply unread and never overwrites or places over a corrupt ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conductor-read-corrupt-'));
  try {
    const file = join(dir, 'ledger.json');
    const broken = '{"goals": {"TORN-A": ';
    writeFileSync(file, broken);
    const ports = {
      boards: () => ['0.4.28'], throughput: () => ({ lands: 10, target: 30 }),
      boardList: () => [{ id: 'CELL-1', title: 'CELL-1', status: 'yellow', priority: 'P0', doneCriterion: 'works', contract: simCellContract('CELL-1') }],
      boardSet: () => true, brain: async () => null, hosts: () => ['h1'], preemptible: () => true,
      accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'ok' }),
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    await nodeRead({ dir, now: new Date('2026-12-25T00:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'test-corrupt' });
    expect(readFileSync(file, 'utf8')).toBe(broken);
    const cand = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
    expect(cand.candidates).toEqual([]);
    expect(cand.supply).toMatchObject({ read: false, unread: 'ledger-unreadable', pickable: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** While `fn` runs the file can be looked at but not read. */
const closed = <T,>(file: string, fn: () => T): T => { chmodSync(file, 0); try { return fn(); } finally { chmodSync(file, 0o600); } };
const place = () => { const dir = mkdtempSync(join(tmpdir(), 'ledger-once-')); return { dir, file: join(dir, 'ledger.json') }; };
interface GoalLike { status: string; askRunId?: string; at?: string; progressAt?: string }
const rows: Record<string, GoalLike> = { OLD: { status: 'done' }, ASK: { status: 'queued', askRunId: 'r1', at: '2026-12-28T10:00:00Z' } };

test.skipIf(process.getuid?.() === 0)('a file this process read or wrote is not read again, and a new one is', () => {
  const { dir, file } = place();
  try {
    writeFileSync(file, JSON.stringify({ goals: rows }));
    expect(conductorLedgerIsWhole(file)).toBe(true);
    const first = closed(file, () => readConductorLedger(file));   // the object of the look
    expect<unknown>(first.goals).toEqual(rows);
    expect(() => closed(file, () => readConductorLedger(file))).toThrow(/Unreadable/u);   // given away once: the next read has an object of its own
    const second = readConductorLedger(file);
    expect(second).not.toBe(first);
    const mine = second.goals as unknown as Record<string, GoalLike>;
    expect(closed(file, () => mergeAcceptedGoalRows(file, mine))).toEqual(rows);
    const moved: Record<string, GoalLike> = { ...mine, ASK: { ...mine.ASK!, status: 'placed', progressAt: '2026-12-28T11:00:00Z' } };
    writeConductorLedger(file, { goals: moved });
    expect(closed(file, () => [conductorLedgerIsWhole(file), mergeAcceptedGoalRows(file, moved)])).toEqual([true, moved]);
    expect(mergeAcceptedGoalRows(file, rows)).toEqual(moved);   // an older copy of the row: the file is asked and wins
    // another process puts a goal there meanwhile
    writeFileSync(`${file}.x`, JSON.stringify({ goals: { ...moved, NEW: { status: 'queued', askRunId: 'r2', at: '2026-12-28T12:00:00Z' } } })); renameSync(`${file}.x`, file);
    expect(Object.keys(mergeAcceptedGoalRows(file, moved))).toEqual(['OLD', 'ASK', 'NEW']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a look that nobody followed is dropped, and a broken file is never whole', async () => {
  const { dir, file } = place();
  try {
    writeFileSync(file, JSON.stringify({ goals: rows }));
    expect(conductorLedgerIsWhole(file)).toBe(true);
    await Promise.resolve();
    writeFileSync(file, '{"goals":'); expect(() => conductorLedgerIsWhole(file)).toThrow(); expect(() => readConductorLedger(file)).toThrow(/Unreadable/u);
    writeFileSync(file, '{"goals":[]}'); expect(conductorLedgerIsWhole(file)).toBe(false); expect(conductorLedgerIsWhole(file)).toBe(false);
    rmSync(file); expect(() => conductorLedgerIsWhole(file)).toThrow(/ENOENT/u); expect(readConductorLedger(file)).toEqual({});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a save that changes nothing leaves the file as it is, and any change is written', () => {
  const { dir, file } = place();
  try {
    const at = () => statSync(file).ino, l = { goals: { ...rows }, batches: {} };
    writeConductorLedger(file, l); const first = at();
    utimesSync(file, 1, 1); writeConductorLedger(file, readConductorLedger(file)); expect(at()).toBe(first);
    expect(statSync(file).mtimeMs).toBeGreaterThan(Date.now() - 60_000);   // the save is still seen: its time is a sign of life
    utimesSync(file, 1, 1); writeConductorLedger(file, readConductorLedger(file)); writeConductorLedger(file, l); expect(at()).toBe(first);
    writeConductorLedger(file, readConductorLedger(file)); expect(at()).toBe(first);   // the same after a read
    l.goals.OLD = { status: 'card' }; writeConductorLedger(file, l); const second = at();
    expect(second).not.toBe(first); expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(l)}\n`);
    // another process put another text there: the old one is written again, although this process wrote it last
    writeFileSync(`${file}.x`, JSON.stringify({ goals: {} })); renameSync(`${file}.x`, file);
    writeConductorLedger(file, l); expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(l)}\n`);
    rmSync(file); writeConductorLedger(file, l); expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(l)}\n`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
