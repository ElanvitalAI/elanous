// 12-28: planning took 520 s of a round and nothing was signed. Each proof row checked every scene file of the installed version again.
// Real: the scene lookup of the judge and the files on disk. Synthetic: small trees, installed versions and a checkout.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sceneImportsTarget, sceneReadCache } from '../../../kit/principles-lint/core-edge-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'PLAN-CHECKS-FILES-ONCE', SCENE = 'LAMP-IS-ON', TARGET = 'src/lamp.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A round checks the scene files of an installed version once, and those of a checkout every time', async run(ctx) {
  const base = realpathSync(mkdtempSync(join(ctx.universeRoot, 'plan-files-'))), failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const tree = (root: string) => {
    const worlds = join(root, 'src/ux-sim/worlds'), scenes = join(root, 'src/ux-sim/sim-world/judge');
    for (const dir of [join(worlds, 'packs/judge'), join(worlds, 'expect/judge'), scenes]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, TARGET), 'export const lamp = 1;\n');
    writeFileSync(join(scenes, 'one.ts'), 'export const one = 1;\n');
    writeFileSync(join(scenes, 'two.ts'), "import { lamp } from '../../../lamp.js';\nexport const two = lamp;\n");
    const pack = (module: string) => writeFileSync(join(worlds, `packs/judge/${SCENE}.yaml`), `schema: 1\nworld: judge\nscenarios:\n  - id: ${SCENE}\n    module: src/ux-sim/sim-world/judge/${module}.ts\n`);
    const expect = (productFiles: string[]) => writeFileSync(join(worlds, `expect/judge/${SCENE}.json`), JSON.stringify({ schema: 1,
      entries: { [`judge/${SCENE}`]: { expect: 'green', greenSince: SCENE, reason: 'The lamp is on', ...(productFiles.length ? { productFiles } : {}) } } }, null, productFiles.length));
    pack('one'); expect([]);
    const covers = (cache = sceneReadCache(), at = root) => sceneImportsTarget({ kind: 'sim', ref: `judge/${SCENE}`, status: 'exists' }, [TARGET], at, cache);
    return { root, worlds, scenes, pack, expect, covers };
  };
  const installed = tree(join(base, 'node_modules/elanous')), checkout = tree(join(base, 'checkout'));

  for (const [change, undo] of [[(t: typeof installed) => t.expect([TARGET]), (t: typeof installed) => t.expect([])], [(t: typeof installed) => t.pack('two'), (t: typeof installed) => t.pack('one')]] as const) {
    const round = sceneReadCache(), other = sceneReadCache();
    want('at first the scene does not cover the target', [false, false], [installed.covers(round), checkout.covers(other)]);
    change(installed); change(checkout);
    want('in the same round only the checkout is checked again', [false, true], [installed.covers(round), checkout.covers(other)]);
    want('the next round checks the installed version too', true, installed.covers());
    undo(installed); undo(checkout);
  }

  // An install switches in the middle of a round. The round goes on with the whole version it started with; a path through the link sees the whole new one.
  const older = tree(join(base, 'versions/1/node_modules/elanous')), newer = tree(join(base, 'versions/2/node_modules/elanous')), link = join(base, 'current');
  newer.pack('two'); newer.expect([TARGET]);
  symlinkSync(join(base, 'versions/1'), link);
  const running = sceneReadCache(), linked = sceneReadCache(), through = join(link, 'node_modules/elanous'), started = realpathSync(through);
  want('before the switch both read version 1', [false, false], [older.covers(running, started), older.covers(linked, through)]);
  rmSync(link); symlinkSync(join(base, 'versions/2'), link);
  want('after it the running round stays with version 1, the link gives version 2', [false, true], [older.covers(running, started), older.covers(linked, through)]);
  want('the next round reads version 2', true, older.covers(sceneReadCache(), realpathSync(through)));

  // A file that is not there at the first look is missing, and is found as soon as it is there: nothing is kept for it.
  for (const [what, path] of [['module', (t: typeof installed) => join(t.scenes, 'two.ts')], ['scene folder', (t: typeof installed) => join(t.worlds, 'packs/judge')], ['expectations', (t: typeof installed) => join(t.worlds, 'expect')]] as const) {
    const t = tree(join(base, `gap-${what.replace(' ', '-')}/node_modules/elanous`)), round = sceneReadCache(), file = path(t);
    if (what === 'expectations') t.expect([TARGET]); else t.pack('two');
    renameSync(file, `${file}.away`);
    want(`a missing ${what} is not taken as fine`, false, t.covers(round));
    renameSync(`${file}.away`, file);
    want(`the ${what} counts once it is there`, true, t.covers(round));
  }
  ctx.recorder.event('plan-files', { failures: failures.length });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
