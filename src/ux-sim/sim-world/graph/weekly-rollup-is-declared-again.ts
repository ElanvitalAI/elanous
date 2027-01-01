import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import { loadGraphPluginFromDir } from '../../../graph-runner/graph-manifest-loader.js';
import { checkShippedGraphs } from './WEAVE-SHIPPED-ALL-INSTALL.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEEKLY-ROLLUP-IS-DECLARED-AGAIN',
  title: 'Shipped Weave graphs are declared and undeclared rights are refused',
  async run(ctx) {
    try {
      const result = await checkShippedGraphs(repo, join(ctx.universeRoot, 'state'));
      ctx.recorder.event('shipped.graphs', result);
      const fixture = join(ctx.universeRoot, 'without-right');
      cpSync(join(repo, 'plugins/weekly-rnd-rollup'), fixture, { recursive: true });
      const yaml = join(fixture, 'plugin.yaml');
      writeFileSync(yaml, readFileSync(yaml, 'utf8').replace(', weekly-rnd', ''));
      writeFileSync(join(fixture, 'plugin.json'), compilePluginYaml(fixture));
      let refused = '';
      try { loadGraphPluginFromDir(fixture); } catch (error) { refused = String(error); }
      if (!refused.includes('graph.manifest-denied: capability weekly-rnd.compute@1'))
        return { ok: false, diff: `missing named denial: ${refused}` };
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error), reason: String(error) };
    }
  },
}];
