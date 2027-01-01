// The launch door must see a real conductor entry point in the proof, not just an unrelated debate scene.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { event } from '../../../kit/fleet-conductor/graph-nodes.js';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const ref = 'supervisors/GOAL-FU-RECOVERY-DE682BC7845305D4BC7C-24507-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/goal-fu-recovery-de682bc7845305d4bc7c-24507-proof.ts';
const target = 'src/kit/fleet-conductor/graph-nodes.ts';
const proof = { kind: 'sim', ref, status: 'exists' } as const;
const contract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'A conductor scene covers the launch target', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'The conductor import is absent', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The conductor writes a synthetic event', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-DE682BC7845305D4BC7C-24507-PROOF',
  title: 'Conductor launch proof covers its real entry point',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'launch-repo');
    const put = (path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
    // The fixture is the shipped proof itself; the launch door reads it as it would a repository scene.
    const source = readFileSync(import.meta.path, 'utf8');
    put(modulePath, source);
    put(target, 'export {};\n');
    put('src/ux-sim/worlds/packs/supervisors/proof.yaml', `schema: 1\nworld: supervisors\nscenarios:\n  - id: GOAL-FU-RECOVERY-DE682BC7845305D4BC7C-24507-PROOF\n    module: ${modulePath}\n`);
    const check = () => checkCoreEdgeProof('launch', { subject: 'goal', id: 'SIX-WAYS-SAME-POINT-COUNTS-ONCE-REST-OPEN-1', evidenceTags: [], repoRoot: root, targetPaths: [target], contract: parseGoalContract(contract) }).error;
    assert.equal(check(), undefined, 'complete contract with a conductor scene must pass launch');
    // Remove the actual import, not the assertion: the original launch refusal must return.
    put(modulePath, source.replace("import { event } from '../../../kit/fleet-conductor/graph-nodes.js';", ''));
    assert.match(check() ?? '', /No sim scene imports src\/kit\/fleet-conductor\/graph-nodes\.ts/u);
    put(modulePath, source);
    assert.equal(check(), undefined, 'restoring the import must restore launch');
    const dir = join(ctx.universeRoot, 'conductor');
    event({ dir, now: new Date('2026-12-29T00:00:00.000Z'), runId: 'synthetic-run' }, { kind: 'synthetic-launch', goal: 'SIX-WAYS-SAME-POINT-COUNTS-ONCE-REST-OPEN-1' });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'events.jsonl'), 'utf8')), { ts: '2026-12-29T00:00:00.000Z', run: 'synthetic-run', kind: 'synthetic-launch', goal: 'SIX-WAYS-SAME-POINT-COUNTS-ONCE-REST-OPEN-1' });
    ctx.recorder.event('recovery.launch', { accepted: true, missingImportRefused: true });
    return { ok: true };
  },
}];
