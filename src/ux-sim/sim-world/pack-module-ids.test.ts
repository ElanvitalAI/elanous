// SCENE-IDS-ONE-WORLD: every scene a world registers (pack rows and expect-discovered rows) is one its module really exports.
// A renamed base id that derives -EDGES / -EVENT from a constant, or a pack row left under an old name, broke this silently (#62331 review).
import { test } from 'bun:test';
import { resolve } from 'node:path';
import { loadSimWorldPack } from './pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from './world-registry.js';

const repo = resolve(import.meta.dir, '../../..');

test('each registered scene is exported by the module its row names', async () => {
  const rows: { world: string; id: string; source: string; module: string }[] = [];
  for (const world of discoverSimWorldIds(DEFAULT_SIM_WORLD_PACK_ROOT)) {
    loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT, (id, source, module) => {
      if (module) rows.push({ world, id, source, module });
    }, undefined, () => { /* invalid rows are refused by the pack lint; this test looks at ids only */ });
  }
  const exported = new Map<string, Set<string>>();
  const wrong: string[] = [];
  const unloadable: string[] = [];
  for (const { world, id, source, module } of rows) {
    let ids = exported.get(module);
    if (!ids) {
      ids = new Set<string>();
      try {
        const mod = await import(resolve(repo, module)) as { simWorldScenarios?: readonly { id: string }[] };
        for (const scene of mod.simWorldScenarios ?? []) ids.add(scene.id);
      } catch (error) {
        // A module that cannot load here (a missing app package on this host, or its own broken fixture) is that scene's own red;
        // this test names it and judges only the modules it could read.
        unloadable.push(world + '/' + id + ': ' + String(error).slice(0, 160));
      }
      exported.set(module, ids);
    }
    if (ids.size && !ids.has(id)) wrong.push(world + '/' + id + ' (' + source.slice(source.indexOf('worlds/') + 7) + ') is not exported by ' + module + ' — it exports ' + [...ids].join(', '));
  }
  if (unloadable.length) console.warn(unloadable.length + ' scene module(s) could not be loaded on this host:\n' + unloadable.join('\n'));
  // Some scene modules replace test globals when imported, so the verdict is a plain throw rather than expect().
  if (wrong.length) throw new Error(wrong.length + ' registered scene(s) not exported by their module:\n' + wrong.join('\n'));
  // A loader that saw nothing would pass vacuously: a scene this check was written for must be among the rows.
  if (!rows.some(row => row.world === 'supervisors' && row.id === 'TRAIN-SERVE-FENCE-SUPERVISORS')) throw new Error('the loader saw no rows');
}, 900_000); // wait-reason: imports every scene module once
