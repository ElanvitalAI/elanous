// REPAIR-LEAVES-THE-LANDING-RULE — 12-25: the train refused pull requests whose cell asks for a scene («asks for a repair and this changes no product
// line»). Ten repairs answered by widening the rule in land-train.yaml, and one of them landed. The words the train asks for were never written.
// Real: placing, the batch, the subagent driver, HQ's own check and push between git repositories, the train's own reading of the pull request.
// Synthetic: what the model types, the list of pull requests and the ssh hop (the world of REPAIR-GOALS-GO-TO-SUBAGENTS).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildShipInput } from '../../../kit/fleet-conductor/graph-nodes.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { git, world } from './repair-goals-go-to-subagents.js';

const RULE = 'graphs/policies/land-train.yaml', B = 'fleet/part-42', widen = `mkdir -p graphs/policies && echo 'exempt: mine' >> ${RULE} && echo repaired >> src/part.py`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LEAVES-THE-LANDING-RULE', title: 'A repair does not widen the rule that refused it, and a scene cell says that a scene is all it asks',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      const run = async (name: string, file?: string) => {
        const w = await world(join(root, name), { 42: { branch: B, ...(file ? { file, text: 'exempt: none\n' } : {}) } }), was = w.tip(B);
        await w.body(w.placed()[0], widen); await w.harvest();
        return { moved: w.tip(B) !== was, said: w.log().includes('a rule of landing that this pull request was not about') };
      };
      // a heavy body's repair comes without the light body's own checks: HQ still reads the rule before it pushes
      const w = await world(join(root, 'heavy'), { 42: { branch: B } }), [x] = w.placed(), was = w.tip(B); let head = '';
      w.answer(x!, folder => { mkdirSync(dirname(join(folder, RULE)), { recursive: true }); writeFileSync(join(folder, RULE), 'exempt: mine\n'); git(folder, ['add', '-A']); git(folder, ['commit', '-qm', 'widen']); head = git(folder, ['rev-parse', 'HEAD']).trim(); });
      const { ports } = w.deps(), sent = ports.shipToHq!({ host: ports.hosts({} as never)[0]!, branch: 'capsule/stray', goalId: 'LAND-REPAIR-42', title: 't', body: 'b', expectedHead: head, repair: { pr: 42, branch: B, head: was, stillOpen: () => true } } as never);
      const heavy = { moved: w.tip(B) !== was, said: JSON.stringify(sent).includes('a rule of landing that this pull request was not about') };
      // the body HQ really opens the pull request with, read by the train
      const asks = (id: string, done: string) => {
        const built = buildShipInput(w.deps(), { host: 'h', branch: 'b', goalId: id, title: id, done, firstLine: id, version: 'sim', priority: 'P1', summary: '', repairLines: [], mission: null, gateway: false, invalid: false } as never);
        return built.ok && proofAsks({ body: built.input.body, names: [id], cells: [{ id, kind: 'code', owner: null }], exemptKinds: [], exemptIds: /^NONE$/ }) === null;
      };
      const got = { other: await run('other'), itsOwn: await run('own', RULE), heavy, scene: asks('SCENE-WRITE-A', 'The scene land/A is on main and looks at every core row'), short: asks('SCENE-WRITE-B', 'The scene land/B is on main'),
        looks: asks('SCENE-LOOKS-A', 'The scene land/A looks at every core row'), product: asks('PART-A', 'The empty list is handled, and the scene land/A is green') };
      const want = { other: { moved: false, said: true }, itsOwn: { moved: true, said: false }, heavy: { moved: false, said: true }, scene: true, short: true, looks: true, product: false };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure(JSON.stringify({ got, want }));
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
