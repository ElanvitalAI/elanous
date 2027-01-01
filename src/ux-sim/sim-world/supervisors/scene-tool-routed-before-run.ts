// The real readiness judge inventories the tools used by existing pack rows.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sceneToolsAtPack } from '../../../kit/gate-desk/scene-tool-routing.js';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { judgeReadiness, loadReadinessPolicy, parseProbe } from '../../../kit/host-readiness/index.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as readinessAndPlacement } from './scene-tool-routed-before-run-rest-c1-rest-remaining.js';
import { simWorldScenarios as missingBeforeImport } from './scene-tool-routed-before-run-rest-e1.js';
import { simWorldScenarios as syntheticDispatch } from './scene-tool-routed-before-run-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

// The original contract combines the readiness, placement and provisioning proof with the
// real kernel's missing-tool edge and a synthetic event through the judge and desk.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-TOOL-ROUTED-BEFORE-RUN',
  title: 'Readiness inventories scene tools; Scene tools are measured and routed before execution',
  async run(ctx) {
    for (const [name, scenario] of [
      ['readiness-placement', readinessAndPlacement[0]!],
      ['missing-before-import', missingBeforeImport[0]!],
      ['synthetic-dispatch', syntheticDispatch[0]!],
    ] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return { ok: false, diff: `${name}: ${result.diff}` };
      ctx.recorder.event('scene-tool-contract-proof', { name });
    }

    const declared = [
      loadSimWorldPack('graph', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(s => s.id === 'WEAVE-TEMPLATE-MD-OUTPUTS')?.tools,
      loadSimWorldPack('desktop', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.find(s => s.id === 'WSL-DEV-TRIO')?.tools,
    ];
    const policy = loadReadinessPolicy();
    const probe = parseProbe('tool_typst=ok\ntool_pwsh=missing\n');
    const facts = judgeReadiness(probe, policy, 0, 1700000000).toolchain;
    const head = 'a'.repeat(40);
    const now = 1700000000000;
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const kinds = loadJobKinds();
    submit(store, kinds, { kind: 'sim-scene', by: 'sim', params: { world: 'graph', scene: 'WEAVE-TEMPLATE-MD-OUTPUTS', pr: '101', head } }, now);
    const absent: RoomHost = { host: 'without', free: 8, tags: ['capability:userns'], toolchain: { typst: false } };
    const present: RoomHost = { host: 'with', free: 1, tags: ['capability:userns'], toolchain: { typst: true } };
    const deps = { nowMs: now, runnerHost: 'hq', room: () => [absent], launch: () => 1, alive: () => true, kill: () => {},
      sceneTools: () => sceneToolsAtPack(DEFAULT_SIM_WORLD_PACK_ROOT, 'graph', 'WEAVE-TEMPLATE-MD-OUTPUTS') };
    const waiting = dispatchOnce(store, kinds, deps);
    const placed = dispatchOnce(store, kinds, { ...deps, nowMs: now + 1, room: () => [absent, present] });
    const actual = { declared, typst: facts?.tools.typst, pwsh: facts?.tools.pwsh,
      blocked: waiting.launched.length, missing: waiting.waiting?.[0]?.why.includes('missing tool: typst'), host: placed.launched[0]?.host };
    const expected = { declared: [['typst'], ['pwsh']], typst: true, pwsh: false, blocked: 0, missing: true, host: 'with' };
    ctx.recorder.event('inventory', { actual });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
