// JUDGE-INSTALLED-FINDS-SCENES: the goal door reads registered packs, not invented evidence.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

export function door(ref: string, repoRoot?: string): string {
  const proof = { kind: 'sim' as const, ref, status: 'exists' as const };
  const planned = { kind: 'sim' as const, ref: 'graph/DOOR-BOUNDARY', status: 'new' as const };
  const contract: GoalContract = { contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: 'The real scene exists', security4: 'none', proof }],
    sim: { device: 'graph', status: 'exists' },
    edges: [{ id: 'E1', case: 'A missing scene is rejected', expect: 'pinned', proof: planned }],
    universe: [{ id: 'U1', universe: 'test', event: 'The goal door checks the proof', proof: planned }] };
  return checkCoreEdgeProof('cell-door', { subject: 'cell', id: 'SCENE-DOOR', contract, repoRoot }).error ?? 'accepted';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-INSTALLED-FINDS-SCENES',
  title: 'Installed goal door finds existing scenes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'door-repo');
    const dir = join(root, 'src/ux-sim/worlds/packs/graph');
    mkdirSync(dir, { recursive: true });
    const pack = join(dir, 'fixture.yaml');
    writeFileSync(pack, 'schema: 1\nworld: graph\nscenarios: [{id: PRE-INSTALL-SCENE, module: src/ux-sim/sim-world/graph/fixture.ts}]\n');
    const shipped = door('graph/WEAVE-SHIPPED-ALL-INSTALL');
    const old = door('graph/WEAVE-FROM-OLD-FORM');
    const fixture = door('graph/PRE-INSTALL-SCENE', root);
    const missing = door('graph/NO-SUCH-SCENE', root);
    writeFileSync(pack, 'schema: broken\n');
    const unreadable = door('graph/NO-SUCH-SCENE', root);
    ctx.recorder.event('goal-door.scenes', { shipped, old, fixture, missing, unreadable });
    if (shipped !== 'accepted' || old !== 'accepted' || fixture !== 'accepted' || !missing.includes('(missing)') || !unreadable.includes('(missing)')) {
      return { ok: false, reason: 'goal door scene discovery', diff: JSON.stringify({ shipped, old, fixture, missing, unreadable }) };
    }
    return { ok: true };
  },
}];
