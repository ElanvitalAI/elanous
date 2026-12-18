import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';

import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Poll the shipped trigger with unchanged inputs. Only the registry chooses when to dispatch.
export async function restartCadence(root: string) {
  const stateRoot = join(root, 'state'); const seatState = join(root, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const base = Date.parse('2026-11-27T02:00:00Z'); const minute = 60_000;
  let clock = base;
  let db = openTriggerRegistry(stateRoot);
  const reopened: (string | null)[] = [];
  const cell = { id: 'WAIT-1', title: 'Check behavior', status: 'green', evidence: 'E4 대기 — E4 증거 명령 없음' };
  const reports: Array<{ at: string; noCommand: number }> = [];
  const probes: ConditionProbes = {
    now: () => new Date(clock), watch: async () => null, readJson: () => undefined, readLines: () => [],
    mtimeMs: () => null,
    cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
    publishedVersions: async () => [], installedVersion: async () => null,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState }, probes,
    runGraph: async (_decl, _input, runId) => {
      const memory = fileMemory(stateRoot);
      reopened.push(memory.readState().lastTickAt);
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
    registerTrigger(db, readTriggerDecl('graphs/triggers/judge-butler.yaml', resolve(import.meta.dir, '../../../..')), { now: new Date(clock) });
    for (let m = 1; m <= 31; m++) {
      if (m === 16) {
        db.close();
        db = openTriggerRegistry(stateRoot);
      }
      clock = base + m * minute;
      await tickTriggers(db, deps, { only: 'judge-butler' });
    }
    const fires = listFires(db, 'judge-butler', 100).map(f => f.dispatchedAt ?? '').sort();
    return { fires, reports, reopened, last: fileMemory(stateRoot).readState().lastTickAt };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-E4-NOCOMMAND-STALL-2',
  title: 'Judge ticks stay within fifteen minutes across restarts',
  async run(ctx) {
    const result = await restartCadence(ctx.universeRoot);
    const { fires, reports, reopened, last } = result;
    ctx.recorder.event('judge.restart', result);
    const restart = '2026-11-27T02:16:00.000Z';
    if (fires.length < 4 || fires[0]! >= restart || fires.at(-1)! < restart ||
        reports.length !== fires.length || last !== fires.at(-1) ||
        reports.some((r, i) => r.at !== fires[i] || r.noCommand !== 1 || reopened[i] !== (fires[i - 1] ?? null))) {
      return simWorldFailure(JSON.stringify(result), 'Restart lost a journaled tick or no-command observation');
    }
    for (let i = 1; i < fires.length; i++) {
      const gap = Date.parse(fires[i]!) - Date.parse(fires[i - 1]!);
      if (!(gap > 0 && gap <= 900_000)) return simWorldFailure(JSON.stringify(fires), 'Invalid judge tick gap');
    }
    return { ok: true };
  },
}];
