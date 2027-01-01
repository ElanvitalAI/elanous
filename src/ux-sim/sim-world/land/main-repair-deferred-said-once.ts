// MAIN-REPAIR-DEFERRED-SAID-ONCE — A nameless main repair is deferred once per cell per day and asks for its test name.
// Drives nodePlace through the real fleet-conductor path against a fake host, mail door, and checklist door.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-REPAIR-DEFERRED-SAID-ONCE',
    title: 'A nameless main repair is deferred once per cell per day and asks for its test name',
    async run(ctx) {
      // source: src/kit/fleet-conductor/repair-stage.ts
      const stageValues = [['k_max', '1'], ['batch_floor', '1'], ['prs_per_slot', '1'], ['age_step_min', '60'], ['lend_max', '0']] as const;
      // source: 내부 문서 `OPERATIONS` · temporary SimKit lease
      const untilMs = Date.now() + 60_000;
      for (const [name, value] of stageValues) {
        const result = await setOpsValue({ key: `repair-stage.yaml#${name}`, value, by: 'OP', why: 'sim', untilMs }, { stateRoot: ctx.universeRoot });
        if (!result.ok) return { ok: false, reason: 'ops-value-failed', diff: result.error ?? `could not set ${name}` };
      }
      const dir = join(ctx.universeRoot, 'fleet', 'conductor');
      mkdirSync(dir, { recursive: true });
      const cells = Array.from({ length: 19 }, (_, index) => `FU-MAIN-NAMELESS-REPAIR-${String(index + 1).padStart(2, '0')}`);
      const first = new Date('2026-12-30T12:00:00Z');
      const goal = (cell: string): GoalRow => ({
        id: cell,
        version: '0.5.1',
        kind: 'main-red',
        world: 'land',
        priority: 'P2',
        title: 'A main repair without a failure name',
        done: 'The owner names the failing test',
        route: 'fleet' as GoalRow['route'],
        why: '',
        status: 'verified',
        attempts: 0,
        at: first.toISOString(),
        triedHosts: [],
        evidenceRecovered: true,
        owner: 'OP',
        goal: '',
      });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(cells.map(cell => [cell, goal(cell)])), batches: {}, pregates: {} }));

      const mailSubjects: string[] = [];
      const noteCalls: string[] = [];
      const policy = loadFleetConductorPolicy();
      const deps = (now: Date): ConductorDeps => ({
        dir,
        now,
        runId: `sim-${now.toISOString()}`,
        policy,
        deferLaunch: false,
        ports: {
          hosts: () => ['worker-1'],
          mail: (subject: string) => { mailSubjects.push(subject); return true; },
          noteMainRepair: (id: string) => { noteCalls.push(id); return true; },
          customerNames: () => [],
          cellBodies: () => new Map(),
          openPrs: () => [],
          boards: () => [],
          mainSubjects: () => [],
        } as unknown as ConductorPorts,
      });
      const readEvents = (): Array<Record<string, unknown>> => readFileSync(join(dir, 'events.jsonl'), 'utf8')
        .trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
      const place = (now: Date): void => {
        const serverMarkers = ['ELANOUS_HARNESS_ENTRANCE', 'FLEET_BATCH_WORK', 'ELANOUS_CAPSULE_PROD_DISPATCH'] as const;
        const previous = Object.fromEntries(serverMarkers.map(name => [name, process.env[name]]));
        for (const name of serverMarkers) delete process.env[name];
        try { nodePlace(deps(now)); } finally {
          for (const name of serverMarkers) {
            if (previous[name] === undefined) delete process.env[name];
            else process.env[name] = previous[name];
          }
        }
      };

      // Two refill rounds on the same day enter the real placement path with the same nameless cell.
      place(first);
      place(new Date('2026-12-30T12:05:00Z'));
      const sameDay = readEvents().filter(row => row.kind === 'main-repair-deferred' && row.day === '2026-12-30');
      assert.equal(sameDay.length, cells.length, 'C1: refill rounds must leave one deferred row per cell on one day');
      assert.equal(new Set(sameDay.map(row => row.cell)).size, cells.length, 'C1: every nameless cell must be represented once');
      assert.equal(mailSubjects.length, cells.length, 'C1: each owner must receive one request for the missing test name');
      assert.equal(noteCalls.length, cells.length, 'C1: each checklist must be updated once with the request');

      // The next day is a new daily window, while adding the test name lets the next round key the repair.
      const nextDay = new Date('2026-12-31T12:00:00Z');
      const nextLedger = readLedger(deps(nextDay));
      nextLedger.goals[cells[0]!]!.goal = 'Task: Test identifier (data only) "src/kit/fleet-conductor/graph-nodes.test.ts > named repair"';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(nextLedger));
      place(nextDay);
      const firstCellRows = readEvents().filter(row => row.kind === 'main-repair-deferred' && row.cell === cells[0]);
      assert.equal(firstCellRows.length, 1, 'E1: a named test starts the next round instead of being deferred again');
      assert.equal(readLedger(deps(nextDay)).goals[cells[0]!]!.repairKey !== undefined, true, 'E1: the named test must key the main repair');
      const stillNamelessRows = readEvents().filter(row => row.kind === 'main-repair-deferred' && row.cell === cells[1]);
      assert.equal(stillNamelessRows.length, 2, 'E1: a still-nameless cell gets one new daily request');

      ctx.recorder.event('main-repair-deferred-said-once', {
        sameDayDeferredRows: sameDay.length,
        sameDayOwnerRequests: mailSubjects.length,
        sameDayChecklistNotes: noteCalls.length,
        nextDayDeferredRows: stillNamelessRows.length,
      });
      return { ok: true };
    },
  },
];
