// FU-MAIN-356E3F7B0A8A3C19DE7C — RECOVERY test failure F58AB958C1900DFE2D17-115 (release 0.4.23).
// The failure id is sha256(['test', testId, testId]) from recordFailure (known-test-repair feeds that key).
// On this main the only declared test with that identity already passes, so the issue closes with test
// evidence and no product change. The scene drives the REAL recovery intake and the REAL conductor harvest
// inside ctx.universeRoot. Expected ids and the pass line are literals, not values read back from the product.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/ux-sim/sim-world/supervisors/goal-guardian-spot-oscillation-proof.test.ts';
const TEST_NAME = 'GOAL-GUARDIAN-SPOT-OSCILLATION-PROOF warms once and drains in steps';
const TEST_ID = TEST_FILE + ' > ' + TEST_NAME;
const FAILURE = 'F58AB958C1900DFE2D17'; // sha256(['test', TEST_ID, TEST_ID]) prefix, computed outside the product
const CELL = 'FU-MAIN-356E3F7B0A8A3C19DE7C';
// 0.4.23's cut is done, so the working board the recovery inbox registers on is the next one.
const BOARD = '0.4.24';
const MAIN_SHA = 'edcba8720f'.padEnd(40, '0');
const PASS_LINE = ' 1 pass\n 0 fail';
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'RECOVERY failure F58AB958C1900DFE2D17-115 is already green on main and closes without a PR',
    async run(ctx) {
      const root = ctx.universeRoot;
      const ran = spawnSync(process.execPath, ['test', TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
      const out = (ran.stdout ?? '') + (ran.stderr ?? '');
      ctx.recorder.event('focused', { status: ran.status, out });
      if (ran.status !== 0 || !out.includes(PASS_LINE) || !out.includes('(pass) ' + TEST_NAME)) {
        return simWorldFailure(out.slice(-400) || String(ran.error ?? ran.status), 'named test is not green on main — fix it instead of closing');
      }

      const at = Date.parse('2026-12-21T12:00:00.000Z');
      const opened = await submitFailure(TEST_ID, { kind: 'test', ref: TEST_ID, goalId: CELL, by: 'RECOVERY' }, root, at);
      const ticket = opened.id;
      ctx.recorder.event('opened', { ticket });
      if (ticket !== FAILURE + '-0') return simWorldFailure(ticket, 'failure id is not the reported F58AB958C1900DFE2D17 row');

      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-recovery', paths: { local: { 'main-red': 'mission' }, spot: {} }, limited: {} }));
      const launches: string[] = [];
      const unexpected = (): never => { throw Error('unexpected conductor port'); };
      const fleet: ConductorPorts = {
        boards: () => [BOARD], boardList: () => [], throughput: () => ({ lands: null, target: null }),
        boardSet: () => false, brain: async () => null, hosts: () => ['sim-host'],
        accountPin: () => ({ account: null, why: 'sim' }), launch: unexpected, readBatch: unexpected,
        pregateStart: unexpected, pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => true,
        preemptible: () => false,
        missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: true, relayEnabled: false, relayUrl: null }),
        launchMission: (_host, _batch, goal) => { launches.push(goal); return { ok: true, id: 'sim-recovery' }; },
      };
      const deps = { dir, now: new Date(at), policy: loadFleetConductorPolicy(), ports: fleet, runId: 'sim-recovery' };
      await sweepFailures(root, at, { brain: async () => 'P0 medium STRUCTURAL', register: (version) => {
        if (version !== BOARD) throw Error('recovery registered on ' + version);
      } });
      nodePlace(deps);
      ctx.recorder.event('placed', { launches: launches.length, goal: readLedger({ dir }).goals[CELL]?.status });
      if (launches.length !== 1 || !launches[0]!.includes('CHILD_RESULT ' + CELL + ' pr=none test-green')) {
        return simWorldFailure(String(launches.length), 'recovery did not ask for a test-green close without a PR');
      }
      const goal = readLedger({ dir }).goals[CELL];
      if (!goal || goal.version !== BOARD || goal.pr || goal.kind !== 'main-red' || !goal.title.includes(FAILURE)) {
        return simWorldFailure(JSON.stringify({ version: goal?.version, pr: goal?.pr, kind: goal?.kind, title: goal?.title }), 'goal left the recovery lane for the reported failure');
      }

      // E1: placed again after the first capsule failed. The ticket id stays pinned and its count rises.
      const again = (await submitFailure(TEST_ID, { kind: 'test', ref: TEST_ID, goalId: CELL, by: 'RECOVERY' }, root, at + 1)).id;
      const rows = failures(root);
      ctx.recorder.event('re-placed', { again, count: rows[0]?.count });
      if (again !== ticket || rows.length !== 1 || rows[0]!.count !== 2 || rows[0]!.goalId !== CELL) {
        return simWorldFailure(JSON.stringify({ again, rows: rows.length, count: rows[0]?.count }), 're-placement did not keep the pinned failure');
      }

      // U1: the conductor harvests the cell while its PR is open, and closes it from the green measurement with no new PR.
      nodeHarvest({ ...deps, ports: { ...fleet, readMission: () => ({ status: 'done', testedGreen: true,
        summary: 'CHILD_RESULT ' + CELL + ' pr=none test-green ' + MAIN_SHA + ' 1 pass 0 fail' }) } });
      await sweepFailures(root, at + 2);
      const closed = failures(root)[0];
      const harvested = readLedger({ dir }).goals[CELL];
      const open = harvested?.pr;
      ctx.recorder.event('harvested', { proof: closed?.proof, status: harvested?.status, pr: open ?? null });
      if (closed?.proof !== 'test green ' + MAIN_SHA + ' 1 pass 0 fail' || closed.closed === undefined) {
        return simWorldFailure(String(closed?.proof), 'green evidence did not close the failure');
      }
      if (harvested?.status !== 'done' || open !== undefined && open !== null) {
        return simWorldFailure(JSON.stringify({ status: harvested?.status, pr: open }), 'harvest opened or kept a PR for an already-green test');
      }
      return { ok: true };
    },
  },
];
