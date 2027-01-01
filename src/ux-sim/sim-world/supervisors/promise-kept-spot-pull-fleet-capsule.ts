// PROMISE-KEPT-SPOT-PULL-FLEET-CAPSULE — Shipped CLI passes spotHarvest so spot code goals enter place=envelope and land via mission-harvest
// REAL path: registerFleetCommands -> `fleet batch --no-decompose --json` -> runFleetBatch -> liveSpotHost -> spotHarvest ->
//   mission run -> registerSupervisorMission -> mission worker -> nodeHarvest -> nodeShipRound.
// Fakes: brainReceiptFor and mission body (no live LLM) · RESOURCE_FACTS_POLICY (ledger preemptible spot) · GitHub PR response.
// Seeds 1..3 · literal expectations · no ssh · no LLM · no shadow mode.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { registerFleetCommands } from '../../../cli/fleet-cli.js';
import * as missionOut from '../../../agent-mission/mission-out.js';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as brainSupplyMod from '../../../kit/brain-supply/index.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, readMissionInbox } from '../../../kit/fleet-conductor/mission-harvest.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchGoal } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL_ID = 'PROMISE-KEPT-SPOT-PULL-FLEET-CAPSULE';

const GOAL_CONTRACT: GoalContract = {
  contract: 'goal-contract@1',
  goal: CELL_ID,
  sim: { device: 'supervisors', status: 'exists' },
  core: [{
    id: 'C1',
    claim: 'Shipped CLI passes spotHarvest so a spot code capsule queues as place=envelope and lands via mission-harvest',
    security4: 'none',
    proof: { kind: 'sim', ref: `supervisors/${CELL_ID}`, status: 'exists' },
  }],
  edges: [{
    id: 'E1',
    case: 'Absent or rejecting spotHarvest preserves SPOT-DIRECT-BATCH-NO-HARVEST without queuing or harvesting',
    expect: 'pinned',
    proof: { kind: 'sim', ref: `supervisors/${CELL_ID}`, status: 'exists' },
  }],
  universe: [{
    id: 'U1',
    universe: 'test',
    event: 'Shipped CLI fleet batch on a ledger-recorded preemptible spot server',
    proof: { kind: 'sim', ref: `supervisors/${CELL_ID}`, status: 'exists' },
  }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: CELL_ID,
    title: 'Shipped CLI passes spotHarvest so spot code goals enter place=envelope and land via mission-harvest',
    async run(ctx) {
      for (const seed of [1, 2, 3]) {
        const root = join(ctx.universeRoot, `promise-kept-spot-pull-${seed}`);
        rmSync(root, { recursive: true, force: true });
        const repo = mkdtempSync(join(tmpdir(), `pk-spot-repo-${seed}-`));
        const stateDir = join(root, 'state');
        const configDir = join(root, 'config');
        const policyFile = join(root, 'resource-facts-policy.json');
        mkdirSync(stateDir, { recursive: true });
        mkdirSync(configDir, { recursive: true });

        const spot = `gcp-p${seed}`;
        writeFileSync(policyFile, JSON.stringify({
          schema: 1,
          hosts: {
            [spot]: { roles: ['hand'], health: 'healthy', preemptible: true },
          },
        }));

        const git = (...args: string[]) => execFileSync(
          'git',
          ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
        );
        git('init', '-q', '-b', 'main');
        writeFileSync(join(repo, 'README.md'), `seed ${seed}\n`);
        git('add', '.');
        git('commit', '-qm', 'base');
        const remoteRepo = join(root, 'hq.git');
        execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remoteRepo]);
        git('remote', 'add', 'origin', remoteRepo);
        git('push', '-q', '-u', 'origin', 'main');

        const goalsFile = join(root, 'goals.json');
        writeFileSync(goalsFile, JSON.stringify([{
          id: `spot-goal-${seed}`,
          cellId: CELL_ID,
          goal: `Implement ${CELL_ID} seed ${seed}`,
          indivisible: true,
          contract: GOAL_CONTRACT,
        }]));

        const prevState = getTestStateRoot();
        const prevEnvState = process.env.ELANOUS_STATE_DIR;
        const prevEnvConfig = process.env.ELANOUS_CONFIG_DIR;
        const prevPolicy = process.env.RESOURCE_FACTS_POLICY;
        const prevExitCode = process.exitCode;
        const origWrite = process.stdout.write.bind(process.stdout);

        const brainSpy = spyOn(brainSupplyMod, 'brainReceiptFor').mockImplementation(async (req) => ({
          ok: true,
          receipt: {
            id: `sim-receipt-${seed}`,
            shape: req.shape,
            brain: { name: 'sim', model: 'sim-model', billing: 'subscription' },
            seed: { ELANOUS_LLM_MODEL: 'sim-model' },
            expiresAt: '2099-01-01T00:00:00Z',
            attempts: [],
          },
        }) as never);

        const registerMission = missionOut.registerMissionOutCommand;
        const missionSpy = spyOn(missionOut, 'registerMissionOutCommand').mockImplementation((program, deps = {}) => registerMission(program, { ...deps, stateRoot: () => stateDir, startWorker: () => process.pid }));
        let stdout = '';
        process.stdout.write = ((chunk: string | Uint8Array, encodingOrCb?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void) => {
          stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          const done = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
          done?.();
          return true;
        }) as typeof process.stdout.write;

        try {
          setTestStateRoot(stateDir);
          process.env.ELANOUS_STATE_DIR = stateDir;
          process.env.ELANOUS_CONFIG_DIR = configDir;
          process.env.RESOURCE_FACTS_POLICY = policyFile;
          process.exitCode = 0;
          setElanousConfigDir(configDir, 'programmatic');
          resetResourceFactsCache();

          // ① Shipped CLI entry (`fleet batch`) on a ledger-recorded preemptible spot server
          const program = new Command().exitOverride();
          registerFleetCommands(program, { hostname: spot, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 });
          await program.parseAsync([
            'fleet', 'batch',
            '--goals-file', goalsFile,
            '--repo', repo,
            '--no-decompose',
            '--json',
          ], { from: 'user' });

          const cliExitCode = process.exitCode;
          const parsed = JSON.parse(stdout.trim()) as { envelopes?: Array<{ id: string; state: string; summary: string }> };
          const env0 = parsed.envelopes?.[0];
          const conductorDir = join(stateDir, 'loop-agents', 'fleet-conductor');
          const mp = loadMissionHarvestPolicy();
          const inbox = readMissionInbox(conductorDir, mp, 0);

          if (cliExitCode !== 0 || env0?.state !== 'placed' || !env0.summary.includes('place=envelope')
            || !env0.summary.includes('SPOT-PULL-FLEET-CAPSULE') || !env0.summary.includes('mission-harvest')
            || env0.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST')
            || inbox.rows.length !== 1 || inbox.rows[0]!.host !== spot || inbox.rows[0]!.cell !== CELL_ID) {
            return simWorldFailure(JSON.stringify({ seed, cliExitCode, env0, inbox }), 'shipped CLI must place spot code goal as place=envelope and queue mission-harvest row');
          }

          const missionId = inbox.rows[0]!.missionId;
          const store = createMissionOutStore(stateDir);
          const mission = store.read(missionId);
          if (!mission) return simWorldFailure(`expected: a started mission for inbox id ${missionId}; observed: no mission record`, 'a queued envelope must refer to an actual started mission');
          await runMissionOutWorker(stateDir, missionId, async rec => {
            writeFileSync(join(rec.cwd, 'result.txt'), `seed ${seed}\n`);
            execFileSync('git', ['-C', rec.cwd, 'add', 'result.txt']);
            execFileSync('git', ['-C', rec.cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'mission work']);
            writeFileSync(rec.outputPath, 'mission completed');
            return { code: 0, items: 1, turns: 1 };
          }, { bodyOrder: first => [first] });
          const completed = store.read(missionId);
          if (completed?.status !== 'completed' || completed.tried?.at(-1)?.class !== 'completed') return simWorldFailure(`expected: completed mission receipt for ${missionId}; observed: ${JSON.stringify(completed)}`, 'execution must produce a receipt');

          // ② mission-harvest adopts the queued envelope, reads the execution receipt, and ships through HQ push/PR
          const now = new Date('2026-12-25T09:00:00Z');
          const checkout = inbox.rows[0]!.checkout;
          const gitCheckout = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
          const head = gitCheckout('rev-parse', 'HEAD');
          const shipped: Array<{ goal: string; head: string; pr: number }> = [];
          const ports = {
            hosts: () => [spot],
            readBatch: () => null,
            readMission: (_host: string, _batch: string, id: string) => {
              const actual = store.read(id);
              if (!actual) return { unreachable: 'mission missing' };
              if (actual.status === 'running') return { status: 'running' as const, id };
              if (actual.status !== 'completed') return { status: 'failed' as const, summary: actual.error ?? actual.status, tried: actual.tried };
              return { status: 'done' as const, id, summary: actual.result ?? '', agent: actual.agent, tried: actual.tried };
            },
            missionPushCheck: () => ({ ok: true }), missionBranch: (_host: string, _checkout: string, branch: string, base: string) => ({ ahead: Number(gitCheckout('rev-list', '--count', `${base}..${branch}`)), head: gitCheckout('rev-parse', branch) }),
            mainSubjects: () => [],
            missionInMain: () => ({ landed: false as const }),
            openPrForBranch: () => null,
            shipToHq: (i: { goalId: string; branch: string }) => {
              gitCheckout('push', '-q', 'origin', `${i.branch}:refs/heads/${i.branch}`);
              const pr = 99100 + seed;
              shipped.push({ goal: i.goalId, head, pr });
              return { ok: true as const, pr, head };
            },
            pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
            boardList: () => [],
            boardSet: () => true,
            mail: () => true,
          } as unknown as ConductorPorts;

          const deps: ConductorDeps = { now, dir: conductorDir, runId: `sim-promise-kept-${seed}`, policy: loadFleetConductorPolicy(), ports, missionHarvest: mp, pregateClock: () => 0 };
          nodeHarvest(deps);
          await nodeShipRound(deps);

          const events = (existsSync(join(conductorDir, 'events.jsonl')) ? readFileSync(join(conductorDir, 'events.jsonl'), 'utf8') : '')
            .split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; cell?: string; pr?: number });
          const adopted = events.filter(e => e.kind === 'mission-harvest-adopted' && e.cell === CELL_ID);
          const shipEv = events.filter(e => e.kind === 'mission-harvest-ship' && e.cell === CELL_ID);
          const goalRow = readLedger(deps).goals[CELL_ID];

          const pushedHead = execFileSync('git', ['--git-dir', remoteRepo, 'rev-parse', `refs/heads/${inbox.rows[0]!.branch}`], { encoding: 'utf8' }).trim();
          if (pushedHead !== head || adopted.length !== 1 || shipEv.length !== 1 || shipped.length !== 1 || shipped[0]!.pr !== 99100 + seed || goalRow?.pr !== 99100 + seed) {
            return simWorldFailure(JSON.stringify({ seed, adopted, shipEv, shipped, goalRow }), 'mission-harvest must adopt queued envelope and ship via HQ push/PR');
          }

          // ③ When spotHarvest is absent or rejects, SPOT-DIRECT-BATCH-NO-HARVEST refusal stands with no envelope queuing or harvest
          const negDir = join(root, 'neg-conductor');
          mkdirSync(negDir, { recursive: true });
          const codeGoal: BatchGoal = { id: 'neg', goal: 'Implement negative check' };
          const fakeFleet = {
            async spawn() { return { ok: false as const, refused: 'fake: spawn reached', selection: null }; },
            async collect() { throw new Error('never collected'); },
            async stop() { return { ok: true as const, detail: 'nothing live' }; },
          };
          const absentOut = await runFleetBatch({
            goals: [codeGoal],
            kind: 'child-harness',
            host: { hostname: spot, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
            hqHost: 'hq-box',
            hqIdentity: 'other',
            byHost: {},
            policy: loadFleetBatchPolicy(),
            fleet: fakeFleet,
          });
          const rejectOut = await runFleetBatch({
            goals: [codeGoal],
            kind: 'child-harness',
            host: { hostname: spot, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 },
            hqHost: 'hq-box',
            hqIdentity: 'other',
            byHost: {},
            policy: loadFleetBatchPolicy(),
            fleet: fakeFleet,
            spotHarvest: () => ({ ok: false, refused: 'gate closed' }),
          });
          const negDeps: ConductorDeps = { now, dir: negDir, runId: `sim-neg-${seed}`, policy: loadFleetConductorPolicy(), ports, missionHarvest: mp, pregateClock: () => 0 };
          nodeHarvest(negDeps);
          const negInbox = readMissionInbox(negDir, mp, 0);
          if (absentOut.envelopes[0]?.state !== 'refused' || !absentOut.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST')
            || rejectOut.envelopes[0]?.state !== 'refused' || !rejectOut.envelopes[0]!.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST')
            || !rejectOut.envelopes[0]!.summary.includes('gate closed')
            || negInbox.rows.length !== 0 || Object.keys(readLedger(negDeps).goals).length !== 0) {
            return simWorldFailure(JSON.stringify({ seed, absent: absentOut.envelopes[0], reject: rejectOut.envelopes[0], negInbox }), 'absent or rejecting spotHarvest must preserve SPOT-DIRECT-BATCH-NO-HARVEST without queuing or harvesting');
          }

          // ④ Shipped CLI when spotHarvest inbox write throws: catch(e) returns refused and preserves SPOT-DIRECT-BATCH-NO-HARVEST
          const badStateDir = join(root, 'bad-state');
          const badConductorDir = join(badStateDir, 'loop-agents', 'fleet-conductor');
          mkdirSync(join(badConductorDir, mp.inbox), { recursive: true });
          stdout = '';
          process.exitCode = 0;
          setTestStateRoot(badStateDir);
          process.env.ELANOUS_STATE_DIR = badStateDir;
          const badProgram = new Command().exitOverride();
          registerFleetCommands(badProgram, { hostname: spot, totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 });
          await badProgram.parseAsync([
            'fleet', 'batch',
            '--goals-file', goalsFile,
            '--repo', repo,
            '--no-decompose',
            '--json',
          ], { from: 'user' });
          const badParsed = JSON.parse(stdout.trim()) as { envelopes?: Array<{ id: string; state: string; summary: string }> };
          const badEnv = badParsed.envelopes?.[0];
          if (badEnv?.state !== 'refused' || !badEnv.summary.includes('SPOT-DIRECT-BATCH-NO-HARVEST') || !badEnv.summary.includes('EISDIR')) {
            return simWorldFailure(JSON.stringify({ seed, badEnv }), 'shipped CLI must refuse with SPOT-DIRECT-BATCH-NO-HARVEST when spotHarvest inbox write fails');
          }

          ctx.recorder.event(`promise-kept-spot-pull-${seed}`, { spot, pr: shipped[0]!.pr, placed: true });
        } finally {
          process.stdout.write = origWrite;
          brainSpy.mockRestore();
          missionSpy.mockRestore();
          process.exitCode = prevExitCode ?? 0;
          resetElanousConfigDir();
          resetResourceFactsCache();
          setTestStateRoot(prevState ?? null);
          if (prevEnvState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevEnvState;
          if (prevEnvConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = prevEnvConfig;
          if (prevPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = prevPolicy;
          rmSync(repo, { recursive: true, force: true });
        }
      }
      return { ok: true };
    },
  },
];
