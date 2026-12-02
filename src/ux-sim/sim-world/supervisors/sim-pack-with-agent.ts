// SIM-WORLD supervisors · SIM-PACK-WITH-AGENT (0.4.13 P1):
// Discovers bundled plugins declaring `scenes:` in `plugin.yaml`, verifies compiled `plugin.json`
// parity, and executes every bundled verification scene deterministically across seeds 1-5.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import { manifestPluginScenes, runBundledPluginScenes } from '../../../plugins/install/plugin-scenes.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimPackWithAgent(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pluginsRoot = join(REPO, 'plugins');
  const exemplarDirs = readdirSync(pluginsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(pluginsRoot, entry.name))
    .filter((dir) => existsSync(join(dir, 'plugin.yaml')) && manifestPluginScenes(dir).scenes.length > 0)
    .sort();

  if (exemplarDirs.length === 0) {
    return fail('no-plugin-declares-scenes', pluginsRoot);
  }

  const verifiedPlugins: string[] = [];
  for (const dir of exemplarDirs) {
    const compiled = compilePluginYaml(dir);
    const committed = readFileSync(join(dir, 'plugin.json'), 'utf8');
    if (compiled !== committed) {
      return fail('plugin-json-stale', dir);
    }
    const report = runBundledPluginScenes(dir, { seed: ctx.seed });
    if (!report.ok || report.passedCount !== report.sceneCount || report.sceneCount === 0) {
      return fail('bundled-scenes-failed', report);
    }
    verifiedPlugins.push(`${report.pluginId}:${report.passedCount}/${report.sceneCount}`);
  }

  ctx.recorder.event('sim:pack-with-agent', {
    seed: ctx.seed,
    engine: ctx.engine,
    verifiedPlugins,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-PACK-WITH-AGENT',
    title: 'SIM-PACK-WITH-AGENT verifies plugin.yaml scenes pointers and bundled sim auto-execution across seeds 1-5',
    run: runSimPackWithAgent,
  },
];
