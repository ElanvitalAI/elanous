import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63451-PROOF',
  title: 'Explicit real CLI and fleet fake-brain protection share the boot path',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, '.elanous-test');
    mkdirSync(root, { recursive: true });
    const module = new URL('../../../cli/universe-flags.ts', import.meta.url).href;
    const probe = `import { applyCliUniverseFlags } from ${JSON.stringify(module)};
      process.argv = [process.execPath, 'elanous', 'agent', ...JSON.parse(process.env.PROBE_ARGS!)];
      applyCliUniverseFlags();
      console.log(JSON.stringify({ mode: process.env.ELANOUS_LLM_MODE }));`;
    const boot = (args: string[], extra: Record<string, string> = {}) => {
      const child = spawnSync(process.execPath, ['-e', probe], {
        cwd: universeRoot,
        env: { PATH: process.env.PATH, HOME: universeRoot, NODE_ENV: 'test', PROBE_ARGS: JSON.stringify(args), ...extra },
        encoding: 'utf8', timeout: 20_000,
      });
      if (child.error || child.status !== 0) throw new Error(`CLI boot failed: ${child.error ?? child.stderr}`);
      return JSON.parse(child.stdout.trim()).mode;
    };
    try {
      const observed = {
        explicitReal: boot(['--config-dir', root, '--real-llm']),
        fleetFake: boot(['--config-dir', root, '--real-llm'], { ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' }),
        testFake: boot([`--test=${root}`, '--real-llm']),
        explicitFake: boot(['--config-dir', root, '--fake-llm']),
      };
      recorder.event('cli.brain-modes', observed);
      return observed.explicitReal === 'real' && observed.fleetFake === 'fake'
        && observed.testFake === 'fake' && observed.explicitFake === 'fake'
        ? { ok: true } : simWorldFailure(JSON.stringify(observed), 'CLI brain mode parity failed');
    } catch (error) {
      return simWorldFailure(String(error), 'CLI boot did not complete');
    }
  },
}];
