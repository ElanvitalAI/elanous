// WORK-LIMITS: a value set once in the HQ ledger reaches a body on a host whose own ledger is empty, and no other clock cuts first.
import { execFileSync, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fleetBatchScript } from '../../../kit/fleet-conductor/remote-fleet-batch.js';
import { debug } from '../../../debug/log.js';
import { setOpsValue, unsetOpsValue } from '../../../kit/ops-values/door.js';
import { relayTryLoop } from '../../../llm/brain-relay/cli.js';
import { readCapsulePhaseTimings } from '../../../worker/child-harness-graph.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { workLimits, workLimitsEnv, WORK_LIMITS_ENV } from '../../../worker/work-limits.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const HEAD = 'a'.repeat(40);
/** The approved numbers, 12-22. */
const APPROVED = { body_wall_min: 240, command_default_sec: 600, command_max_sec: 7200, command_silent_sec: 7200 };

/** Every clock that can end a body or a command, as a process with this environment reads it. */
const READ = `
const [batch, conductor, scale, wait, shell, relay, cap, harness] = await Promise.all(['worker/fleet-batch-capacity', 'kit/fleet-conductor/graph-nodes', 'worker/subagent-scale-out',
  'worker/capsule-background-wait', 'tool-runtime/shell-watchdog', 'agent-mission/hq-relay-mission', 'worker/work-limits', 'self-implement/orchestrator'].map(f => import(process.argv[1] + '/src/' + f + '.ts')));
const p = process.argv[1] + '/graphs/policies/', b = batch.loadFleetBatchPolicy(), r = relay.loadHqRelayMissionPolicy(), s = shell.shellTimeLimits();
console.log(JSON.stringify({ goalMin: b.goalTimeoutMin, ownGoalMin: batch.batchGoalTimeout(b, [{ timeoutMin: 45 }]).goalTimeoutMin,
  missionMin: conductor.loadFleetConductorPolicy().yield.missionDeadlineMin, overflowMin: scale.loadSubagentScaleOutPolicy().overflow.remoteTimeoutMin,
  waitMin: wait.loadBackgroundWaitPolicy(p + 'worker-fleet.yaml').maxWaitMs / 60000, shellSec: [s.defaultMs / 1000, s.maxMs / 1000],
  silentSec: shell.resolveShellStallMs() / 1000, relaySec: [r.toolMs / 1000, r.toolMaxMs / 1000],
  implementMin: [cap.implementWallSec(600) / 60, harness.loopTtlMin({ maxReworkRounds: 0 }) - harness.loopTtlMin({ maxReworkRounds: 0, stepTimeouts: { implement: 0 } })] }));
process.exit(0);`;
const repo = join(import.meta.dir, '../../../..');
function clocks(root: string, env: Record<string, string>): Record<string, unknown> {
  mkdirSync(root, { recursive: true });
  return JSON.parse(execFileSync(process.execPath, ['-e', READ, repo], { encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root, ...env } as unknown as NodeJS.ProcessEnv }).trim().split('\n').at(-1)!);
}

/** One goal whose capsule stays in one phase; the clock moves a minute per poll. */
async function capsule(root: string, node: 'implement' | 'gate' | 'install', endsAtMin: number, goalTimeoutMin: number) {
  const dir = join(root, node, 'graph-runs', 'si-pipeline');
  mkdirSync(dir, { recursive: true });
  const started = Date.parse('2026-12-22T00:00:00Z');
  writeFileSync(join(dir, 'si-run-goal.json'), JSON.stringify({ status: 'running', startedAt: '2026-12-22T00:01:00Z', nodes: [],
    currentNode: { nodeId: node, startedAt: '2026-12-22T00:01:00Z' } }));
  let now = started, stopped = '';
  const minute = () => (now - started) / 60_000;
  const result = await runFleetBatch({
    goals: [{ id: node, goal: 'Long work' }], kind: 'child-harness', params: { repo: root }, owner: 'simkit',
    policy: { ...loadFleetBatchPolicy(), goalTimeoutMin },
    host: { hostname: 'spot', cpus: 16, load1: 0, totalRamMb: 131072, freeRamMb: 131072 },
    now: () => now, sleep: async () => { now += 60_000; },
    fleet: {
      spawn: async () => ({ ok: true, workerId: node, driver: 'child-harness', selection: null }),
      collect: async () => {
        const final = Boolean(stopped) || minute() >= endsAtMin;
        return { workerId: node, state: !final ? 'working' : stopped ? 'failed' : 'done', final, tail: null, cleanup: null,
          result: final ? { ok: !stopped, summary: stopped || 'finished' } : null,
          ...(final ? {} : { phaseTimings: readCapsulePhaseTimings(join(root, node), 'si-pipeline', 'run-goal', started, now) }) };
      },
      stop: async (_id: string, why: string) => { stopped = why; return { ok: true, detail: 'stopped' }; },
    } as never,
  });
  return { state: result.envelopes[0]!.state, minutes: minute() };
}

/** The real driver starts one child on a spot: what the child's environment holds, and the start records the driver wrote. */
async function childStart(root: string, sent: string) {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
  let got: string | null = null;
  const host: ChildHarnessHost = {
    git, rssBytes: () => null, prExists: () => true, openDraftPr: () => 'https://github.com/simkit/capsule/pull/101',
    start(_argv, _cwd, childEnv) {
      got = childEnv[WORK_LIMITS_ENV] ?? null;
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: null, kill: () => true });
      queueMicrotask(() => child.emit('close', 1));
      return child as unknown as ChildProcess;
    },
  };
  const rows: Array<{ event: string; data: Record<string, unknown> }> = [];
  const log = debug.log;
  debug.log = ((category: string, event: string, data: Record<string, unknown>, ...rest: never[]) => {
    if (category === 'worker.limits') rows.push({ event, data });
    return log.call(debug, category, event, data, ...rest);
  }) as typeof debug.log;
  const store = new WorkerRegistryStore(':memory:');
  const before = process.env[WORK_LIMITS_ENV];
  process.env[WORK_LIMITS_ENV] = sent; // the batch process holds what the launch script exported
  try {
    const policy = loadWorkerFleetPolicy();
    const fleet = createWorkerFleet({ store, policy, drivers: [createChildHarnessFleetDriver(host, { afterDone: null, rulesGatePolicy: null, salvagePushPolicy: null })] });
    await runFleetBatch({ goals: [{ id: 'one', goal: 'Work' }], kind: 'child-harness', fleet, owner: 'simkit', policy: loadFleetBatchPolicy(), sleep: async () => { await Bun.sleep(5); },
      params: { repo, runtime: policy.drivers['child-harness']!.defaultRuntime }, host: { hostname: 'spot', cpus: 16, load1: 0, totalRamMb: 131072, freeRamMb: 131072 } });
  } finally {
    store.close(); debug.log = log;
    if (before === undefined) delete process.env[WORK_LIMITS_ENV]; else process.env[WORK_LIMITS_ENV] = before;
  }
  return { got, start: rows.map(row => [row.event, row.data.body_wall_min ?? null, row.data.lost ?? null]) };
}

const same = (got: unknown, want: unknown): SimWorldScenarioOutcome => JSON.stringify(got) === JSON.stringify(want)
  ? { ok: true as const } : { ok: false as const, reason: 'a clock differs', diff: JSON.stringify({ got, want }) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WORK-LIMITS-PROOF',
  title: 'A time set in the HQ ledger reaches the body on another host, and every clock follows it',
  async run(ctx) {
    const hq = join(ctx.universeRoot, 'hq'), spot = join(ctx.universeRoot, 'spot');
    mkdirSync(hq, { recursive: true });
    for (const [key, value] of Object.entries(APPROVED)) {
      const out = await setOpsValue({ key: `work-limits.yaml#${key}`, value: String(value), by: 'OP', why: 'SUBAGENT-NO-LIMITS' }, { stateRoot: hq });
      if (!out.ok) return simWorldFailure(`ledger refused ${key}: ${out.error}`);
    }
    const before = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = hq; // the conductor's own state root
    // The launch script is run up to its exports, as the spot's shell would.
    let script = '';
    try { script = fleetBatchScript({ kind: 'child-harness', workDir: '~/w', runId: 'r',
      universe: { patch: null, stamp: { kind: 'prod', headSha: HEAD, baseSha: HEAD, patchHash: null, patchBytes: 0, configDirId: 'x', stateRootName: 'x' } } },
      loadRemoteUniversePolicy(), 'true', {}); }
    finally { if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; }
    const exports = script.split('\n').filter(line => line.startsWith(`export ${WORK_LIMITS_ENV}=`)).join('\n');
    const arrived = execFileSync('bash', ['-c', `${exports}\nprintf %s "$${WORK_LIMITS_ENV}"`], { encoding: 'utf8', env: { PATH: process.env.PATH } as unknown as NodeJS.ProcessEnv });
    const child = await childStart(join(ctx.universeRoot, 'child'), arrived);
    ctx.recorder.event('work-limits.sent', { arrived, child });
    // sent 240 -> the child's own environment -> its start record says 240 -> every clock in it
    return same({ sent: JSON.parse(arrived || '{}').body_wall_min, start: child.start, clocks: clocks(spot, { [WORK_LIMITS_ENV]: child.got ?? '' }) },
      { sent: 240, start: [['received', 240, null]], clocks: { goalMin: 240, ownGoalMin: 240, missionMin: 240, overflowMin: 240, waitMin: 120,
        shellSec: [600, 7200], silentSec: 7200, relaySec: [600, 7200], implementMin: [235, 240] } });
  },
}, {
  id: 'GOAL-WORK-LIMITS-PROOF-HANDED-ON',
  title: 'A batch that hands its goal to another host hands the times on too, until they are taken back',
  async run(ctx) {
    // Real: the ledger, the remote door, and the script it sends, run by a login shell of the other host. That host's `eln` only writes down what it got.
    const hq = join(ctx.universeRoot, 'hq-hand-on'), home = join(ctx.universeRoot, 'other-host'), got = join(home, 'got');
    const origin = 'https://example.invalid/fleet/repo.git', checkout = join(home, loadRemoteUniversePolicy().repoDir.replace(/^~\//, ''));
    for (const dir of [hq, checkout, join(home, 'bin')]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', checkout, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=SimKit', '-c', 'user.email=simkit@example.invalid', ...args], { stdio: 'ignore' });
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'Base'); git('remote', 'add', 'origin', origin);
    writeFileSync(join(home, '.bash_profile'), 'export PATH="$HOME/bin:$PATH"\n');
    writeFileSync(join(home, 'bin/eln'), `#!/bin/sh\nprintf '%s' "$${WORK_LIMITS_ENV}" > "$HOME/got"\n`, { mode: 0o755 });
    const remote = liveBatchRemote(origin, 30_000, { artifactRoot: join(hq, 'artifacts'), exec: argv => spawn('bash', ['-c', argv.at(-1)!],
      { env: { PATH: process.env.PATH, HOME: home } as unknown as NodeJS.ProcessEnv }) as ChildProcessWithoutNullStreams });
    const before = process.env.ELANOUS_STATE_DIR, seen: string[] = [];
    process.env.ELANOUS_STATE_DIR = hq;
    try {
      const send = async () => {
        rmSync(got, { force: true });
        if (await remote.ready('worker', new AbortController().signal)) await remote.run('worker', { id: 'one', goal: 'Work' }, new AbortController().signal);
        seen.push(existsSync(got) ? readFileSync(got, 'utf8') : 'eln did not start');
      };
      await send();
      for (const value of ['600', null]) {
        const key = 'work-limits.yaml#command_default_sec', who = { by: 'OP', why: 'SUBAGENT-NO-LIMITS' };
        const out = value ? await setOpsValue({ key, value, ...who }, { stateRoot: hq }) : await unsetOpsValue(key, who.by, who.why, { stateRoot: hq });
        if (!out.ok) return simWorldFailure(`ledger refused ${value}: ${out.error}`);
        await send();
      }
    } finally { if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; }
    ctx.recorder.event('work-limits.handed-on', { seen });
    return same(seen, ['', '{"command_default_sec":600}', '']);
  },
}, {
  id: 'GOAL-WORK-LIMITS-PROOF-MISMATCH',
  title: 'A value that did not arrive as sent is an error row at the start, not silence',
  async run(ctx) {
    const broken = await childStart(join(ctx.universeRoot, 'range'), '{"body_wall_min":9999}');
    return same(broken.start, [['mismatch', null, ['body_wall_min']]]);
  },
}, {
  id: 'GOAL-WORK-LIMITS-PROOF-UNSET',
  title: 'With no value set, or a broken one sent, every clock keeps its own number',
  async run(ctx) {
    const own = { goalMin: 90, ownGoalMin: 45, missionMin: 90, overflowMin: 30, waitMin: 30, shellSec: [120, 600], silentSec: 180, relaySec: [120, 120], implementMin: [10, 120] };
    const root = join(ctx.universeRoot, 'spot');
    return same([workLimitsEnv(workLimits({}, root)), clocks(root, {}), clocks(root, { [WORK_LIMITS_ENV]: '{"body_wall_min":-1,"command_max_sec":99999999' }),
      clocks(root, { [WORK_LIMITS_ENV]: '{"body_wall_min":-1,"command_max_sec":99999999}' })], [{}, own, own, own]);
  },
}, {
  id: 'GOAL-WORK-LIMITS-PROOF-LONG-WORK',
  title: 'Writing code or testing for over two hours is not cut; a stuck install and a runaway still end',
  async run(ctx) {
    const at = (node: 'implement' | 'gate' | 'install', ends: number) => capsule(join(ctx.universeRoot, `${node}-${ends}`), node, ends, APPROVED.body_wall_min);
    const [code, tests, install, runaway] = [await at('implement', 150), await at('gate', 130), await at('install', 999), await at('implement', 999)];
    ctx.recorder.event('work-limits.long', { code, tests, install, runaway });
    return same([code.state, code.minutes, tests.state, install.state, install.minutes < 60, runaway.state, runaway.minutes <= 241],
      ['done', 150, 'done', 'timeout', true, 'timeout', true]);
  },
}, {
  id: 'GOAL-WORK-LIMITS-PROOF-COMMAND',
  title: 'A relay mission command may ask for its own time, and the tool says how much it can have',
  async run() {
    const asked: Array<number | undefined> = []; let offered = '';
    let turn = 0;
    const brain = { async *streamChat(_m: unknown, o?: Record<string, unknown>) {
      offered = JSON.stringify((o?.tools as unknown[])[0]);
      (o?.onResolvedProvider as (p: string, m: string) => void)('acp:hq', 'x');
      if (++turn === 1) { yield { type: 'tool_call', id: '1', name: 'RunShell', args: { command: 'bun test long.test.ts', timeout_sec: 5400 } }; yield { type: 'tool_call', id: '2', name: 'RunShell', args: { command: 'ls' } }; }
      else yield { type: 'text', delta: 'done' };
    } };
    const r = await relayTryLoop(brain as never, 'Test it', '/', (_c, _d, sec) => { asked.push(sec); return { exit: 0, out: 'ok' }; }, 6, 's', false,
      { fileTools: true, maxCommandSec: APPROVED.command_max_sec, onTurn() {}, onText: () => ({}) });
    return same([r.ok, asked, offered.includes('up to 7200')], [true, [5400, undefined], true]);
  },
}];
