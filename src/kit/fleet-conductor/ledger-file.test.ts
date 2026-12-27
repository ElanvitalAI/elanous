import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCards, nodeRead, nodeVerify, readLedger, releaseLock, type ConductorDeps } from './graph-nodes.js';
import { liveSupplyPickable } from '../supply-pickable/live.js';
import { mergeAcceptedGoalRows } from './ledger-file.js';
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
