import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fleetCheckoutScript, remoteHomePath } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { catchupArg, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { checkEmptyHost } from './GOAL-REPAIR-48441-PROOF.js';
import { simWorldScenarios as placement } from './GOAL-FLEET-BATCH-READY-NO-WORKREPO-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const injectedFailure = 'injected-middle-failure';

async function pass(ctx: SimWorldScenarioContext, root: string, injectFailure = false) {
  const placed = await placement[0]!.run({ ...ctx, universeRoot: root });
  if (!placed.ok) return placed;
  if (injectFailure) throw new Error(injectedFailure);
  const home = join(root, 'parallel');
  mkdirSync(home);
  const { verified, lanes, calls, head, env, host } = await checkEmptyHost(home);
  ctx.recorder.event('batch.parallel', { verified, lanes, calls });
  if (!verified) return { ok: false as const, reason: 'Concurrent failure must be retryable and rechecked', diff: JSON.stringify({ lanes, calls }) };

  const spot = join(root, 'catchup');
  mkdirSync(spot);
  symlinkSync(process.execPath, join(spot, 'bun'));
  const offer = { ...catchupArg(loadSpotPolicy(), null), gitIdentity: undefined };
  const policy = loadFleetConductorPolicy();
  const shared = fleetCheckoutScript(policy);
  if (offer.checkoutScript !== `test -e ${remoteHomePath(policy.placement.remoteRepo)}/.git || {\n${shared}\n}`) return { ok: false as const, reason: 'Catchup must use only the shared checkout script', diff: `Unexpected checkout script: ${offer.checkoutScript}` };
  writeFileSync(join(spot, 'checkout-script'), offer.checkoutScript);
  // This fake SSH is closed by default: only the exact checkout script runs locally.
  // It never executes arbitrary commands, package managers, sudo, or network clients.
  writeFileSync(join(spot, 'ssh'), `#!/bin/bash
cmd="\${@: -1}"
if [[ "$cmd" == "$(cat "$HOME/checkout-script")" ]]; then exec bash -c "$cmd"; fi
case "$cmd" in
  *packages-missing*) echo 'pack: none' ;;
  *'eln --version'*) echo '${head}' ;;
  'bash -s'|*'check_packages()'*|'unshare -rn '*|*'bun add '*|'mkdir -p '*) exit 0 ;;
  *) echo 'unexpected synthetic SSH command' >&2; exit 1 ;;
esac
`, { mode: 0o700 });
  const actuator = join(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
  const result = spawnSync('bash', [actuator, 'version', host, JSON.stringify(offer)], {
    cwd: spot, env: { ...env, PATH: spot + ':' + dirname(process.execPath) + ':' + env.PATH, HOME: spot, TMPDIR: spot, ELANOUS_CLOUD_CLI_DIR: spot }, timeout: 10000, encoding: 'utf8',
  });
  const repo = join(spot, 'fleet-repo');
  const actual = existsSync(join(repo, '.git')) && execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { env: { ...env, HOME: spot }, encoding: 'utf8', timeout: 10000 }).trim();
  ctx.recorder.event('spot.catchup', { status: result.status, actual });
  return result.status === 0 && actual === head ? { ok: true as const }
    : { ok: false as const, reason: 'Catchup must create fleet-repo at main', diff: `${result.stderr}\n${result.stdout}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-READY-NO-WORKREPO',
  title: 'Missing checkout is prepared and rechecked before batch; catchup creates it',
  async run(ctx) {
    const remoteSource = ctx.readProduct('src/worker/fleet-batch-remote.ts');
    const batchSource = ctx.readProduct('src/worker/fleet-batch.ts');
    for (const path of ['src/kit/fleet-conductor/index.ts', 'src/res-graphs/spot-workers.ts', 'scripts/res/spot-actuator.sh']) ctx.readProduct(path);
    const checkout = fleetCheckoutScript(loadFleetConductorPolicy());
    if (!checkout.includes('https://github.com/joosung80/elanous-agent.git')) return { ok: false, reason: 'Checkout must use the canonical remote', diff: `Unexpected checkout script: ${checkout}` };
    if (/\b(?:scp|rsync)\b|(?:cp|install)\s+[^\n]*(?:\.ssh|credentials|id_rsa|id_ed25519)/i.test(checkout)) return { ok: false, reason: 'Checkout must not copy credentials', diff: 'Checkout script contains a credential-copy command' };
    if (/\bshadow\b/i.test(remoteSource + batchSource)) return { ok: false, reason: 'Batch placement must not have shadow mode', diff: 'Batch source contains shadow mode' };
    for (const attempt of [1, 2]) {
      const root = mkdtempSync(join(ctx.universeRoot, 'fleet-batch-'));
      let failureObserved = false;
      try {
        const outcome = await pass(ctx, root, attempt === 1);
        if (!outcome.ok) return outcome;
      } catch (error) {
        if (attempt !== 1 || !(error instanceof Error) || error.message !== injectedFailure) throw error;
        failureObserved = true;
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
      if (attempt === 1 && !failureObserved) return { ok: false, reason: 'Middle failure was not observed', diff: 'Expected injected middle failure; none was observed' };
      if (existsSync(root)) return { ok: false, reason: 'Scene did not clean up its universe', diff: `Temporary universe still exists: ${root}` };
      ctx.recorder.event('batch.cleanup', { attempt, failureObserved });
    }
    return { ok: true };
  },
}];
