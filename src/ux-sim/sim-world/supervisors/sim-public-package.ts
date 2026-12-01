// SIM-WORLD supervisors · SIM-PUBLIC-PACKAGE (0.4.13 P1):
// Verifies @elanous/sim internal-ref ratchet (0 hits) and empty-machine install ->
// init -> run -> watch -> approve -> re-run across seeds 1-5 on legacy & graph engines.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  stagePublicSimPackageInstall,
  verifyPublicSimPackageContract,
} from '../../public-package.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimPublicPackage(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const contract = verifyPublicSimPackageContract();
  if (!contract.ok) return fail('public-package-contract-failed', contract.issues);

  const installDir = join(ctx.universeRoot, `machine-s${ctx.seed}`);
  const projectDir = join(installDir, 'demo-project');
  const staged = stagePublicSimPackageInstall(installDir);

  const cliMod = await import(`${pathToFileURL(staged.binPath).href}?s=${ctx.seed}-${ctx.engine}`) as {
    runPublicSimCli: (argv: string[], opts?: { cwd?: string }) => { exitCode: number; payload?: Record<string, unknown>; error?: string };
  };

  const init = cliMod.runPublicSimCli(['init', '--dir', projectDir, '--agent', `demo-${ctx.seed}`], { cwd: installDir });
  if (init.exitCode !== 0) return fail('init-failed', init);

  const scenarioPath = join(projectDir, 'scenarios', `demo-${ctx.seed}.json`);
  const expectPath = join(projectDir, 'expect.json');
  const runDir = join(projectDir, '.sim-runs', `seed-${ctx.seed}`);

  const firstRun = cliMod.runPublicSimCli(['run', scenarioPath, '--seed', String(ctx.seed), '--out', runDir, '--expect', expectPath], { cwd: projectDir });
  if (firstRun.exitCode !== 0) return fail('first-run-failed', firstRun);

  const watch = cliMod.runPublicSimCli(['watch', runDir], { cwd: projectDir });
  if (watch.exitCode !== 0) return fail('watch-failed', watch);

  const approve = cliMod.runPublicSimCli(['approve', runDir, '--expect', expectPath, '--yes'], { cwd: projectDir });
  if (approve.exitCode !== 0) return fail('approve-failed', approve);

  const verifiedRun = cliMod.runPublicSimCli(['run', scenarioPath, '--seed', String(ctx.seed), '--out', runDir, '--expect', expectPath], { cwd: projectDir });
  const verdict = (verifiedRun.payload?.summary as { verdict?: string } | undefined)?.verdict;
  if (verifiedRun.exitCode !== 0 || verdict !== 'pass') return fail('post-approve-run-not-pass', verifiedRun);

  ctx.recorder.event('sim:public-package', {
    seed: ctx.seed,
    engine: ctx.engine,
    packageName: contract.packageName,
    scannedFiles: contract.refScan.scannedFiles.length,
    verdict,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-PUBLIC-PACKAGE',
    title: 'SIM-PUBLIC-PACKAGE verifies 0 internal refs and empty-machine install -> init/run/watch/approve across seeds 1-5',
    run: runSimPublicPackage,
  },
];
