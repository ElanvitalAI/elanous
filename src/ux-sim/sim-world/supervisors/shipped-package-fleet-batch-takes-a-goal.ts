// Pack the current product, install its archive in an isolated home and enter the installed fleet CLI.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHIPPED-PACKAGE-FLEET-BATCH-TAKES-A-GOAL',
  title: 'Installed fleet batch takes a goal without one of our scenes',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const home = join(ctx.universeRoot, 'home');
    const install = join(ctx.universeRoot, 'install');
    const repo = join(ctx.universeRoot, 'repo');
    for (const dir of [home, install, repo]) mkdirSync(dir, { recursive: true });
    // npm's JSON output lists every packaged file and can overflow spawnSync's default buffer.
    const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', install], { cwd: root, encoding: 'utf8' });
    if (pack.status !== 0) return simWorldFailure(`npm pack: ${pack.error ?? pack.stderr}`, 'npm pack failed');
    const filename = pack.stdout.trim();
    if (!filename.endsWith('.tgz')) return simWorldFailure(pack.stdout || 'empty npm pack output', 'npm pack returned no archive');
    // The sim sandbox is network-zero: Bun installs the archive and its dependencies from its local package cache.
    writeFileSync(join(install, 'package.json'), JSON.stringify({ name: 'fleet-scene-install', private: true, dependencies: { elanous: `file:${join(install, filename)}` } }));
    const cache = process.env.BUN_INSTALL_CACHE_DIR || join(process.env.BUN_INSTALL || join(homedir(), '.bun'), 'install/cache');
    const installed = spawnSync(process.execPath, ['install', '--offline', `--cache-dir=${cache}`], { cwd: install, encoding: 'utf8', env: { ...process.env, HOME: home } });
    if (installed.status !== 0) return simWorldFailure(`bun install: ${installed.error ?? installed.stderr}`, 'archive installation failed');
    const pkg = join(install, 'node_modules/elanous');
    if (existsSync(join(pkg, 'src/ux-sim/worlds'))) return simWorldFailure('src/ux-sim/worlds is in the package', 'our scenes were shipped');
    const preload = join(ctx.universeRoot, 'devices.ts');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
const batch = await import(${JSON.stringify(join(pkg, 'src/worker/fleet-batch.ts'))});
const hq = await import(${JSON.stringify(join(pkg, 'src/worker/fleet-hq.ts'))});
const brain = await import(${JSON.stringify(join(pkg, 'src/kit/brain-supply/index.ts'))});
const child = await import(${JSON.stringify(join(pkg, 'src/worker/fleet-child-harness.ts'))});
spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: null, remote: () => false });
spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'sim', totalRamMb: 65536, freeRamMb: 60000, cpus: 16, load1: 0 });
spyOn(brain, 'brainReceiptFor').mockImplementation(async req => ({ ok: true, receipt: { id: 'sim-brain', shape: req.shape, brain: { name: 'invented', model: 'invented', provider: 'sim', billing: 'subscription' }, seed: {}, expiresAt: '2099-01-01T00:00:00Z', attempts: [] } }));
spyOn(child, 'createChildHarnessFleetDriver').mockReturnValue({ id: 'child-harness', spawn: async () => ({ ref: 'fake-body', registryId: 'fake-body', adopt: false }), collect: async () => ({ result: { ok: true, summary: 'fake AI completed' } }), stop: async () => 'stopped', cleanup: async () => ({ salvaged: [], removed: [], left: [] }) });`);
    // What a customer can prove with: a test of the own project. It names no scene and no device of ours.
    writeFileSync(join(repo, 'task.test.ts'), "import { expect, test } from 'bun:test';\ntest('the task', () => expect(1).toBe(1));\n");
    const makeGoal = (scene?: string) => {
      const proof = scene ? { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } : { kind: 'test', ref: 'task.test.ts', status: 'exists' };
      const event = scene ? proof : { kind: 'synthetic', ref: 'bun test task.test.ts', status: 'exists' };
      return [{ id: 'SYNTHETIC-CELL', goal: 'Complete a synthetic task', deliverable: 'data', indivisible: true,
        contract: { contract: 'goal-contract@1', ...(scene ? { sim: { device: 'supervisors', status: 'exists' } } : {}), core: [{ id: 'C1', claim: 'Complete a task', security4: 'none', proof }], edges: [{ id: 'E1', case: 'Task boundary', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A task arrives', proof: event }] } }];
    };
    const goals = join(ctx.universeRoot, 'goals.json');
    const run = async (scene?: string) => {
      writeFileSync(goals, JSON.stringify(makeGoal(scene)));
      return simCli(['fleet', 'batch', '--goals-file', goals, '--repo', repo, '--no-decompose', '--json', '--brain', 'invented'], {
        mode: 'spawn', entrypoint: join(pkg, 'bin/elanous.mjs'), allowPaths: [['fleet', 'batch']], stateRoot: join(home, 'state'), configRoot: join(home, 'config'),
        cwd: repo, env: { HOME: home, BUN_OPTIONS: `--preload ${preload}` },
      });
    };
    const accepted = await run();
    if (!accepted.stdout.trim()) return simWorldFailure(`accepted CLI returned ${accepted.exitCode}: ${accepted.stderr}`, 'installed goal not accepted');
    let good: any;
    try { good = JSON.parse(accepted.stdout); } catch { return simWorldFailure(accepted.stdout, 'installed goal returned invalid JSON'); }
    if (accepted.exitCode !== 0 || good.envelopes?.length !== 1 || good.envelopes[0]?.state !== 'done') return simWorldFailure(JSON.stringify({ exit: accepted.exitCode, good, stderr: accepted.stderr }), 'installed goal not accepted');
    const missing = await run('SCENE-ABSENT-FROM-INSTALLED-PACKAGE');
    let bad: any;
    try { bad = JSON.parse(missing.stdout); } catch { return simWorldFailure(missing.stderr || missing.stdout || 'empty response', 'missing scene returned invalid JSON'); }
    const envelope = bad.envelopes?.[0];
    const expected = `principles-lint core-edge-proof @launch · SYNTHETIC-CELL: ${['C1', 'E1', 'U1'].map(row => `${row} proof unavailable: supervisors/SCENE-ABSENT-FROM-INSTALLED-PACKAGE (this installation carries no scenes)`).join(' · ')} → This installation carries no scenes, so no sim block is asked for: prove every row with a test file, or with a command such as «bun test <file>»`;
    if (bad.envelopes?.length !== 1 || envelope?.state !== 'refused' || envelope.summary !== expected) return simWorldFailure(JSON.stringify({ exit: missing.exitCode, bad, stderr: missing.stderr }), 'missing scene not exclusively refused');
    ctx.recorder.event('installed-batch', { accepted: good.envelopes[0].state, missing: envelope.summary });
    return { ok: true };
  },
}];
