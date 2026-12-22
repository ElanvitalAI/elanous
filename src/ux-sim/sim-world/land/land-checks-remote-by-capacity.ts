// Done when: Remote tsc preflight selects by available CPU, memory and load, not ledger order.
// Done when: Both ci-isolation-hardcode-gate invocations execute remotely using the same check bundle.
// Done when: HQ performs Git merge without executing tsc preflight or isolation merge checks locally.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { executeDirectLandGitFirst } from '../../../land-guard/direct-land-git.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import type { HqDeps } from '../../../hq/hq.js';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { readStepContext, runOpsStep, type ShellPort } from '../../../kit/ops-work/step.js';
import { rankHostsByCapacity, loadCapacityPolicy } from '../../../land-graph/land-check-hosts.js';
import { runRemoteCheck, loadLandChecksPolicy, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-CHECKS-REMOTE-BY-CAPACITY',
  title: 'Landing checks use spare remote capacity and leave only Git merge at HQ',
  async run(ctx) {
    const root = ctx.universeRoot;
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    const repo = join(home, 'source/elanous-agent');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(repo, 'node_modules'), { recursive: true });
    const fixtureHosts = ['sim-host-b', 'sim-host-a'] as const;
    const facts = [
      { host: fixtureHosts[0], ncpu: 16, load1: 1, loadAt: '2026-12-04T00:30:00Z', health: 'healthy' },
      { host: fixtureHosts[1], ncpu: 16, load1: 1, loadAt: '2026-12-04T00:30:00Z', health: 'healthy' },
    ];
    const hosts = rankHostsByCapacity(facts, loadCapacityPolicy(), Date.parse('2026-12-04T00:30:00Z')).ordered;
    const cpuOrder = rankHostsByCapacity([
      { ...facts[0]!, ncpu: 8, load1: 3 },
      { ...facts[1]!, ncpu: 32, load1: 1 },
    ], loadCapacityPolicy(), Date.parse('2026-12-04T00:30:00Z')).ordered;
    const gateLog = join(root, 'gate.log');
    writeFileSync(join(bin, 'git'), `#!/bin/bash\nshift 2\ncase "$1" in\n merge-tree) echo tree;;\n commit-tree) echo commit;;\n worktree) if [[ "$2" == add ]]; then mkdir -p "$4"; fi;;\nesac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'bun'), `#!/bin/bash\nprintf '%s\\n' "$PWD" >> "$GATE_LOG"\nif [[ "$PWD" == */merged || "$GATE_BASELINE" == same ]]; then echo '  src/example.ts → violation'; exit 1; fi\nexit 0\n`, { mode: 0o755 });
    const bundle = join(root, 'check.bundle');
    writeFileSync(bundle, 'synthetic bundle');
    const calls: Array<{ host: string; bundle: string; cwd: string }> = [];
    let memory: Record<string, number> = { [fixtureHosts[0]]: 18, [fixtureHosts[1]]: 50 };
    let baseline = 'different';
    const io: RemoteIo = {
      createBundle: () => bundle,
      copy: () => true,
      probe: host => ({ status: 0, stdout: `${64 * 1048576}\n${(memory[host] ?? 0) * 1048576}\n0\n0\n` }),
      ssh: (host, args, script) => {
        if (script.endsWith('/tsc-remote.sh')) return { status: 0, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' };
        writeFileSync(gateLog, '');
        const result = spawnSync('bash', [script, ...args.slice(0, 4)], { encoding: 'utf8', env: { ...process.env, HOME: home, ELN_LAND_SRC_DIRS: args[4] ?? '', PATH: `${bin}:${process.env.PATH}`, GATE_LOG: gateLog, GATE_BASELINE: baseline } });
        const dirs = readFileSync(gateLog, 'utf8').trim().split('\n').filter(Boolean);
        for (const cwd of dirs) calls.push({ host, bundle: args[3] ?? '', cwd: cwd.split('/').pop() ?? '' });
        return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
      },
      removeLocal: () => {}, now: () => 0,
    };
    const input = { pr: '42', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: root, hosts };
    const policy = loadLandChecksPolicy();
    const first = runRemoteCheck('tsc', input, io, policy);
    memory = { [fixtureHosts[0]]: 50, [fixtureHosts[1]]: 20 };
    const second = runRemoteCheck('tsc', input, io, policy);
    memory = { [fixtureHosts[0]]: 18, [fixtureHosts[1]]: 50 };
    const isolation = runRemoteCheck('isolation', input, io, policy);
    baseline = 'same';
    const steps: string[] = [];
    const graphRemote: string[] = [];
    const localChecks: string[] = [];
    const merges: string[] = [];
    let failIsolation = false;
    let failProbe = false;
    let malformedProbe = false;
    const originalProbe = io.probe!;
    io.probe = (host, timeout) => failProbe ? { status: 255, stdout: '' } : malformedProbe ? { status: 0, stdout: '' } : originalProbe(host, timeout);
    const leasePath = join(root, 'hq-lease.json');
    writeFileSync(leasePath, JSON.stringify({ holder: 'sim-hq', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
    const hqDeps: HqDeps = {
      config: { hostName: 'sim-hq', standby: '' },
      hostPath: join(root, 'hq-host'),
      localPath: join(root, 'hq-local.json'),
      store: fileLeaseStore(leasePath, () => 200),
      now: () => 200,
      log: () => {},
    };
    const shell: ShellPort = async (body, opts) => {
      const node = String(opts.env.OPS_NODE);
      if (/\b(?:tsc\s+--noEmit|ci-isolation-hardcode-gate\.ts|isolation-merge-check\.sh)\b/.test(body)) localChecks.push(body);
      if (node === 'batch-receipt') return { rc: 3, stdout: '', stderr: '', timedOut: false };
      if (node === 'tsc-preflight' || node === 'isolation') {
        const kind = node === 'tsc-preflight' ? 'tsc' : 'isolation';
        if (body.includes(`src/land-graph/land-checks-remote.ts ${kind} `)) {
          graphRemote.push(kind);
          if (kind === 'isolation') baseline = failIsolation ? 'different' : 'same';
          const result = runRemoteCheck(kind, input, io, policy);
          return { rc: result.rc, stdout: result.line, stderr: '', timedOut: false };
        }
        localChecks.push(body);
      }
      if (node === 'merge' && body.includes('direct-land-git.ts merge ')) {
        const result = executeDirectLandGitFirst({ repo: root, pr: 42, expectedHead: input.head, snapshotRow: null, hqDeps,
          git: (_repo, args) => ({ ok: true, status: 0, stderr: '', stdout: args[0] === 'ls-remote' ? `${input.head}\trefs/pull/42/head\n` : args[0] === 'rev-parse' || args[0] === 'merge-base' ? `${input.main}\n` : '' }),
          gh: (_repo, args) => { merges.push(args.join(' ')); return { ok: true, status: 0, stdout: '', stderr: '' }; },
        });
        return { rc: result.ok ? 0 : 1, stdout: '', stderr: '', timedOut: false };
      }
      return { rc: 0, stdout: '', stderr: '', timedOut: false };
    };
    const runScenarioGraph = async () => runGraph(join(repoRoot, 'graphs/ops/direct-land.yaml'), {
      quiet: true, input: { pr: '42', head: input.head, reason: 'simulated receipt', extra: '/tmp/extra-42.json' },
      deps: { root, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
        const env = { ...process.env, ...opts.env, ELANOUS_ACTOR: 'OP' };
        const { ctx: step, doc } = readStepContext(env);
        const result = await runOpsStep(step, doc, { shell, policy: loadOpsWorkPolicy(), header: readOpsHeader(doc).header, env,
          now: () => new Date(), vars: { stateRoot: root, seatState: join(root, 'seat-state'), runtime: repoRoot },
          raise: () => 'opened', pidAlive: pid => pid === process.pid });
        steps.push(`${step.nodeId}:${JSON.stringify(result)}`);
        return { stdout: `${JSON.stringify(result)}\n`, stderr: '', exitCode: 0 };
      } } as never,
    });
    const graph = await runScenarioGraph();
    const successMerges = [...merges];
    const successRemote = [...graphRemote];
    merges.length = 0;
    failIsolation = true;
    let stepStart = steps.length;
    const failedGateGraph = await runScenarioGraph();
    const failedGateSteps = steps.slice(stepStart);
    const failedGateMerges = [...merges];
    merges.length = 0;
    failIsolation = false;
    failProbe = true;
    stepStart = steps.length;
    const failedProbeGraph = await runScenarioGraph();
    const failedProbeSteps = steps.slice(stepStart);
    const failedProbeMerges = [...merges];
    merges.length = 0;
    failProbe = false;
    malformedProbe = true;
    stepStart = steps.length;
    const malformedProbeGraph = await runScenarioGraph();
    const malformedProbeSteps = steps.slice(stepStart);
    const malformedProbeMerges = [...merges];
    ctx.recorder.event('land-steps', { steps });
    const checks = [
      { reason: 'tsc preflight does not select by CPU load and available memory', got: { cpuOrder, memory: [first.host, first.status, second.host, second.status] }, want: { cpuOrder: [facts[1]!.host, facts[0]!.host], memory: [facts[1]!.host, 'passed', facts[0]!.host, 'passed'] } },
      { reason: 'both isolation gates do not execute remotely against the same bundle', got: { host: isolation.host, status: isolation.status, gates: calls.slice(0, 2).map(c => [c.host, c.cwd]), sameBundle: calls.length >= 2 && calls[0]?.bundle === calls[1]?.bundle && calls[0]?.bundle !== '-' }, want: { host: facts[1]!.host, status: 'failed', gates: [[facts[1]!.host, 'merged'], [facts[1]!.host, 'main']], sameBundle: true } },
      { reason: 'landing orchestration does not run checks remotely and merge without local checks', got: { status: graph.status, remote: successRemote, local: localChecks.length, merges: successMerges }, want: { status: 'done', remote: ['tsc', 'isolation'], local: 0, merges: [`pr merge 42 --squash --match-head-commit ${'a'.repeat(40)} --body PR: #42\n\nSeat: -\nRuntime: -\nModel: -\nLand-Path: -`] } },
      { reason: 'failed isolation gate reaches merge', got: { done: failedGateGraph.status === 'done', merges: failedGateMerges, rejected: failedGateSteps.some(s => s.startsWith('isolation:') && s.includes('ISOLATION_PREFLIGHT result=failed') && s.includes('"rc":1')) }, want: { done: false, merges: [], rejected: true } },
      { reason: 'failed host probes reach merge', got: { done: failedProbeGraph.status === 'done', merges: failedProbeMerges, rejected: failedProbeSteps.some(s => s.startsWith('tsc-preflight:') && s.includes('TSC_PREFLIGHT result=unmeasured') && s.includes('"rc":2')) }, want: { done: false, merges: [], rejected: true } },
      { reason: 'empty successful host probes reach merge', got: { done: malformedProbeGraph.status === 'done', merges: malformedProbeMerges, rejected: malformedProbeSteps.some(s => s.startsWith('tsc-preflight:') && s.includes('TSC_PREFLIGHT result=unmeasured') && s.includes('"rc":2')) }, want: { done: false, merges: [], rejected: true } },
    ];
    for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
    const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
  },
}];