import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadChildHarnessEngineSettings } from '../../../worker/child-harness-graph.js';
import { loadRulesGatePolicy } from '../../../worker/capsule-rules-gate.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const graph = join(process.cwd(), 'graphs/units/si-pipeline/si-pipeline.yaml');
const limitMs = 30_000; // 출처: #55351 · bound each synthetic operation; wait-reason: the scene must end on stalled git or graph
const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', timeout: limitMs }).trim();

async function runCase(ctx: SimWorldScenarioContext, onlyOuter: boolean, red: boolean) {
  const root = join(ctx.universeRoot, `${onlyOuter}-${red}`);
  const repo = join(root, 'source');
  const remote = join(root, 'remote.git');
  const stateRoot = join(root, 'state');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'base']);
  git(repo, ['init', '--bare', '-q', remote]);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', 'origin', 'main']);
  const fleet = loadWorkerFleetPolicy();
  const policy = fleet.drivers['child-harness']!;
  const livePolicyPath = workerFleetPolicyPath();
  const policyPath = join(root, 'worker-fleet.yaml');
  writeFileSync(policyPath, readFileSync(livePolicyPath, 'utf8').replace('capsule_outer_checks_only: true', `capsule_outer_checks_only: ${onlyOuter}`));
  const workdir = resolveElanWorkdirContract({ run: `outer-${onlyOuter}-${red}`, universe: 'test', prodRoot: join(root, 'unused'),
    stateRoot, configDir: stateRoot, stateDirSource: 'explicit', runtimeRoot: process.cwd(), installed: false, installedEln: null,
    execPath: process.execPath, parentEnv: {}, repo, worktreeRoot: policy.workspaceDir!, salvageRoot: policy.salvageDir! }, loadElanWorkdirPolicy());
  const calls: string[] = [];
  let head = '';
  const driver = createChildHarnessFleetDriver({
    ...realChildHarnessHost,
    git,
    prExists: () => true,
    prHead: () => ({ branch: 'sim-child', head, state: 'OPEN', crossRepository: false }),
    rulesGateOps: () => ({
      git(args) { calls.push(`rules:${args[0]}`); return { status: 0, stdout: args[0] === 'merge-base' ? git(repo, ['rev-parse', 'main']) : '', stderr: '' }; },
      rulesTest() { calls.push('rules:test'); return { code: 0, out: '' }; }, read: () => null, write: () => {},
    }),
    start(_argv, cwd) {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      queueMicrotask(() => {
        void (async () => {
          try {
            const result = await runGraph(graph, { quiet: true, signal: AbortSignal.timeout(limitMs), deps: { root: stateRoot, inProcessHandlers: {
              ...Object.fromEntries(['si-rework', 'si-main-sync', 'si-merge', 'si-regate', 'si-gate-stop', 'si-ask-for-help', 'si-verify-autopsy']
                .map(name => [name, () => ({ ok: false, outcome: 'error', error: `unexpected ${name}` })])),
              'si-implement': () => {
                git(cwd, ['checkout', '-q', '-b', 'sim-child']);
                writeFileSync(join(cwd, 'goal-check.js'), red ? 'process.exit(1)' : 'process.exit(0)');
                git(cwd, ['add', 'goal-check.js']); git(cwd, ['commit', '-q', '-m', 'goal']);
                git(cwd, ['push', '-q', 'origin', 'sim-child']); head = git(cwd, ['rev-parse', 'HEAD']);
                return { ok: true, outcome: 'continue' };
              },
              'si-gate': () => { calls.push('goal-test'); const check = Bun.spawnSync([process.execPath, 'goal-check.js'], { cwd, timeout: limitMs }); return check.exitCode === 0 ? { ok: true, outcome: 'review' } : { ok: false, outcome: 'rework', error: 'goal test red' }; },
              'si-review': () => { calls.push('inner-review'); return { ok: true, outcome: 'open-pr' }; },
              'si-open-pr': () => ({ ok: true, outcome: 'pr-opened' }),
            } } });
            const stage = result.path.at(-1) === 'pr-opened' ? 'pr-opened' : 'gate-failed';
            child.stdout.emit('data', Buffer.from(JSON.stringify({ stage, ok: stage === 'pr-opened', prNumber: 42, prUrl: 'https://github.com/o/r/pull/42' }) + '\n')); // 출처: #55351 · synthetic PR identifier
            child.emit('close', 0);
          } catch (error) { calls.push(`graph-error: ${String(error)}`); child.stderr.emit('data', Buffer.from(String(error))); child.emit('close', 1); }
        })();
      });
      return child as unknown as ChildProcess;
    },
  }, {
    policyPath, engineSettings: loadChildHarnessEngineSettings(livePolicyPath), graphTerminals: { 'pr-opened': 'done', 'gate-failed': 'failed' },
    graphNodeKinds: {}, salvagePushPolicy: null, shipToHqPolicy: null, bodyWrap: false, rulesGatePolicy: loadRulesGatePolicy(livePolicyPath),
    afterDone: async () => { calls.push('pregate'); return { state: 'skipped' as const, line: 'fixture pregate' }; },
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },
  });
  const spawned = await driver.spawn({ owner: 'sim', goal: 'Run the goal test before opening a PR', params: { repo, workdir } }, policy, () => {}, fleet);
  await driver.cleanup!(spawned.ref, policy);
  const end = driver.end(spawned.ref)!;
  ctx.recorder.event('child-checks', { onlyOuter, red, calls, state: end.state, reply: end.reply });
  return { end, calls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-NO-DOUBLE-CHECKS', title: 'Capsule leaves repeated checks outside while its graph retains its own gate and review',
  async run(ctx) {
    const fast = await runCase(ctx, true, false);
    assert.equal(fast.end.state, 'done', `${fast.end.reason} · ${fast.calls.join(' · ')}`);
    assert.deepEqual(fast.calls, ['goal-test', 'inner-review']);
    assert.match(fast.end.reply, /capsuleRulesGate: left to the outside/);
    assert.match(fast.end.reply, /capsulePregateAfterDone: left to the outside/);
    const old = await runCase(ctx, false, false);
    assert.equal(old.end.state, 'done');
    assert.ok(old.calls.includes('rules:test'));
    assert.ok(old.calls.includes('pregate'));
    const red = await runCase(ctx, true, true);
    assert.notEqual(red.end.state, 'done');
    assert.ok(red.calls.includes('goal-test'));
    assert.ok(!red.calls.includes('inner-review'));
    return { ok: true };
  },
}];
