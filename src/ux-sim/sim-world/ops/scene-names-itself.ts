// SCENE-NAMES-ITSELF — a new scene is found because its own file names it.
// The scene runner (resolveSimKitPackRef), the judge (sceneRegistry) and the goal check (checkCoreEdgeProof on a main ref)
// read one registration. A scene adds only its module and its expect shard: src/ux-sim/sim-world/world-registry.ts is not edited.
// Two files that name one scene are refused with both paths, and a scene file that cannot be read is named.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sceneRegistry, loadCellDoorPolicy, contractSceneGaps } from '../../../kit/cell-door/index.js';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { currentHashes } from '../../../kit/undo-records/store.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const NEW_SCENE = 'FRESH-SCENE';
const KEPT = 'KEPT-SCENE';

function tree(root: string): { worlds: string; put: (rel: string, text: string) => string; git: (...args: string[]) => string } {
  const git = (...args: string[]): string => {
    // A child whose cwd is the sim state dir cannot be spawned here. -C names the repo from a cwd that can.
    const run = spawnSync('git', ['-C', root, '-c', 'user.email=scene@example.invalid', '-c', 'user.name=scene', ...args], { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(run.stderr || run.error?.message || 'no output').slice(0, 200)}`);
    return run.stdout.trim();
  };
  const put = (rel: string, text: string): string => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  git('init', '-q');
  return { worlds: join(root, 'src/ux-sim/worlds'), put, git };
}

/** The registration a scene's own files make: expect/<world>/<slug>.json beside sim-world/<world>/<slug>.ts. */
function ownFiles(put: (rel: string, text: string) => string, world: string, id: string, moduleBody: string): { shard: string; module: string } {
  const slug = id.toLowerCase();
  return {
    shard: put(`src/ux-sim/worlds/expect/${world}/${slug}.json`, JSON.stringify({ schema: 1, entries: {
      [`${world}/${id}`]: { expect: 'green', greenSince: '2026-12-25 SCENE-NAMES-ITSELF', reason: 'its own file names it' } } })),
    module: put(`src/ux-sim/sim-world/${world}/${slug}.ts`, moduleBody),
  };
}

async function scene(ctx: SimWorldScenarioContext, root: string): Promise<SimWorldScenarioOutcome> {
  const { worlds, put, git } = tree(root);
  // One scene already registered, so adding another must not rewrite its proof. The pack names the world; the scene names itself.
  put('src/ux-sim/worlds/packs/ops/anchor.yaml', 'schema: 1\nworld: ops\nscenarios:\n  - { id: ANCHOR, module: src/ux-sim/sim-world/ops/anchor.ts }\n');
  ownFiles(put, 'ops', KEPT, 'export const simWorldScenarios = [{ id: \'KEPT-SCENE\' }];\n');
  put('src/ux-sim/sim-world/world-registry.ts', '// the shared registry, byte for byte\nexport const registry = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'kept');
  const before = currentHashes(root, git('rev-parse', 'HEAD'), 'ops/KEPT-SCENE', []).sceneFiles;

  const added = ownFiles(put, 'ops', NEW_SCENE, 'export const simWorldScenarios = [{ id: \'FRESH-SCENE\' }];\n');
  git('add', '-A');
  git('commit', '-qm', 'add one scene');
  const head = git('rev-parse', 'HEAD');
  const touched = git('diff', '--name-only', 'HEAD~1', 'HEAD').split('\n').filter(Boolean).sort();

  const runner = resolveSimKitPackRef(`ops/${NEW_SCENE}`, { packRoot: worlds });
  const judge = sceneRegistry(root, loadCellDoorPolicy()).get(`ops/${NEW_SCENE}`);
  const contract = { contract: 'goal-contract@1' as const, sim: { device: 'ops' as const, status: 'exists' as const },
    core: [{ id: 'C1', claim: 'the new scene is found', security4: 'none' as const, proof: { kind: 'sim' as const, ref: `ops/${NEW_SCENE}`, status: 'exists' as const } }],
    edges: [], universe: [] };
  const goal = checkCoreEdgeProof('launch', { subject: 'goal', id: 'T', evidenceTags: [], repoRoot: root, mainRef: head, contract: { value: contract } });
  const gaps = contractSceneGaps(contract, sceneRegistry(root, loadCellDoorPolicy()), { sceneExpectGreen: true });
  const after = currentHashes(root, head, 'ops/KEPT-SCENE', []).sceneFiles;
  ctx.recorder.event('scene-names.found', { runner: runner.scenes, judge, goal: goal.error ?? null, gaps, touched });

  if (JSON.stringify(runner) !== JSON.stringify({ ref: `ops/${NEW_SCENE}`, world: 'ops', scenes: [NEW_SCENE], kind: 'scene' }))
    return simWorldFailure('the scene runner did not find the new scene', JSON.stringify(runner));
  if (judge?.world !== 'ops' || judge.expect !== 'green')
    return simWorldFailure('the judge did not find the new scene', JSON.stringify(judge ?? null));
  if (goal.error || gaps.length)
    return simWorldFailure('the goal check did not find the new scene', JSON.stringify({ goal: goal.error ?? null, gaps }));
  if (JSON.stringify(touched) !== JSON.stringify([`src/ux-sim/sim-world/ops/${NEW_SCENE.toLowerCase()}.ts`, `src/ux-sim/worlds/expect/ops/${NEW_SCENE.toLowerCase()}.json`]))
    return simWorldFailure('adding the scene changed something other than its own files', JSON.stringify(touched));
  if (JSON.stringify(after) !== JSON.stringify(before))
    return simWorldFailure('adding one scene changed another scene proof', JSON.stringify({ before, after }));

  // Two files name one scene: both paths, in path order. The second file has its own slug and still names the same id.
  const otherShard = put('src/ux-sim/worlds/expect/ops/other-name.json', JSON.stringify({ schema: 1, entries: {
    [`ops/${NEW_SCENE}`]: { expect: 'green', greenSince: '2026-12-25 SCENE-NAMES-ITSELF', reason: 'named twice' } } }));
  put('src/ux-sim/sim-world/ops/other-name.ts', 'export {};\n');
  let duplicate = '';
  try { loadSimWorldPack('ops', worlds); }
  catch (error) { duplicate = error instanceof Error ? error.message : String(error); }
  const both = [added.shard, otherShard].sort();
  if (duplicate !== `scene ${NEW_SCENE} is named by ${both.join(' and ')}`)
    return simWorldFailure('two files naming one scene were not refused with both paths', duplicate || 'no refusal');

  // A scene file that is there but cannot be read is named, not dropped.
  chmodSync(otherShard, 0);
  let unreadable = '';
  try { loadSimWorldPack('ops', worlds); }
  catch (error) { unreadable = error instanceof Error ? error.message : String(error); }
  chmodSync(otherShard, 0o644);
  if (!unreadable.startsWith(`scene file cannot be read: ${otherShard}:`))
    return simWorldFailure('an unreadable scene file was not named', unreadable || 'no refusal');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-NAMES-ITSELF',
  title: 'A new scene is found because its own file names it',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    // The sim universe is hidden from a child process, so the fake repo lives in the system temp dir and is removed here.
    const root = mkdtempSync(join(tmpdir(), 'scene-names-itself-'));
    try { return await scene(ctx, root); }
    catch (error) { return simWorldFailure('the scene could not be read', error instanceof Error ? error.message : String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
