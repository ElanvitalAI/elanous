// FU-MAIN-356E3F7B0A8A3C19DE7C — RECOVERY test failure F58AB958C1900DFE2D17-115 (release 0.4.23).
// The failure id is sha256(['test', testId, testId]) from recordFailure (known-test-repair feeds that key).
// On this main the only declared test with that identity already passes, so the issue closes with test
// evidence and no product change. The scene drives the REAL recovery intake and the REAL conductor harvest
// inside ctx.universeRoot. Expected ids and the pass line are literals, not values read back from the product.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TEST_FILE = 'src/ux-sim/sim-world/supervisors/goal-guardian-spot-oscillation-proof.test.ts';
const TEST_NAME = 'GOAL-GUARDIAN-SPOT-OSCILLATION-PROOF warms once and drains in steps';
const TEST_ID = TEST_FILE + ' > ' + TEST_NAME;
const FAILURE = 'F58AB958C1900DFE2D17'; // sha256(['test', TEST_ID, TEST_ID]) prefix, computed outside the product
const CELL = 'FU-MAIN-356E3F7B0A8A3C19DE7C';
// The pinned board of this sim universe (independent literal; failure-inbox reads root/release/current-board.json).
const BOARD = '0.4.25';
const MAIN_SHA = 'edcba8720f'.padEnd(40, '0');
const PASS_LINE = ' 1 pass\n 0 fail';
const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL,
    title: 'RECOVERY failure F58AB958C1900DFE2D17-115 is already green on main and closes without a PR',
    async run(ctx) {
      const root = ctx.universeRoot;
      mkdirSync(join(root, 'release'), { recursive: true });
      writeFileSync(join(root, 'release', 'current-board.json'), JSON.stringify({
        current: BOARD, previous: '0.4.24', flippedAt: '2026-12-21T00:00:00.000Z', by: 'sim', cause: 'sim universe board', seq: 1,
      }));
      const report = join(root, 'focused-test.xml');
      const ran = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile=' + report, TEST_FILE], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
      const out = (ran.stdout ?? '') + (ran.stderr ?? '');
      const xml = existsSync(report) ? readFileSync(report, 'utf8') : '';
      ctx.recorder.event('focused', { status: ran.status, out, xml });
      if (ran.status !== 0 || !out.includes(PASS_LINE) || !xml.includes('name="' + TEST_NAME + '"') || !xml.includes('name="' + TEST_FILE + '"')) {
        return simWorldFailure(`Named test must pass once with no failures; expected status 0, 1 pass and named JUnit case, observed status ${ran.status}, pass counts ${JSON.stringify(out.match(/\d+ (?:pass|fail)/g))}, named case ${xml.includes('name="' + TEST_NAME + '"')}.\n${out}`, 'named test is not green on main — fix it instead of closing');
      }

      const at = Date.parse('2026-12-21T12:00:00.000Z');
      const opened = await submitFailure(TEST_ID, { kind: 'test', ref: TEST_ID, goalId: CELL, by: 'RECOVERY' }, root, at);
      const ticket = opened.id;
      ctx.recorder.event('opened', { ticket });
      if (ticket !== FAILURE + '-0') return simWorldFailure(`Wrong failure id: expected ${FAILURE}-0, observed ${ticket}.`, 'failure id is not the reported F58AB958C1900DFE2D17 row');

      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-recovery', paths: { local: { 'main-red': 'mission' }, spot: {} }, limited: {} }));
      const launches: string[] = [];
      const unexpected = (): never => { throw Error('unexpected conductor port'); };
      const fleet: ConductorPorts = {
        failureFacts: liveGoalFactPorts(root).failureFacts,
        boards: () => [BOARD], boardList: () => [], openRepairs: () => [], throughput: () => ({ lands: null, target: null }),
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
      const placement = nodePlace(deps);
      ctx.recorder.event('placed', { placement, launches: launches.length, goal: readLedger({ dir }).goals[CELL]?.status });
      if (launches.length !== 1 || !launches[0]!.includes('CHILD_RESULT ' + CELL + ' pr=none test-green')) {
        return simWorldFailure(`Wrong recovery launch: expected one test-green close prompt for ${CELL}, observed ${launches.length} launches with prompt ${JSON.stringify(launches[0] ?? null)}.`, 'recovery did not ask for a test-green close without a PR');
      }
      const goal = readLedger({ dir }).goals[CELL];
      if (!goal || goal.version !== BOARD || goal.pr || goal.kind !== 'main-red' || !goal.title.includes(FAILURE)) {
        return simWorldFailure(`Wrong recovery goal: expected board ${BOARD}, no PR, main-red and title containing ${FAILURE}; observed ${JSON.stringify({ version: goal?.version, pr: goal?.pr ?? null, kind: goal?.kind, title: goal?.title })}.`, 'goal left the recovery lane for the reported failure');
      }

      // Exercise the failure and PR paths in isolated copies of the real placed ledger.
      const retryDir = join(root, 'retry-conductor');
      cpSync(dir, retryDir, { recursive: true });
      const retry = { ...deps, dir: retryDir };
      const oldBatch = readLedger(retry).goals[CELL]?.batch;
      nodeHarvest({ ...retry, ports: { ...fleet, readMission: () => ({ status: 'failed', summary: 'Error: agent exited with code 1: max turns' }) } });
      nodeAutopsy(retry);
      nodePlace(retry);
      const replaced = readLedger(retry).goals[CELL];
      const relaunches: number = launches.length;
      if (replaced?.status !== 'placed' || !replaced.batch || replaced.batch === oldBatch || relaunches !== 2) {
        return simWorldFailure(`Failed capsule was not replaced: expected placed in a new batch and 2 launches; observed status ${replaced?.status}, old batch ${oldBatch}, new batch ${replaced?.batch}, launches ${launches.length}.`, 'E1 replacement failed');
      }

      const prDir = join(root, 'pr-conductor');
      cpSync(dir, prDir, { recursive: true });
      const prDeps = { ...deps, dir: prDir };
      const pr = 49859;
      const viewed: number[] = [];
      nodeHarvest({ ...prDeps, ports: { ...fleet, prView: n => { viewed.push(n); return { state: 'OPEN', head: MAIN_SHA, base: 'main' } as never; },
        readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${CELL} pr=${pr} head=${MAIN_SHA}` }) } });
      const prLedger = readLedger(prDeps);
      const prGoal = prLedger.goals[CELL];
      if (prGoal?.pr !== pr || prGoal.status !== 'done' || prLedger.pregates[String(pr)]?.state !== 'queued' || !viewed.includes(pr)) {
        return simWorldFailure(`Open PR was not harvested: expected viewed PR ${pr}, status done and queued pregate; observed views ${JSON.stringify(viewed)}, PR ${prGoal?.pr ?? 'none'}, status ${prGoal?.status}, pregate ${prLedger.pregates[String(pr)]?.state ?? 'none'}.`, 'U1 open PR harvest failed');
      }

      // E1: placed again after the first capsule failed. The ticket id stays pinned and its count rises.
      const again = (await submitFailure(TEST_ID, { kind: 'test', ref: TEST_ID, goalId: CELL, by: 'RECOVERY' }, root, at + 1)).id;
      const rows = failures(root);
      ctx.recorder.event('re-placed', { again, count: rows[0]?.count });
      if (again !== ticket || rows.length !== 1 || rows[0]!.count !== 2 || rows[0]!.goalId !== CELL) {
        return simWorldFailure(`Wrong repeated failure: expected ticket ${ticket}, one row, count 2 and goal ${CELL}; observed ${JSON.stringify({ again, rows: rows.length, count: rows[0]?.count, goal: rows[0]?.goalId })}.`, 're-placement did not keep the pinned failure');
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
        return simWorldFailure(`Green evidence did not close the failure: expected proof test green ${MAIN_SHA} 1 pass 0 fail and closed timestamp, observed proof ${JSON.stringify(closed?.proof ?? null)} and closed ${JSON.stringify(closed?.closed ?? null)}.`, 'green evidence did not close the failure');
      }
      if (harvested?.status !== 'done' || open !== undefined && open !== null) {
        return simWorldFailure(`Wrong green-test harvest: expected status done and no PR, observed status ${harvested?.status} and PR ${open ?? 'none'}.`, 'harvest opened or kept a PR for an already-green test');
      }
      return { ok: true };
    },
  },
];
