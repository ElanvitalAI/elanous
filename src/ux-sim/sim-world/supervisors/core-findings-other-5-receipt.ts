import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { loadSimEvidencePolicy, passingSimSeed, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldFailure, type SimWorldScenarioContext } from '../types.js';

const head = '7c50b6baf337132ec688d6b833cd8a9b40a4746f';
const scene = 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2';

/** The local remote device executes the desk's actual command on the exact original checkout. */
export async function checkOriginalReceipt(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const repo = resolve(process.cwd());
  const checkout = join(root, 'remote-checkout');
  const intake = join(root, '.elanous-test');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  for (const tool of ['ssh', 'scp']) writeFileSync(join(bin, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  if (process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED === '1') {
    // This local remote is already inside the kernel's network-zero sandbox. macOS
    // refuses a nested sandbox, so its bun device runs the original kernel inline.
    // The kernel still measures HEAD and produces the summary the desk consumes.
    const runner = join(root, 'remote-sim-runner.ts');
    writeFileSync(runner, `
      const args = process.argv.slice(2);
      const value = (flag: string) => args[args.indexOf(flag) + 1];
      const stateRoot = args.find(a => a.startsWith('--test='))!.slice(7);
      const { runSimWorlds } = await import(process.cwd() + '/src/ux-sim/sim-world/kernel.ts');
      const result = await runSimWorlds({ worldId: args[4], stateRoot, seed: Number(value('--seed')),
        engine: value('--engine'), only: value('--only'), runId: value('--run-id'), expectBaseFile: null, isolate: 'inline' });
      console.log(JSON.stringify({ ok: result.ok }));
      if (!result.ok) process.exitCode = 1;
    `);
    const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\nif [ "$1" = bin/elanous.mjs ]; then shift; exec ${quote(process.execPath)} ${quote(runner)} "$@"; fi\nexec ${quote(process.execPath)} "$@"\n`, { mode: 0o755 });
  }
  const env = { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: home, TMPDIR: root, NODE_ENV: 'test' as const, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
  execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', repo, checkout], { env, stdio: 'pipe' });
  execFileSync('git', ['checkout', '--quiet', head], { cwd: checkout, env, stdio: 'pipe' });
  symlinkSync(join(repo, 'node_modules'), join(checkout, 'node_modules'), 'dir');
  const policy = { ...loadSimEvidencePolicy(), roots: [intake], publish: { root: intake, host: null } };
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const requested = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: {
    world: 'supervisors', scene, pr: '48038', head, cell: 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2', version: 'v1',
  } }, Date.parse('2026-12-24T00:00:00Z'));
  const dispatched = dispatchOnce(store, kinds, { nowMs: Date.parse('2026-12-24T00:00:01Z'), runnerHost: 'sim',
    alive: () => true, kill: () => {}, room: () => [{ host: 'synthetic-remote', free: 1, tags: ['capability:userns'] }], sceneTools: () => [], launch: () => process.pid });
  const before = store.read(requested.job.key);
  if (before?.status !== 'running') return simWorldFailure(JSON.stringify({ before, dispatched }), 'desk did not dispatch the scene request');
  const done = runJobOnce(root, requested.job.key, () => Date.parse('2026-12-24T00:00:02Z'), { sceneDevices: {
    repo, runRoot: intake, policy,
    runRemote: opts => {
      if (opts.commit !== head || !Array.isArray(opts.argv)) return { kind: 'infra', reason: 'remote was not pinned to the original head' };
      const [command, ...args] = opts.argv;
      if (!command) return { kind: 'infra', reason: 'remote command missing' };
      const result = spawnSync(command, args, { cwd: checkout, env, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs });
      if (result.status === null) return { kind: 'infra', reason: String(result.error ?? 'remote command failed') };
      return { kind: 'ran', rc: result.status, stdout: result.stdout, stderr: result.stderr, commit: head, host: opts.host, ms: 0 };
    },
  } });
  if (done?.status !== 'done' || done.result?.rc !== 0 || done.result.simHead !== head)
    return simWorldFailure(JSON.stringify(done), 'desk did not complete the pinned request');
  const summaries = readSimSummaries(policy);
  for (let seed = 1; seed <= 5; seed++) {
    const runId = `48038-${head.slice(0, 12)}-s${seed}-${scene}`;
    const receipt = summaries.find(s => s.runId === runId);
    if (!receipt || !passingSimSeed(JSON.stringify(receipt.summary), { runId, head, seed, world: 'supervisors', scene }, policy))
      return simWorldFailure(JSON.stringify({ seed, receipt }), 'original-head receipt missing from intake');
  }
  ctx.recorder.event('original-head-receipts', { head, seeds: 5, engines: policy.engines });
  return { ok: true } as const;
}
