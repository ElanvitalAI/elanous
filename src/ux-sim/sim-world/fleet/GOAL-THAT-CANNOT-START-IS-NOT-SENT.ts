// GOAL-THAT-CANNOT-START-IS-NOT-SENT — a goal whose contract the launch lint will refuse is refused at headquarters
// before it takes a place, goes once to the author road with the lint words, and on a second refusal with the same words
// waits as one case with the others of that kind.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  liveDeps,
  loadFleetConductorPolicy,
  nodePlace,
  nodeVerify,
  nodeWrite,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import { loadRefillPolicy, refillTick, type RefillPorts } from '../../../kit/supply-refill/index.js';
import { askLaunchDoor, submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { RunLedgerEntry } from '../../../self-implement/run-ledger.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-27T15:42:00Z');

function makeGitRepo(root: string): { repo: string; bare: string } {
  const bare = join(root, 'origin.git');
  const work = join(root, 'work');
  const repo = join(root, 'hq');
  mkdirSync(bare, { recursive: true });
  mkdirSync(work, { recursive: true });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git(bare, 'init', '--bare', '-q');
  git(work, 'init', '-q', '-b', 'main');
  const put = (rel: string, text: string) => {
    mkdirSync(join(work, rel, '..'), { recursive: true });
    writeFileSync(join(work, rel), text);
  };
  put('src/target.ts', 'export const targetFn = () => 1;\n');
  put('src/target.test.ts', 'import { targetFn } from "./target.js";\nexport const ok = targetFn();\n');
  put('src/ux-sim/sim-world/fleet/BAD-SCENE.ts', 'export const simWorldScenarios = [{ id: "BAD-SCENE", title: "Bad", run: async () => ({ ok: true }) }];\n');
  put('src/ux-sim/worlds/packs/fleet/BAD-SCENE.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: BAD-SCENE\n    module: src/ux-sim/sim-world/fleet/BAD-SCENE.ts\n');
  put('src/ux-sim/sim-world/fleet/GOOD-SCENE.ts', 'import { targetFn } from "../../../target.js";\nexport const simWorldScenarios = [{ id: "GOOD-SCENE", title: "Good", run: async () => ({ ok: targetFn() === 1 }) }];\n');
  put('src/ux-sim/worlds/packs/fleet/GOOD-SCENE.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: GOOD-SCENE\n    module: src/ux-sim/sim-world/fleet/GOOD-SCENE.ts\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'initial');
  git(bare, 'fetch', '-q', work, 'main:refs/heads/main');
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  git(root, 'clone', '-q', bare, repo);
  return { repo, bare };
}

function goalDoc(id: string, sceneRef: string, status: 'exists' | 'new' = 'exists'): string {
  const proof = { kind: 'sim' as const, ref: sceneRef, status };
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    goal: id,
    sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim: 'Target works', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Boundary holds', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Scene runs', proof }],
  };
  return [
    `# ${id}`,
    '',
    'target paths: src/target.ts · src/target.test.ts',
    '',
    contractDocumentBlock(contract),
    '',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-THAT-CANNOT-START-IS-NOT-SENT',
  title: 'A goal that cannot start is refused before it takes a place',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = mkdtempSync(join(tmpdir(), 'goal-cannot-start-'));
    try {
      const { repo } = makeGitRepo(root);
      const stateDir = join(root, 'state');
      const conductorDir = join(stateDir, 'loop-agents', 'fleet-conductor');
      mkdirSync(conductorDir, { recursive: true });
      const incidentsFile = join(root, 'incidents.json');
      writeFileSync(incidentsFile, '[]');

      const loaded = loadFleetConductorPolicy();
      const policy = {
        ...loaded,
        ship: { ...loaded.ship, cwd: repo },
        yield: { ...loaded.yield, explorationShare: 0, missionRelay: true },
      };
      const live = liveDeps({ input: { vars: { stateRoot: stateDir, seatState: join(root, 'seat') } } }, { policy });

      const host = { hostname: 'pad-1', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 };
      let launches = 0;
      const prompts: string[] = [];
      let authorMode: 'bad' | 'good' = 'bad';
      const incidentsPort = () => liveIncidentIo(stateDir, () => {});

      const makeRow = (id: string, sceneRef: string, status: 'exists' | 'new' = 'exists'): GoalRow => ({
        id,
        version: '0.4.30',
        kind: 'implement',
        world: 'fleet',
        priority: 'P0',
        title: `Goal ${id}`,
        done: 'Target works',
        route: 'goal',
        why: '',
        status: 'verified',
        attempts: 0,
        at: NOW.toISOString(),
        triedHosts: [],
        files: ['src/target.ts', 'src/target.test.ts'],
        goal: goalDoc(id, sceneRef, status),
      });

      // C1: A goal whose scene does not import its targeted file is refused by the shipped door before a place is taken,
      // with the lint words; goes once to the author road with those words; refused a second time with the same words it waits
      // as one case with the others of that kind and is not sent again.
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
        goals: { G1: makeRow('G1', 'fleet/BAD-SCENE'), G2: makeRow('G2', 'fleet/BAD-SCENE') },
        batches: {},
        pregates: {},
      }));
      writeFileSync(join(conductorDir, 'execution.json'), JSON.stringify({
        run: 'sim',
        paths: { local: { implement: 'mission' }, spot: {} },
        limited: {},
      }));

      const ports: ConductorPorts = {
        boards: () => [],
        throughput: () => ({ lands: null, target: null }),
        boardList: () => [],
        boardSet: () => false,
        pregateStart: () => ({ ok: false, detail: 'not available in simulation' }),
        pregatePoll: () => null,
        prView: () => null,
        prReady: () => false,
        mail: () => false,
        capsulePreflight: (h, gs, b) => ({ ...live.ports.capsulePreflight!(h, gs, b), placement: null }),
        hosts: () => [host.hostname],
        batchHost: () => host,
        preemptible: () => false,
        githubLogin: () => true,
        missionAvailable: () => ({ door: 'native', why: 'sim' }),
        launchMission: () => { launches++; return { ok: true, id: `m-${launches}` }; },
        readMission: (_h, _b, id) => ({ id, status: 'running' }),
        launch: () => { launches++; return { ok: true, detail: 'sim' }; },
        readBatch: () => '',
        accountPin: () => ({ account: null, why: 'sim' }),
        brain: async (prompt: string) => {
          prompts.push(prompt);
          return authorMode === 'good'
            ? 'Repair: use fleet/GOOD-SCENE which imports src/target.ts'
            : 'Unchanged: still uses fleet/BAD-SCENE';
        },
        incidents: incidentsPort as unknown as ConductorPorts['incidents'],
      };

      const d: ConductorDeps = { dir: conductorDir, now: NOW, runId: 'sim-c1', policy, ports };

      // First placement attempt: both G1 and G2 must be refused before taking a place, and go once to the author road (routed).
      nodePlace(d);
      assert.equal(launches, 0, 'C1: refused goal must not launch');
      let ledger = readLedger(d);
      assert.equal(Object.keys(ledger.batches).length, 0, 'C1: refused goal must not reserve a batch');
      assert.equal(ledger.goals.G1?.status, 'routed', 'C1: first refusal goes once to the author road');
      assert.match(ledger.goals.G1?.why ?? '', /scene must import a targeted entry point/u, 'C1: carries lint words');
      assert.equal(ledger.goals.G2?.status, 'routed', 'C1: second goal also goes once to the author road');

      // Author road runs with those lint words in the prompt, then verify runs.
      await nodeWrite(d);
      assert.equal(prompts.some(p => p.includes('scene must import a targeted entry point')), true, 'C1: author prompt includes lint words');
      // Author did not fix the scene import (contract on the row still points to fleet/BAD-SCENE).
      nodeVerify(d);
      ledger = readLedger(d);
      assert.equal(ledger.goals.G1?.status, 'verified');
      assert.equal(ledger.goals.G2?.status, 'verified');

      // Second placement attempt with the same lint words: refused, carded, grouped into ONE incident, not sent again.
      nodePlace({ ...d, now: new Date(+NOW + 60_000), runId: 'sim-c1-second' });
      assert.equal(launches, 0, 'C1: second refusal must not launch');
      ledger = readLedger(d);
      assert.equal(ledger.goals.G1?.status, 'card', 'C1: second refusal with same words waits as card');
      assert.equal(ledger.goals.G2?.status, 'card', 'C1: second refusal with same words waits as card');
      const incidentKeys = Object.keys(ledger.rejectIncidents ?? {});
      assert.equal(incidentKeys.length, 1, 'C1: both goals wait as ONE case with the others of that kind');
      assert.deepEqual(new Set(ledger.rejectIncidentGoals?.[incidentKeys[0]!] ?? []), new Set(['G1', 'G2']));

      // Also verify supply-refill and harness-ask refuse the bad goal before it enters the queue/fleet.
      const askRefused = askLaunchDoor(goalDoc('ASK-BAD', 'fleet/BAD-SCENE'), repo, 'refs/remotes/origin/main');
      assert.match(askRefused ?? '', /scene must import a targeted entry point/u, 'C1: harness ask refuses bad goal');

      const refillPolicy = { ...loadRefillPolicy(), require_idle_host: false, cell_ledger_line: false };
      const refillPorts: RefillPorts = {
        clock: () => +NOW,
        boards: () => [{
          version: '0.4.30',
          items: [{
            id: 'REFILL-BAD', title: 'Refill bad', doneCriterion: 'Target works in src/target.ts and src/target.test.ts', priority: 'P0', status: 'yellow',
            dispatchKind: 'code', files: ['src/target.ts', 'src/target.test.ts'],
            contract: {
              contract: 'goal-contract@1', goal: 'REFILL-BAD', sim: { device: 'fleet', status: 'exists' },
              core: [{ id: 'C1', claim: 'Target works', security4: 'none', proof: { kind: 'sim', ref: 'fleet/BAD-SCENE', status: 'exists' } }],
              edges: [{ id: 'E1', case: 'Boundary', expect: 'pinned', proof: { kind: 'sim', ref: 'fleet/BAD-SCENE', status: 'exists' } }],
              universe: [{ id: 'U1', universe: 'test', event: 'Run', proof: { kind: 'sim', ref: 'fleet/BAD-SCENE', status: 'exists' } }],
            },
          }],
        }] as unknown as ReturnType<RefillPorts['boards']>,
        exclusions: () => ({ mainLog: '', openPrCells: new Set(), conductorLive: new Set(), recentlyInjected: new Set(), cooldown: new Set(), liveFiles: [] }) as unknown as ReturnType<RefillPorts['exclusions']>,
        repo: () => ({ tree: new Set(['src/target.ts', 'src/target.test.ts']), grepMany: () => new Map() }),
        hot: () => new Set(),
        verify: goal => {
          const { error } = preflightBatchGoal({ id: goal.id, goal: goal.goal, files: goal.files, contract: goal.contract }, repo, NOW, undefined, 'refs/remotes/origin/main');
          return error ? [error] : [];
        },
        inject: () => ({ ok: true, injected: [] }),
        recordPins: () => {},
        ledgerLine: () => {},
      };
      const refillOut = refillTick({ queue: 0, need: 2, idleHosts: 1 }, refillPolicy, refillPorts);
      assert.equal(refillOut.injected.length, 0, 'C1: supply-refill does not inject goal refused by launch lint');
      assert.match(refillOut.lintRefused?.['REFILL-BAD'] ?? '', /scene must import a targeted entry point/u, 'C1: supply-refill records lint refusal');

      // C2: The same goal after the repair is placed.
      authorMode = 'good';
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
        goals: { G3: makeRow('G3', 'fleet/GOOD-SCENE') },
        batches: {},
        pregates: {},
      }));
      nodePlace({ ...d, now: new Date(+NOW + 120_000), runId: 'sim-c2' });
      assert.equal(launches, 1, 'C2: repaired goal is placed');
      ledger = readLedger(d);
      assert.equal(ledger.goals.G3?.status, 'placed', 'C2: repaired goal status is placed');

      // E1: The scene file is missing on the start commit because the goal itself will write it: the goal is let through.
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
        goals: { G4: makeRow('G4', 'fleet/NOT-YET-WRITTEN', 'new') },
        batches: {},
        pregates: {},
      }));
      nodePlace({ ...d, now: new Date(+NOW + 180_000), runId: 'sim-e1' });
      assert.equal(launches, 2, 'E1: new scene missing on start commit is let through');
      ledger = readLedger(d);
      assert.equal(ledger.goals.G4?.status, 'placed', 'E1: goal status is placed');

      // E2: The lint throws: the goal is let through and the reason is recorded.
      writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({
        goals: { G5: makeRow('G5', 'fleet/BAD-SCENE') },
        batches: {},
        pregates: {},
      }));
      const e2Ports: ConductorPorts = {
        ...ports,
        capsulePreflight: () => { throw new Error('synthetic lint crash'); },
      };
      nodePlace({ ...d, ports: e2Ports, now: new Date(+NOW + 240_000), runId: 'sim-e2' });
      assert.equal(launches, 3, 'E2: when lint throws, goal is let through');
      const events = readFileSync(join(conductorDir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      assert.equal(events.some(e => e.kind === 'launch-lint-unreadable' && String(e.detail ?? '').includes('synthetic lint crash')), true, 'E2: reason is recorded');

      const askRows: RunLedgerEntry[] = [];
      let askSent = 0;
      const askFleet = { spawn: async () => { askSent++; return { ok: true as const, workerId: 'w1' } as never; } };
      const askRes = await submitAskFleet({
        fleet: askFleet, runId: 'ask-e2', goal: goalDoc('ASK-E2', 'fleet/BAD-SCENE'), host: 'pad-1', why: 'sim',
        append: e => askRows.push(e),
        door: () => { throw new Error('synthetic ask lint crash'); },
      });
      assert.equal(askRes.ok, true, 'E2: harness ask lets goal through when lint throws');
      assert.equal(askSent, 1);
      assert.equal(askRows.some(r => r.event === 'fleet-lint-unreadable' && String((r.data as { reason?: string })?.reason ?? '').includes('synthetic ask lint crash')), true, 'E2: harness ask records unreadable reason');

      ctx.recorder.event('goal-cannot-start', { launches, incidentKeys });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
