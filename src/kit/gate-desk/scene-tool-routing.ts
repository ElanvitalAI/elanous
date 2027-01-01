import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HEAD_ROOT, headPackFiles } from '../cell-door/index.js';
import { loadSimWorldPack } from '../../ux-sim/sim-world/pack-loader.js';
import { diskPackFiles, isValidSimWorldId, type PackFiles } from '../../ux-sim/sim-world/world-registry.js';

/** Read the same validated pack rows as the sim runner. Unreadable or absent is not an empty declaration. */
export function sceneToolsAtPack(root: string, world: string, scene: string, files: PackFiles = diskPackFiles): readonly string[] {
  if (!isValidSimWorldId(world) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(scene)) throw new Error('invalid scene');
  const row = loadSimWorldPack(world, root, undefined, files).scenarios.find(r => r.id === scene);
  if (!row) throw new Error(`scene not found: ${world}/${scene}`);
  return row.tools ?? [];
}

/** The repository a pull request's commit is read from. The desk runs from the installed program, which is a plain folder and no git
 *  repository: 12-26 21:00 to 12-27 every scene run waited there, «PR head scene registry unavailable», and none started. */
export const headRepo = (programRoot: string, hqRepo: string): string => existsSync(join(programRoot, '.git')) ? programRoot : hqRepo;

/** Per-dispatch snapshot: read each immutable requested head once; errors are not cached. */
export function headSceneTools(repo: string) {
  const filesByHead = new Map<string, PackFiles>();
  const sceneRegistry = 'src/ux-sim/worlds';
  return (job: { params: Record<string, string> }): readonly string[] => {
    const { head, world, scene } = job.params;
    if (!/^[a-f0-9]{40}$/u.test(head ?? '') || !world || !scene) throw new Error('scene head or identity unavailable');
    if (!isValidSimWorldId(world)) throw new Error('invalid scene world');
    const key = `${head}/${world}`;
    let files = filesByHead.get(key);
    if (!files) {
      files = headPackFiles(repo, head, { sceneRegistry }, world) ?? undefined;
      if (!files) throw new Error('scene registry absent at head');
      filesByHead.set(key, files);
    }
    return sceneToolsAtPack(join(HEAD_ROOT, sceneRegistry), world, scene, files);
  };
}
