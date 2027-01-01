import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createSceneIndex } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simPackRefusals } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, diskPackFiles, type PackFiles } from '../world-registry.js';

/** S: a landed pull request named one scene in two files; the judge then knew none of the 5,591 scenes of that world and read all of them again at every question.
 *  Ask: that scene alone is left out, a declared copy is no fault, the list is kept, and landing refuses the row. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-BAD-ROW-KEEPS-ITS-WORLD',
  title: 'One scene that two files name does not take its whole world away from the judge',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'bad-row-repo'), root = join(repo, 'src/ux-sim/worlds');
    const expects = join(root, 'expect/judge'), code = join(repo, 'src/ux-sim/sim-world/judge');
    for (const dir of [expects, code]) mkdirSync(dir, { recursive: true });
    const put = (file: string, ids: readonly string[], more: object = {}, module = file) => {
      writeFileSync(join(expects, `${file}.json`), JSON.stringify({ schema: 1, ...more,
        entries: Object.fromEntries(ids.map(id => [`judge/${id}`, { expect: 'green', reason: 'fixture', greenSince: 'fixture' }])) }));
      writeFileSync(join(code, `${module}.ts`), '');
      return join(expects, `${file}.json`);
    };
    mkdirSync(join(root, 'packs/judge'), { recursive: true });
    writeFileSync(join(root, 'packs/judge/good.yaml'), 'schema: 1\nworld: judge\nscenarios: [{id: GOOD, module: src/ux-sim/sim-world/judge/good.ts}]\n');
    put('a-first', ['DOUBLED', 'BESIDE']);
    const second = put('b-second', ['DOUBLED']);
    put('c-original', ['COPIED']);
    put('d-copy', ['COPIED'], { duplicateOf: 'judge/c-original.json' });
    // As on 12-28: the second file has a module only where letter case does not count.
    put('e-named', ['CASED']);
    put('f-other', ['CASED'], {}, 'F-OTHER');
    const anyCase = (path: string) => diskPackFiles.exists(path)
      || (diskPackFiles.exists(dirname(path)) && diskPackFiles.list(dirname(path)).some(name => name.toLowerCase() === basename(path).toLowerCase()));

    let reads = 0, now = 0;
    const files: PackFiles = { ...diskPackFiles, exists: anyCase, read: path => { reads++; return diskPackFiles.read(path); } };
    const scenes = createSceneIndex(root, () => ['judge'], files, () => now);
    const known = [...scenes().byWorld.get('judge') ?? []].sort();
    const first = reads;
    for (let i = 0; i < 200; i++) scenes();
    const again = reads - first;
    now = 11 * 60_000;
    scenes();
    const later = reads - first - again;
    const refused = simPackRefusals(root, new Set([second])), others = simPackRefusals(root, new Set([join(expects, 'c-original.json')]));
    // The tree this scene ships in: a refused row in any world is found here, whoever wrote it.
    const shipped = simPackRefusals(DEFAULT_SIM_WORLD_PACK_ROOT);
    const seen = { known, first, again, later, refused: refused.length, others: others.length, shipped };
    ctx.recorder.event('bad-row.result', seen);
    const ok = known.join() === 'BESIDE,CASED,COPIED,GOOD' && first > 0 && again === 0 && later === first && refused.length === 1 && refused[0]!.includes('DOUBLED')
      && others.length === 0 && shipped.length === 0;
    return ok ? { ok: true } : simWorldFailure('one bad row took more than its own scene', JSON.stringify(seen));
  },
}];
