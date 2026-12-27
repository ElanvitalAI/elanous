import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { lintSimWorldDirectory, lintSimWorldYaml } from '../world-yaml-schema.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A5E8851E904B14C51D12-PROOF',
  title: 'Built-in world YAML lint accepts graph definitions and rejects injected internal inputs',
  async run(ctx) {
    const errors: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('yaml-lint.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    // Synthetic world events enter the same public linter used by the built-in-world test.
    const graphWorld = ['schema: 1', 'world: synthetic', 'graph:', '  nodes:', '    - id: worker', '      context: legitimate graph configuration', 'injections:', '  - at: +1s', '    logs:', '      - event: wake'].join('\n');
    const graph = lintSimWorldYaml(graphWorld, 'graph.yaml');
    check('graph definition accepted', graph.ok, true);
    check('graph errors', graph.errors, []);
    const injection = lintSimWorldYaml(['schema: 1', 'world: synthetic', 'injections:', '  - at: +1s', '    target: context.secret'].join('\n'), 'injection.yaml');
    check('internal injection rejected', injection.ok, false);
    check('internal injection error', injection.errors, ['injections[0].target: direct internal node input injection is forbidden; inject at a world boundary']);
    const root = join(ctx.universeRoot, 'user-worlds');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'invalid.yaml'), 'world: [broken\n');
    const external = lintSimWorldDirectory(root);
    check('external directory scans invalid yaml', [external.filesChecked, external.ok, external.failures.length], [1, false, 1]);
    const builtins = lintSimWorldDirectory(SIM_WORLD_PACK_ROOT);
    check('built-in directory passes', builtins.ok, true);
    check('built-in failures', builtins.failures, []);
    check('memory pack present', builtins.results.some(r => r.world === 'memory' && r.format === 'module-pack'), true);
    check('smart merge pack present', builtins.results.some(r => r.world === 'smart-merge' && r.format === 'module-pack'), true);
    check('secret world present', builtins.results.some(r => r.world === 'secret-export-import' && r.format === 'declarative-world'), true);
    return errors.length ? { ok: false, reason: 'world YAML lint regression', diff: errors.join('\u2028') } : { ok: true };
  },
}];
