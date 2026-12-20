import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { simWorldScenarios as placement } from './GOAL-FLEET-BATCH-READY-NO-WORKREPO-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export async function checkEmptyHost(home: string) {
  const origin = join(home, 'origin');
  const url = loadFleetConductorPolicy().placement.repoUrl;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    HOME: home, PATH: home + ':' + process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${origin}.insteadOf`, GIT_CONFIG_VALUE_0: url,
  };
  // Readiness looks up the CLI but must never launch it.
  writeFileSync(join(home, 'eln'), `#!/bin/sh\nexit 1\n`, { mode: 0o700 });
  writeFileSync(join(home, '.bash_profile'), 'export PATH="$HOME:$PATH"\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home, env, encoding: 'utf8', timeout: 10000 }).trim();
  git('init', '-q', '-b', 'main', origin);
  git('-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', 'seed', '--allow-empty');
  const head = git('-C', origin, 'rev-parse', 'main');
  const repo = join(home, 'fleet-repo');
  const host = 'spot-' + head.slice(0, 8);
  const commands: string[] = [];
  const outputs: string[] = [];
  const remote = liveBatchRemote(url, 10000, {
    exec(argv) {
      const command = argv.at(-1)!;
      const i = commands.push(command) - 1;
      outputs[i] = '';
      const child = spawn('sh', ['-c', command], { cwd: home, env });
      child.stdout.on('data', chunk => { outputs[i] += chunk; });
      return child;
    },
  });
  // Both lanes must see the same failed clone, then be able to retry on this adapter.
  env.GIT_CONFIG_KEY_0 = `url.${origin}-absent.insteadOf`;
  const failed = await Promise.allSettled([remote.ready(host), remote.ready(host)]);
  const refused = commands.length === 2 && failed.every(r => r.status === 'rejected'
    && String(r.reason).includes('fleet checkout: clone')) && !existsSync(repo);
  env.GIT_CONFIG_KEY_0 = `url.${origin}.insteadOf`;
  commands.length = 0;
  outputs.length = 0;
  const lanes = await Promise.all([remote.ready(host), remote.ready(host)]);
  const verified = refused && lanes.every(Boolean) && commands.length === 3 && commands[0] === commands[2]
    && outputs[2]?.trim() === head && existsSync(join(repo, '.git')) && git('-C', repo, 'rev-parse', 'HEAD') === head;
  return { verified, lanes, calls: commands.length, head, env, host };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48441-PROOF',
  title: 'Concurrent readiness, batch placement and spot catchup from empty homes',
  async run(ctx) {
    const placed = await placement[0]!.run(ctx);
    if (!placed.ok) return placed;
    const home = join(ctx.universeRoot, 'parallel');
    mkdirSync(home);
    const { verified, lanes, calls, head, env, host } = await checkEmptyHost(home);
    ctx.recorder.event('batch.parallel', { verified, lanes, calls, head });
    if (!verified) return { ok: false, reason: 'Expected one checkout and a matching HEAD re-probe for both lanes', diff: JSON.stringify({ lanes, calls, head }) };

    const spot = join(ctx.universeRoot, 'catchup');
    mkdirSync(spot);
    // Only run the checkout and version commands. Package and kernel changes belong to the image.
    writeFileSync(join(spot, 'ssh'), `#!/bin/bash
cmd="\${@: -1}"
case "$cmd" in
  "eln --version") echo ${head} ;;
  "dpkg -s "*|"unshare -rn "*|*"bun add "*) exit 0 ;;
  *) exec bash -c "$cmd" ;;
esac
`, { mode: 0o700 });
    const offer = catchupArg(loadSpotPolicy(), null);
    const actuator = join(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
    const result = spawnSync('bash', [actuator, 'version', host, JSON.stringify(offer)], {
      cwd: spot, env: { ...env, HOME: spot, ELANOUS_CLOUD_CLI_DIR: spot }, timeout: 10000, encoding: 'utf8',
    });
    const repo = join(spot, 'fleet-repo');
    const actual = existsSync(join(repo, '.git')) && execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'],
      { env, encoding: 'utf8', timeout: 10000 }).trim();
    ctx.recorder.event('spot.catchup', { status: result.status, actual });
    return result.status === 0 && actual === head ? { ok: true }
      : { ok: false, reason: 'Catchup did not create fleet-repo at main', diff: result.stderr };
  },
}];
