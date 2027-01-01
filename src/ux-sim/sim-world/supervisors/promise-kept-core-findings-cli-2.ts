// Regression evidence: the shipped fleet CLI must create the mission it registers for harvest.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { loadMissionHarvestPolicy, readMissionInbox } from '../../../kit/fleet-conductor/mission-harvest.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { writeSyntheticMissionLease } from '../worker/mission-env-lease.js';
import { simWorldScenarios as existing } from './core-findings-cli-2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-CLI-2',
  title: 'Spot placement starts a harvestable mission',
  async run(ctx) {
    // Keep the pre-existing CORE-FINDINGS-CLI-2 checks in this scene.
    const prior = await existing[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'spot');
    const repo = mkdtempSync(join(tmpdir(), 'spot-repo-'));
    const state = join(root, 'state');
    const config = join(root, 'config');
    mkdirSync(repo, { recursive: true });
    mkdirSync(state, { recursive: true });
    mkdirSync(config, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'README.md'), 'base\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const hq = join(root, 'hq.git');
    mkdirSync(hq, { recursive: true });
    execFileSync('git', ['-C', hq, 'init', '--bare', '-q', '-b', 'main']);
    git('remote', 'add', 'origin', hq);
    git('push', '-q', '-u', 'origin', 'main');
    const fakeBin = join(root, 'bin');
    const fakeHome = join(root, 'home');
    const codexHome = join(root, 'codex-team');
    mkdirSync(fakeBin, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, 'auth.json'), '{}');
    writeSyntheticMissionLease(state, 'codex', { expiresAt: Date.now() + 300_000 });
    writeFileSync(join(fakeBin, 'codex'), [
      '#!/bin/sh',
      'output=""',
      'while [ "$#" -gt 0 ]; do if [ "$1" = "--output-last-message" ]; then shift; output="$1"; fi; shift; done',
      'cat >/dev/null',
      'printf "mission change\\n" > fixture.txt',
      'git -c user.name=sim -c user.email=sim@example.invalid add fixture.txt || exit 1',
      'git -c user.name=sim -c user.email=sim@example.invalid -c commit.gpgsign=false commit -qm "mission work" || exit 1',
      'printf "mission complete" > "$output"',
      `printf '%s\\n' '{"type":"turn.completed"}'`,
    ].join('\n'), { mode: 0o755 });
    const policy = join(root, 'resource-policy.json');
    writeFileSync(policy, JSON.stringify({ schema: 1, hosts: { 'gcp-p1': { roles: ['hand'], health: 'healthy', preemptible: true } } }));
    const goals = join(root, 'goals.json');
    writeFileSync(goals, JSON.stringify([{ id: 'spot-goal', cellId: 'PROMISE-KEPT-CORE-FINDINGS-CLI-2', goal: 'Implement the spot goal', indivisible: true,
      contract: { contract: 'goal-contract@1', goal: 'PROMISE-KEPT-CORE-FINDINGS-CLI-2', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'Start a mission', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/PROMISE-KEPT-CORE-FINDINGS-CLI-2', status: 'exists' } }], edges: [{ id: 'E1', case: 'Existing checks hold', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/PROMISE-KEPT-CORE-FINDINGS-CLI-2', status: 'exists' } }], universe: [{ id: 'U1', universe: 'test', event: 'Spot fleet batch placement', proof: { kind: 'sim', ref: 'supervisors/PROMISE-KEPT-CORE-FINDINGS-CLI-2', status: 'exists' } }] } }]));
    // Only host facts and the brain are simulated; dispatch enters the shipped CLI process.
    const tree = resolve(import.meta.dir, '../../../..');
    const preload = join(root, 'fake-devices.ts');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
await import(${JSON.stringify(join(tree, 'src/kit/resource-facts/index.ts'))});
const batch = await import(${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))});
const hq = await import(${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))});
const brain = await import(${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))});
spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: 'hq-box', remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'gcp-p1', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 });
spyOn(brain, 'brainReceiptFor').mockImplementation(async req => ({ ok: true, receipt: { id: 'sim-brain', shape: req.shape, brain: { name: 'sim', model: 'gpt-6.2', provider: 'openai-codex', billing: 'subscription' }, seed: { ELANOUS_LLM_MODEL: 'gpt-6.2', ELANOUS_LLM_PROVIDER: 'openai-codex' }, expiresAt: '2099-01-01T00:00:00Z', attempts: [] } }));`);
    try {
      const cli = await simCli(['fleet', 'batch', '--goals-file', goals, '--repo', repo, '--no-decompose', '--json'], {
        mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: state, configRoot: config,
        env: { BUN_OPTIONS: `--preload ${preload}`, RESOURCE_FACTS_POLICY: policy, PATH: `${fakeBin}:${process.env.PATH ?? ''}`, HOME: fakeHome, ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: codexHome, ELANOUS_NEXUS_URL: 'file:///mission-test-no-nexus' },
      });
      if (!cli.stdout.trim()) return simWorldFailure(JSON.stringify({ exit: cli.exitCode, stderr: cli.stderr }), 'CLI returned no JSON');
      const parsed = JSON.parse(cli.stdout.trim()) as { envelopes: Array<{ state: string }> };
      const inbox = readMissionInbox(join(state, 'loop-agents', 'fleet-conductor'), loadMissionHarvestPolicy(), 0);
      if (cli.exitCode !== 0 || parsed.envelopes[0]?.state !== 'placed' || inbox.rows.length !== 1) return simWorldFailure(JSON.stringify({ exit: cli.exitCode, parsed, inbox }), 'CLI did not register one placed mission');
      const store = createMissionOutStore(state);
      const mission = store.read(inbox.rows[0]!.missionId);
      if (!mission) return simWorldFailure('registered mission has no execution record', 'registered mission has no execution record');
      ctx.recorder.event('registered-mission', { missionId: mission.missionId, status: mission.status });
      // Wait only for the real worker's own terminal record; unknown and timeout are failures.
      const deadline = Date.now() + 30_000;
      let ended = mission;
      while (ended.status === 'running' && Date.now() < deadline) {
        await new Promise(done => setTimeout(done, 100));
        ended = store.read(mission.missionId) ?? ended;
      }
      if (ended.status !== 'completed' || ended.tried?.at(-1)?.class !== 'completed') return simWorldFailure(JSON.stringify({ status: ended.status, tried: ended.tried }), 'registered mission did not complete with an execution receipt');
      const registration = inbox.rows[0]!;
      const gitAt = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      let pushes = 0;
      const ports = {
        hosts: () => [registration.host], readBatch: () => null,
        readMission: (_host: string, _batch: string, id: string) => {
          const actual = store.read(id);
          if (!actual) return { unreachable: 'mission missing' };
          if (actual.status === 'running') return { status: 'running', id: actual.missionId };
          if (actual.status !== 'completed') return { status: 'failed', summary: actual.error ?? actual.status, tried: actual.tried };
          return { status: 'done', id: actual.missionId, summary: actual.result ?? '', agent: actual.agent, tried: actual.tried };
        },
        missionPushCheck: () => ({ ok: true }), missionBranch: (_host: string, checkout: string, branch: string, base: string) => ({ ahead: Number(gitAt(checkout, 'rev-list', '--count', `${base}..${branch}`)), head: gitAt(checkout, 'rev-parse', branch) }),
        missionInMain: (input: { checkout: string; head: string }) => {
          const read = spawnSync('git', ['-C', input.checkout, 'merge-base', '--is-ancestor', input.head, 'origin/main']);
          if (read.status === 0) return { landed: true as const, via: 'ancestor' as const, main: input.head, pr: null };
          if (read.status === 1) return { landed: false as const, missing: 1 };
          return { error: 'main ancestry unreadable' };
        },
        mainSubjects: () => [], openPrForBranch: () => null,
        shipToHq: (input: { repo: string; branch: string }) => {
          gitAt(input.repo, 'push', '-q', hq, `${input.branch}:refs/heads/${input.branch}`);
          pushes++;
          return { ok: true as const, pr: 99102, head: gitAt(input.repo, 'rev-parse', input.branch) };
        },
        pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), boardList: () => [], boardSet: () => true, mail: () => true,
      } as unknown as ConductorPorts;
      const dir = join(state, 'loop-agents', 'fleet-conductor');
      const deps: ConductorDeps = { dir, now: new Date(), runId: 'spot-mission', policy: loadFleetConductorPolicy(), ports, missionHarvest: loadMissionHarvestPolicy(), pregateClock: () => 0 };
      nodeHarvest(deps);
      await nodeShipRound(deps);
      nodeHarvest(deps);
      await nodeShipRound(deps);
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { kind?: string; batch?: string });
      const adopted = events.filter(e => e.kind === 'mission-harvest-adopted' && e.batch === `mission-${mission.missionId}`);
      const shipped = events.filter(e => e.kind === 'mission-harvest-ship' && e.batch === `mission-${mission.missionId}`);
      if (adopted.length !== 1 || shipped.length !== 1 || pushes !== 1 || readLedger(deps).goals['PROMISE-KEPT-CORE-FINDINGS-CLI-2']?.pr !== 99102
        || gitAt(hq, 'rev-parse', `refs/heads/${registration.branch}`) !== gitAt(registration.checkout, 'rev-parse', registration.branch)
        || gitAt(registration.checkout, 'show', `${registration.branch}:fixture.txt`) !== 'mission change') {
        return simWorldFailure(JSON.stringify({ adopted, shipped, pushes }), 'mission receipt must be adopted and its real commit pushed to HQ');
      }
      return { ok: true };
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  },
}];
