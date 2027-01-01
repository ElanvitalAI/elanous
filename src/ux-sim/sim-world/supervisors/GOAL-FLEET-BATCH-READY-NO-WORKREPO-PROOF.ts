import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../../../kit/resource-facts/defaults.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

function fakeWorker(root: string, env: NodeJS.ProcessEnv) {
  return spawn(process.execPath, ['-e', `let s = ''; process.stdin.on('data', c => { s += c; if (!s.includes('\\n')) return; const [g] = JSON.parse(s.split('\\n')[0]); console.log(JSON.stringify({envelopes:[{id:g.id,goal:g.goal,lane:'remote',workerId:'child-1',state:'done',summary:'CLI completed',left:[]}]})); process.exit(0); });`], { cwd: root, env });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-BATCH-READY-NO-WORKREPO-PROOF',
  title: 'A refused clone falls through to a spot with an HQ bare repo and no fleet checkout',
  async run(ctx) {
    const root = ctx.universeRoot;
    const origin = join(root, 'origin');
    const bare = join(root, 'spot-b', ...DEFAULT_HQ_REPO_SEGMENTS);
    const env = { PATH: root + ':' + process.env.PATH, HOME: root, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1' } as unknown as NodeJS.ProcessEnv;
    const entry = join(import.meta.dir, '../../../../bin/elanous.mjs');
    symlinkSync(entry, join(root, 'eln'));
    const cli = spawnElanousSync(['--version'], { bin: entry, stateDir: root, cwd: root, env });
    if (cli.status !== 0) return { ok: false, reason: 'Spot CLI fixture failed', diff: String(cli.stderr ?? cli.error) };
    const git = (...args: string[]) => execFileSync('git', args, { env, cwd: root, encoding: 'utf8' }).trim();
    mkdirSync(join(root, 'spot-a'), { recursive: true });
    git('init', '-q', '-b', 'main', origin);
    git('-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'seed', '--allow-empty');
    git('clone', '-q', '--bare', origin, bare);
    const probes: string[] = [];
    const dispatches: string[] = [];
    const policy = loadFleetBatchPolicy();
    const remote = liveBatchRemote(origin, policy.pollMs, {
      exec: (argv) => {
        const host = argv.at(-2)!;
        const command = argv.at(-1)!;
        if (command.includes('command -v eln')) probes.push(host);
        if (command.includes('eln fleet batch --goals-file')) {
          dispatches.push(host);
          // Fake only the remote CLI: the adapter still sends its goal and parses the CLI receipt.
          return fakeWorker(root, env);
        }
        return spawn('sh', ['-c', command.replace(/^bash -lc /, 'sh -c ')], { cwd: root, env: { ...env, HOME: join(root, host) } });
      },
    });
    const local = async (): Promise<never> => { throw new Error('unexpected local dispatch'); };
    const result = await runFleetBatch({
      bodyKinds: { deliverables: { report: true }, deliverableCompletion: {}, completions: [], codeCompletions: [] },
      goals: [{ goal: 'Inspect checkout', deliverable: 'report' }], kind: 'child-harness', policy, hqHost: 'hq', hqIdentity: 'other',
      host: { hostname: 'coordinator', cpus: 1, load1: 1, totalRamMb: 32768, freeRamMb: 32768 },
      fleet: { spawn: local, stop: local, collect: local },
      remoteRoom: { slots: { 'spot-a': 1, 'spot-b': 1 }, skipped: [] },
      remote,
    });
    const [receipt] = result.envelopes;
    ctx.recorder.event('batch.checkout', { receipt, probes, dispatches });
    const checkout = join(root, 'spot-b', 'fleet-repo');
    if (receipt?.workerId !== 'child-1' || receipt.state !== 'done' || !/spot-a .*fleet checkout: clone .*failed/.test(receipt.summary)
      || !receipt.summary.includes('spot-b: CLI completed') || dispatches.join() !== 'spot-b'
      || probes.join() !== 'spot-a,spot-b,spot-b' || !readFileSync(join(checkout, '.git'), 'utf8').includes('repo.git/worktrees/')
      || git('-C', checkout, 'rev-parse', 'HEAD') !== git('-C', origin, 'rev-parse', 'main')) {
      return { ok: false, reason: 'Expected clone failure note then verified HQ worktree placement', diff: JSON.stringify({ receipt, probes, dispatches }) };
    }
    // Control: the same placement on the same empty spot with the preparation taken out. It must not be used.
    const bareHome = join(root, 'spot-c');
    mkdirSync(bareHome);
    const offered: string[] = [];
    let skipped = 0;
    const unprepared = liveBatchRemote(origin, policy.pollMs, {
      exec: (argv) => {
        const command = argv.at(-1)!;
        if (command.includes('eln fleet batch --goals-file')) { offered.push(argv.at(-2)!); return fakeWorker(root, env); }
        const probe = command.includes('command -v eln');
        if (!probe) skipped++;
        return spawn('sh', ['-c', probe ? command.replace(/^bash -lc /, 'sh -c ') : 'exit 0'], { cwd: root, env: { ...env, HOME: bareHome } });
      },
    });
    const refused = await runFleetBatch({
      bodyKinds: { deliverables: { report: true }, deliverableCompletion: {}, completions: [], codeCompletions: [] },
      goals: [{ goal: 'Inspect checkout', deliverable: 'report' }], kind: 'child-harness', policy, hqHost: 'hq', hqIdentity: 'other',
      host: { hostname: 'coordinator', cpus: 1, load1: 1, totalRamMb: 32768, freeRamMb: 32768 },
      fleet: { spawn: async () => ({ ok: false, reason: 'no local room' }) as never, stop: local, collect: local },
      remoteRoom: { slots: { 'spot-c': 1 }, skipped: [] }, remote: unprepared,
    });
    const without = refused.envelopes[0];
    ctx.recorder.event('batch.without-preparation', { without, offered, skipped });
    if (skipped !== 1 || offered.length !== 0 || without?.state === 'done' || !without?.summary.includes('spot-c') || existsSync(join(bareHome, 'fleet-repo'))) {
      return { ok: false, reason: 'Without the preparation the empty spot must be passed over with its reason', diff: JSON.stringify({ without, offered, skipped }) };
    }
    // The operations stopgap points fleet-repo at an existing source checkout.
    const source = join(root, 'spot-a', 'source');
    const link = join(root, 'spot-a', 'fleet-repo');
    git('clone', '-q', origin, source);
    symlinkSync(source, link);
    probes.length = 0;
    const ready = await remote.ready('spot-a');
    ctx.recorder.event('batch.symlink', { ready, probes });
    if (!ready || probes.join() !== 'spot-a' || readlinkSync(link) !== source) {
      return { ok: false, reason: 'Expected a single successful probe through the original symlink', diff: JSON.stringify({ ready, probes }) };
    }
    // An unreachable SSH host is not an empty checkout: never try to repair it.
    const unreachableCommands: string[] = [];
    const unreachable = liveBatchRemote(origin, policy.pollMs, {
      exec: (argv) => {
        unreachableCommands.push(argv.at(-1)!);
        return spawn(process.execPath, ['-e', 'process.exit(255)'], { cwd: root, env });
      },
    });
    const unreachableReady = await unreachable.ready('spot-unreachable');
    ctx.recorder.event('batch.unreachable', { ready: unreachableReady, calls: unreachableCommands.length });
    if (unreachableReady !== false || unreachableCommands.length !== 1) {
      return { ok: false, reason: 'Unreachable host must not trigger checkout preparation', diff: JSON.stringify({ unreachableReady, calls: unreachableCommands.length }) };
    }
    return { ok: true };
  },
}];
