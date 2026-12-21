import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { installShims, loadOffloadPolicy } from '../../../kit/heavy-offload/live.js';
import { elanousBinDir, prependElanousBinToPath } from '../../../instance/cli-bin.js';
import { classify, policyDigest } from '../../../kit/heavy-offload/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { loadHandSpawnPolicy, type HandsModels } from '../../../kit/hand-spawn/index.js';
import { spawnHand, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { simCli } from '../../in-process-cli.js';

async function handCheck(home: string): Promise<string | null> {
  const handPolicy = loadHandSpawnPolicy();
  const entry = Object.entries(handPolicy.models).find(([, value]) => value.runtime === 'eln' && value.hands);
  const host = DEFAULT_HOSTS[0]?.host;
  if (!entry || !host || !entry[1].hands) return 'missing fixture policy';
  const policy = loadOffloadPolicy();
  const hands: HandsModels = { models: { [entry[1].hands]: { provider: 'sim-provider', model: 'sim-model-a' } } };
  let exists = true; let failPolicy = false;
  const logs: string[] = [];
  const deps: SpawnDeps = {
    elsTarget: () => true,
    run: (argv) => argv.includes('test') ? { status: exists ? 0 : 1, stdout: '', stderr: '' } : { status: 0, stderr: '', stdout: `HANDSPAWN-PROBE ${JSON.stringify({ platform: 'linux', home, cores: Math.ceil(handPolicy.hostCap.max / handPolicy.hostCap.perCore), memMb: Math.ceil(handPolicy.memoryMb.eln / handPolicy.hostCap.memoryShare), eln: true, shellKeyEnv: [] })}\n` },
    sleep: async () => {}, now: () => Date.now(), log: (line) => logs.push(line), elsBin: '', elnBin: '',
    hqSsh: () => host, gateDomain: () => undefined, hqSeatsRoot: () => home,
    registry: { rows: () => [], bind: () => {}, remove: () => {} },
    federation: { read: () => `hosts:\n  ${host}: {}\n`, write: () => {}, lint: async () => [] },
    panes: async () => [], readScreen: async () => null, screenClass: () => null, workEvents: () => [], paceById: () => ({}), codexAccountOrder: () => [], releaseCell: async () => '',
    offload: { loadPolicy: () => { if (failPolicy) throw new Error('fixture'); return policy; }, hqHosts: () => [host] },
  };
  const dryRunHand = () => spawnHand({ host, model: entry[0], dryRun: true }, handPolicy, hands, deps, () => '', () => '');
  const normal = await dryRunHand();
  const dir = policy.paths.shimDir.replace(/^~/, home);
  if (normal.outcome !== 'dry-run' || !normal.launch?.includes(dir) || !normal.launch.includes('ELANOUS_HOST_ROLE=hq')) return 'dry-run launch missing shim or role';
  const launchPath = /\bPATH=([^\s]+)/u.exec(normal.launch)?.[1];
  if (!launchPath) return 'dry-run path missing';
  const runtimeBin = join(home, 'runtime-bin');
  mkdirSync(runtimeBin, { recursive: true });
  writeFileSync(join(runtimeBin, 'eln'), '');
  const childEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', HOME: home, PATH: launchPath, ELANOUS_HOST_ROLE: 'hq' };
  const injectedPath = prependElanousBinToPath(childEnv, { home, scriptPath: join(runtimeBin, 'eln') }).split(':');
  if (injectedPath.indexOf(dir) < 0 || injectedPath.indexOf(dir) >= injectedPath.indexOf(runtimeBin)) return 'child path bypasses shim';
  exists = false;
  const missing = await dryRunHand();
  if (!missing.notes.some((note) => note.includes('offload shim missing')) || !logs.some((line) => line.includes('offload shim missing'))) return 'missing shim not observed';
  failPolicy = true;
  const failed = await dryRunHand();
  if (!failed.notes.some((note) => note.includes('offload policy load failed')) || !logs.some((line) => line.includes('offload policy load failed'))) return 'policy failure not observed';
  return null;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const home = join(ctx.universeRoot, `offload-${ctx.engine}-${ctx.seed}`);
  const real = join(home, 'real');
  mkdirSync(real, { recursive: true });
  const tool = join(real, 'bun');
  writeFileSync(tool, '#!/bin/sh\nprintf "real:%s\\n" "$*"\n');
  chmodSync(tool, 0o755);
  let reads = 0; let policyText = '';
  const snapshot = installShims({ home, dir: join(home, 'snapshot'), eln: ['/nonexistent'], hqHosts: [], self: 'sim', readPolicyText: (path) => { reads++; policyText = readFileSync(path, 'utf8'); return policyText; } });
  if (reads !== 1 || !readFileSync(snapshot.rules, 'utf8').includes(`@${policyDigest(policyText)}`)) return { ok: false, reason: 'policy-snapshot', diff: `reads=${reads}` };
  const cliDir = loadOffloadPolicy().paths.shimDir.replace(/^~/, home);
  const cli = await simCli(['offload', 'shims', 'install', '--json', '--test', '--config-dir', home], {
    mode: 'spawn', stateRoot: home, configRoot: home, allowPaths: [['offload', 'shims', 'install']],
    env: { HOME: home, XDG_DATA_HOME: undefined, ELANOUS_CONFIG_DIR: home, RESOURCE_FACTS_POLICY: join(home, 'resource-policy.json') },
  });
  if (cli.exitCode !== 0) return { ok: false, reason: 'isolated-cli-install', diff: cli.stderr };
  const installed = JSON.parse(cli.stdout) as { dir: string; rules: string };
  const stable = join(elanousBinDir({ NODE_ENV: 'test' }, home), 'eln');
  if (installed.dir !== cliDir || !readFileSync(installed.rules, 'utf8').includes(stable)) return { ok: false, reason: 'isolated-cli-wrapper', diff: 'installation path or stable wrapper mismatch' };
  mkdirSync(elanousBinDir({ NODE_ENV: 'test' }, home), { recursive: true });
  writeFileSync(stable, '#!/bin/sh\nprintf "remote:%s\\n" "$*"\n');
  chmodSync(stable, 0o755);
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: `${installed.dir}:${real}:/usr/bin:/bin`, ELANOUS_HOST_ROLE: 'hq' };
  const watch = spawnSync(join(installed.dir, 'bun'), ['test', '--watch'], { env, encoding: 'utf8' });
  if (watch.status !== 0 || watch.stdout !== 'real:test --watch\n') return { ok: false, reason: 'watch-not-local', diff: `${watch.status}:${watch.stdout}` };
  const regular = spawnSync(join(installed.dir, 'bun'), ['test'], { env, encoding: 'utf8' });
  if (regular.status !== 0 || !regular.stdout.startsWith('remote:offload run --class bun-test ')) return { ok: false, reason: 'noninteractive-not-offloaded', diff: `${regular.status}:${regular.stdout}` };
  writeFileSync(installed.rules, 'if true; then\n');
  const broken = spawnSync(join(installed.dir, 'bun'), ['test'], { env, encoding: 'utf8' });
  if (broken.status !== 0 || broken.stdout !== 'real:test\n' || !broken.stderr.includes('invalid rules')) return { ok: false, reason: 'broken-rules', diff: `${broken.status}:${broken.stdout}:${broken.stderr}` };
  if (classify(loadOffloadPolicy(), 'bun', ['test'])?.id !== 'bun-test') return { ok: false, reason: 'classification-regression', diff: 'noninteractive test not classified' };
  const handFailure = await handCheck(home);
  if (handFailure) return { ok: false, reason: 'hand-spawn', diff: handFailure };
  ctx.recorder.event('heavy-offload-shim-harden', { watch: 'local', brokenRules: 'local', noninteractive: 'bun-test', hand: 'dry-run' });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'HEAVY-OFFLOAD-SHIM-HARDEN', title: 'Heavy offload shim fail-open and interactive pass-through', run }];
