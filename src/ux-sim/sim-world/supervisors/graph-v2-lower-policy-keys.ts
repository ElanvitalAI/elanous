import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertGraphManifestRecipeAllowed,
  assertGraphManifestSkillAllowed,
  loadGraphPluginFromDir,
} from '../../../graph-runner/graph-manifest-loader.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphV2LowerPolicyKeys(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const gId = `v2-policy-sim-s${seed}`;
  const allowedRecipe = `cmd:check-s${seed}`;
  const forbiddenRecipe = `cmd:destroy-s${seed}`;
  const allowedSkill = `team${seed}/triage`;
  const forbiddenSkill = `team${seed}/exfil`;

  const source = `apiVersion: elanous.dev/graph/v2
graph: { id: ${gId}, version: 1.0.0, layer: flow, purpose: sim-seed-${seed} }
entry: step_read
allow:
  recipes: [${allowedRecipe}]
  skills: [team${seed}/*]
  capabilities: [store]
  maxSideEffects: write
forbid:
  recipes: [${forbiddenRecipe}]
  skills: [${forbiddenSkill}]
  capabilities: [notify]
policy:
  retry_cap: { type: int, bounds: [1, 5], default: 2 }
nodes:
  - id: step_read
    type: store
    requires: store.read@1
    with: { op: list, cap: '$policy.retry_cap' }
edges:
  - { from: step_read, to: done }
terminal: [done]
`;

  const lowered = lowerGraphV2(source, { label: `${gId}.yaml` });
  if (lowered.errors.length > 0 || !lowered.manifest || !lowered.template) {
    return { ok: false, reason: 'lower-failed', diff: JSON.stringify(lowered.errors) };
  }

  // 1. v1 enforcer permits allowed recipe/skill/capability
  try {
    assertGraphManifestRecipeAllowed(lowered.manifest, allowedRecipe);
    assertGraphManifestRecipeAllowed(lowered.manifest, 'none', new Set(), 'store.read@1');
    assertGraphManifestSkillAllowed(lowered.manifest, allowedSkill);
  } catch (err) {
    return { ok: false, reason: 'allowed-denied', diff: String(err) };
  }

  // 2. v1 enforcer blocks forbidden recipe/skill/capability (deny overrides allow)
  let deniedCount = 0;
  for (const check of [
    () => assertGraphManifestRecipeAllowed(lowered.manifest!, forbiddenRecipe),
    () => assertGraphManifestRecipeAllowed(lowered.manifest!, 'none', new Set(), 'notify.channel@1'),
    () => assertGraphManifestSkillAllowed(lowered.manifest!, forbiddenSkill),
  ]) {
    try {
      check();
    } catch {
      deniedCount += 1;
    }
  }
  if (deniedCount !== 3) {
    return { ok: false, reason: 'forbid-not-enforced', diff: JSON.stringify({ deniedCount }) };
  }

  // 3. loadGraphPluginFromDir loads v2-generated manifest seamlessly
  const pluginDir = join(ctx.universeRoot, `v2-policy-plugin-s${seed}`);
  mkdirSync(join(pluginDir, 'graphs'), { recursive: true });
  writeFileSync(join(pluginDir, 'graphs', 'main.yaml'), source, 'utf8');
  writeFileSync(
    join(pluginDir, 'plugin.json'),
    JSON.stringify({
      name: `sim-plugin-${seed}`,
      version: '1.0.0',
      contributes: { graphs: ['graphs/main.yaml'] },
      extensions: { 'ai.elanous': { capabilities: ['store'] } },
    }),
    'utf8',
  );
  const loaded = loadGraphPluginFromDir(pluginDir);
  if (!loaded.graphs[gId]) {
    return { ok: false, reason: 'plugin-load-missing-graph', diff: JSON.stringify(Object.keys(loaded.graphs)) };
  }

  ctx.recorder.event('sup:graph-v2-lower-policy-keys', {
    seed,
    manifestGraph: gId,
    deniedCount,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-V2-LOWER-POLICY-KEYS',
    title: 'GRAPH-V2-LOWER-POLICY-KEYS: lower v2 allow/forbid/policy keys into v1 graphManifests and enforce via v1 loader',
    run: runGraphV2LowerPolicyKeys,
  },
];
