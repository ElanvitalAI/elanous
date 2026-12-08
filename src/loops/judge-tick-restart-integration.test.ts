// Registry-driven integration: simulated one-minute scheduler polling, real declaration, registry and butler state.
// This does not exercise the production cron, graph runner, or wall-clock timing.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../judge-butler/body.js';
import { fileMemory } from '../judge-butler/memory.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from './trigger-registry.js';
import type { ConditionProbes } from './trigger-conditions.js';

test('no-command E4 remains live across registry and file-memory restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-restart-integration-'));
  const stateRoot = join(root, 'state'); const seatState = join(root, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const base = Date.parse('2026-11-27T02:00:00Z'); const minute = 60_000; // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — restart scenario and 15-minute done-when
  let clock = base;
  let db = openTriggerRegistry(stateRoot);
  let memory = fileMemory(stateRoot);
  const cell = { id: 'WAIT-1', title: 'Check behavior', status: 'green', evidence: 'E4 대기 — E4 증거 명령 없음' };
  const reports: Array<{ at: string; noCommand: number }> = [];
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null, readJson: () => undefined, readLines: () => [],
    mtimeMs: p => { try { return statSync(p).mtimeMs; } catch { return null; } },
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [], installedVersion: async () => null,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState }, probes,
    runGraph: async (_decl, _input, runId) => {
      const ports: ButlerPorts = { memory, merged: new Set(), sign: () => { throw new Error('unexpected sign'); }, readCell: () => cell,
        freshFacts: () => new Map(), expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const report = await runTick({ now: new Date(clock), version: 'test', cells: [cell], prFacts: new Map(), holds: [], blocks: [], hands: [] }, ports);
      reports.push({ at: report.at, noCommand: report.e4.noCommand });
      // The real outer tick runner writes this heartbeat, not runTick itself; simulate that boundary here.
      const beat = join(stateRoot, 'loop-agents', 'judge-butler', 'last-tick.json');
      mkdirSync(join(stateRoot, 'loop-agents', 'judge-butler'), { recursive: true });
      writeFileSync(beat, JSON.stringify({ at: report.at })); utimesSync(beat, new Date(clock), new Date(clock));
      return { status: 'done', runId };
    },
    postCard: async () => 'card', scheduleAction: async () => {},
  };
  try {
    registerTrigger(db, readTriggerDecl('graphs/triggers/judge-butler.yaml', resolve(import.meta.dir, '../..')), { now: new Date(clock) });
    for (let m = 1; m <= 15; m++) { clock = base + m * minute; await tickTriggers(db, deps, { only: 'judge-butler' }); }
    expect(reports.length).toBeGreaterThanOrEqual(2); // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — restart scenario and 15-minute done-when
    const before = memory.readState().lastTickAt;
    db.close(); db = openTriggerRegistry(stateRoot); memory = fileMemory(stateRoot);
    expect(memory.readState().lastTickAt).toBe(before);
    for (let m = 16; m <= 31; m++) { clock = base + m * minute; await tickTriggers(db, deps, { only: 'judge-butler' }); }
    expect(reports.length).toBeGreaterThanOrEqual(4); // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — restart scenario and 15-minute done-when
    expect(reports.every(r => r.noCommand > 0)).toBe(true); // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — restart scenario and 15-minute done-when
    expect(memory.readState().lastTickAt).toBe(reports.at(-1)!.at);
    const fires = listFires(db, 'judge-butler', 100).map(f => Date.parse(f.dispatchedAt ?? '')).sort((a, b) => a - b);
    expect(fires).toEqual(reports.map(r => Date.parse(r.at)));
    for (let i = 1; i < fires.length; i++) expect(fires[i]! - fires[i - 1]!).toBeLessThanOrEqual(15 * minute); // 출처: #43795 JUDGE-BUTLER-E4-NOCOMMAND-STALL-2 — restart scenario and 15-minute done-when
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});
