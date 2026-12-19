import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CHECKLIST-SET-FASTPATH-CONTRACT',
  title: 'Checklist set delegates unknown options to the full CLI',
  async run(ctx) {
    const entry = import.meta.resolve('../../../../bin/elanous.mjs');
    const marker = 'CHECKLIST_PROBE_REACHED_FULL_CLI';
    const flag = '--checklist-probe-unknown-option';
    const env = { ...process.env };
    delete env.ELANOUS_FAST_ROUTER;
    delete env.ELANOUS_FAST_ROOT;
    const args = [`--test=${ctx.universeRoot}`, `--config-dir=${ctx.universeRoot}`,
      'release', 'checklist', 'set', ctx.scenarioId, flag];
    const observedImport = spawnSync(process.execPath, ['-e', `
      Bun.plugin({
        name: 'observe-full-cli-load',
        setup(build) {
          build.onLoad({ filter: /[\\\\/]src[\\\\/]index\\.[jt]s$/ }, () => {
            throw new Error(${JSON.stringify(marker)});
          });
        },
      });
      process.argv = ['bun', 'elanous', ...${JSON.stringify(args)}];
      await import(${JSON.stringify(entry)});
    `], { env, encoding: 'utf8' });
    // the full CLI as a real child (light entry → fallback) — the one spawn door, same universe as the probe above
    const result = spawnElanousSync(args.filter(a => !a.startsWith('--config-dir=')), { stateDir: ctx.universeRoot, env, encoding: 'utf8' }) as { status: number | null; stderr: string };
    const diagnostic = `error: unknown option '${flag}'`;
    const diagnostics = result.stderr.split('\n').filter(line => line.includes(diagnostic));
    const observed = {
      reachedFullCli: observedImport.stderr.includes(marker),
      status: result.status,
      diagnosticCount: diagnostics.length,
    };
    ctx.recorder.event('checklist-set-option-fallback', observed);
    if (!observed.reachedFullCli || result.status !== 1 || diagnostics.join('\n') !== diagnostic) {
      return { ok: false, diff: JSON.stringify({ ...observed, stderr: result.stderr }) };
    }
    return { ok: true };
  },
}];
