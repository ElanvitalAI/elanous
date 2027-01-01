// `eln sim new <world>/<SCENE-ID> [--title …]` — scaffold one scene in three plugin-first files, no shared registry edit
// (SIM-WORLD-REGISTRY-NO-SHARED-EDIT): packs/<world>/<slug>.yaml · expect/<world>/<slug>.json (red until the author makes the
// scene real and flips it green) · src/ux-sim/sim-world/<world>/<slug>.ts (a scene that fails with the declared red reason).
// So a fresh scaffold runs as xfail (the kit stays green) and can never pass by accident.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { SIM_WORLD_PACK_ROOT } from '../sim-world/kernel.js';
import { isValidSimWorldId } from '../sim-world/world-registry.js';
import { loadSimKitPolicy } from './policy.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCENE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/u;

export interface SimKitScaffold { readonly world: string; readonly scene: string; readonly files: readonly string[] }

export function sceneSlug(scene: string): string { return scene.toLowerCase(); }

export function planSimKitScene(target: string, options: { readonly title?: string; readonly cell?: string; readonly redReason?: string;
  readonly packRoot?: string; readonly repoRoot?: string } = {}): { world: string; scene: string; files: Record<string, string> } {
  const slash = target.indexOf('/');
  if (slash <= 0) throw new Error(`sim new: target must be <world>/<SCENE-ID>: ${target}`);
  const world = target.slice(0, slash);
  const scene = target.slice(slash + 1);
  if (!isValidSimWorldId(world)) throw new Error(`sim new: world must be kebab-case (a-z0-9-): ${world}`);
  if (!SCENE_ID.test(scene)) throw new Error(`sim new: scene id must be UPPER-KEBAB (A-Z0-9-): ${scene}`);
  const packRoot = options.packRoot ?? SIM_WORLD_PACK_ROOT;
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const redReason = options.redReason ?? loadSimKitPolicy().newScene.redReason;
  const slug = sceneSlug(scene);
  const title = (options.title ?? `${scene} — describe what this scene proves`).replace(/[\r\n]+/gu, ' ');
  const cell = options.cell ?? scene;
  const modulePath = `src/ux-sim/sim-world/${world}/${slug}.ts`;
  const files: Record<string, string> = {
    [join(packRoot, 'packs', world, `${slug}.yaml`)]: `schema: 1\nworld: ${world}\nscenarios:\n  - id: ${scene}\n    module: ${modulePath}\n`,
    [join(packRoot, 'expect', world, `${slug}.json`)]: `${JSON.stringify({ schema: 1, entries: { [`${world}/${scene}`]: {
      expect: 'red', reason: `${cell}: scaffolded by eln sim new — make the scene real, then flip to green (greenSince).`, redReason } } }, null, 2)}\n`,
    [join(repoRoot, modulePath)]: [
      `// ${cell} — ${title}`,
      '// Scaffolded by `eln sim new` (docs/conductor/SIMKIT.md §4). Fill in run(): drive the real code under test against fake',
      '// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,',
      '// and compare against literals (never values read back from the product). Then flip the expect row to green.',
      "import { simWorldFailure, type SimWorldScenario } from '../types.js';",
      '',
      'export const simWorldScenarios: readonly SimWorldScenario[] = [',
      '  {',
      `    id: '${scene}',`,
      `    title: ${JSON.stringify(title)},`,
      '    async run(ctx) {',
      "      ctx.recorder.event('scaffold', { scene: ctx.scenarioId });",
      `      // Expected red reason: ${JSON.stringify(redReason)}`,
      `      return simWorldFailure(${JSON.stringify(redReason)}, ${JSON.stringify(redReason)});`,
      '    },',
      '  },',
      '];',
      '',
    ].join('\n'),
  };
  return { world, scene, files };
}

/** The file that already stands at `file`, in whatever spelling of upper and lower case, or null.
 *  A Linux server tells `MY-SCENE.ts` from `my-scene.ts`; a Mac or Windows checkout has room for one.
 *  Asking only for the exact spelling let a body on a spot write the twin of a scene main already had
 *  (30 of 36 «gone» files of refused repairs in 48 hours were such twins). */
export function sceneFileInAnySpelling(file: string): string | null {
  let names: string[];
  try { names = readdirSync(dirname(file)); } catch { return null; }
  const wanted = basename(file).toLowerCase();
  const found = names.find((name) => name.toLowerCase() === wanted);
  return found === undefined ? null : join(dirname(file), found);
}

/** Write the three files. Refuses to overwrite any existing file (no partial write: checks all first). */
export function writeSimKitScene(target: string, options: Parameters<typeof planSimKitScene>[1] = {}): SimKitScaffold {
  const plan = planSimKitScene(target, options);
  const taken = Object.keys(plan.files).map(sceneFileInAnySpelling).filter((file): file is string => file !== null);
  if (taken.length > 0) throw new Error(`sim new: refusing to overwrite ${taken.map((file) => relative(options.repoRoot ?? REPO_ROOT, file)).join(', ')}: the scene ${plan.world}/${plan.scene} is already here. `
    + 'Edit these files. Do not make a second file for it, also not one whose name differs only in upper and lower case.');
  for (const [file, text] of Object.entries(plan.files)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
  return { world: plan.world, scene: plan.scene, files: Object.keys(plan.files) };
}
