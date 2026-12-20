import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldScenarios as checkout } from '../supervisors/GOAL-FLEET-BATCH-READY-NO-WORKREPO-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-BATCH-READY-LIVE-DISPATCH-PROOF',
  title: 'Prepared spot checkout dispatches through the live remote adapter',
  async run(ctx) {
    const receipt = await checkout[0]!.run(ctx);
    if (!receipt.ok) return receipt;
    // Exercise the CLI universe entry point in fresh processes, not the parent sim's cached configuration.
    const module = join(import.meta.dir, '../../../cli/universe-flags.ts');
    const root = join(ctx.universeRoot, '.elanous-test');
    const modes: string[] = [];
    for (const variant of ['test', 'sim', 'explicit']) {
      const script = `import { applyCliUniverseFlags } from ${JSON.stringify(module)};
        process.argv = [process.execPath, 'elanous', 'dev', '--implement', ${JSON.stringify(root)}, 'fixture'];
        if (${JSON.stringify(variant)} === 'test') process.argv.splice(3, 0, '--test=' + ${JSON.stringify(root)});
        else process.argv.splice(3, 0, '--config-dir');
        if (${JSON.stringify(variant)} === 'explicit') process.argv.push('--fake-llm');
        applyCliUniverseFlags(); console.log(process.env.ELANOUS_LLM_MODE ?? 'real');`;
      const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', cwd: ctx.universeRoot,
        env: { HOME: ctx.universeRoot, PATH: process.env.PATH, NODE_ENV: 'test',
          ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
          ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_STATE_DIR: root,
          ...(variant === 'sim' ? { ELANOUS_SIM_UNIVERSE: '1' } : {}) } });
      modes.push(child.status === 0 ? child.stdout.trim() : `exit ${child.status}: ${child.stderr}`);
    }
    ctx.recorder.event('batch.universe-modes', { modes });
    if (modes.join(',') !== 'fake,fake,fake') return { ok: false, reason: 'Test, sim and explicit fake must select fake', diff: JSON.stringify(modes) };
    return { ok: true };
  },
}];
