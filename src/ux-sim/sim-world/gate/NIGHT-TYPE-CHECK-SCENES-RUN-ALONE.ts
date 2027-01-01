// NIGHT-TYPE-CHECK-SCENES-RUN-ALONE (12-31): piece 54 of the night's run, alone in a 24 GB box. Its test files stayed under 8 GB. Then its
// scene packs ran three at one time, two of them each checking the types of the whole repository, and the box ended the piece 72 seconds
// later, with the answers of all its 349 files. Here a piece has such packs among ordinary ones: they run with nothing beside them, the
// ordinary ones three at one time as before, and every scene runs.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { measureScenes, packChecksTypes, packScenes } from '../../../land-graph/train/night-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NIGHT-TYPE-CHECK-SCENES-RUN-ALONE',
  title: 'In a piece of the night, a pack that checks the types of the repository runs with nothing beside it, and every scene still runs',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'checkout-of-the-scene');
    const put = (file: string, text: string): string => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); return file; };
    const pack = (name: string, rows: object[]): string => put(`src/ux-sim/worlds/packs/gate/${name}.yaml`, JSON.stringify({ schema: 1, world: 'gate', scenarios: rows }));
    const plain = put('src/ux-sim/sim-world/gate/plain.ts', '// an ordinary scene; it only talks about tsc and tsgo here\nexport const simWorldScenarios = [];\n');
    const viaTsc = put('src/ux-sim/sim-world/gate/checks-by-tsc.ts', "Bun.spawnSync([process.execPath, join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '--project', config]);\n");
    const viaTsgo = put('src/ux-sim/sim-world/gate/checks-by-tsgo.ts', "spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--noEmit']);\n");
    const inProcess = put('src/ux-sim/sim-world/gate/checks-in-its-own-process.ts', "import ts from 'typescript';\nconst program = ts.createProgram(files, options, host);\n");
    const repeats = put('src/ux-sim/sim-world/gate/repeats-that-proof.ts', "import { simWorldScenarios as proof } from './checks-in-its-own-process.js';\n");
    // the order of a real piece: the heavy ones stand next to each other in the middle of the list
    const packs = [
      pack('a', [{ id: 'A', module: plain }]), pack('b', [{ id: 'B', module: plain }]),
      pack('types-by-tsc', [{ id: 'T1', module: viaTsc }]), pack('types-by-tsgo', [{ id: 'T2', module: viaTsgo }]),
      pack('types-by-mark', [{ id: 'T3', module: plain, typeCheck: true }]), pack('types-in-process', [{ id: 'T4', module: inProcess }]), pack('types-repeated', [{ id: 'T5', module: repeats }]),
      pack('c', [{ id: 'C', module: plain }]), pack('d', [{ id: 'D', module: plain }, { id: 'D2', module: plain, typeCheck: false }]), pack('e', [{ id: 'E', module: plain }]),
    ];
    const read = (file: string): string => readFileSync(join(root, file), 'utf8');
    const alone = (p: string): boolean => packChecksTypes(p, read);
    assert.deepEqual(packs.filter(alone).map(p => p.split('/').at(-1)), ['types-by-tsc.yaml', 'types-by-tsgo.yaml', 'types-by-mark.yaml', 'types-in-process.yaml', 'types-repeated.yaml'], 'not exactly the packs that start a type check were found');

    const running: string[] = [], beside: Record<string, string[]> = {}, order: string[] = [];
    const play = (ports: { alone?: (p: string) => boolean }) => { running.length = 0; order.length = 0; for (const k of Object.keys(beside)) delete beside[k];
      return measureScenes(packs, { scenes: p => packScenes(join(root, p)), now: () => 0, ...ports, run: async p => {
        running.push(p); order.push(p);
        await new Promise(done => setTimeout(done, 8)); // reason: lets every pack that may start beside it start
        beside[p] = [...running]; running.splice(running.indexOf(p), 1);
        return { failing: [], unable: [] };
      } }, { minutes: 10, atOnce: 3 }); };

    const said = await play({ alone });
    const heavy = packs.filter(alone), light = packs.filter(p => !alone(p));
    // C1: nothing runs beside a pack that checks types
    for (const p of heavy) assert.deepEqual(beside[p], [p], `C1: ${p} ran beside ${JSON.stringify(beside[p])}`);
    // C2: the ordinary ones still run three at one time
    assert.equal(Math.max(...light.map(p => beside[p]!.length)), 3, `C2: the ordinary packs did not run three at one time · ${JSON.stringify(light.map(p => beside[p]!.length))}`);
    // C3: every pack ran once and every scene is counted; nothing is skipped or left
    assert.deepEqual([...order].sort(), [...packs].sort(), 'C3: not every pack ran exactly once');
    assert.deepEqual(said, { ran: 11, failing: [], left: [], unable: [] }, `C3: ${JSON.stringify(said)}`);
    // E1: without that knowledge (as before the repair) the same list puts type checks side by side: the case of the night
    await play({});
    const together = Math.max(...heavy.map(p => beside[p]!.filter(q => heavy.includes(q)).length));
    assert.ok(together >= 2, `E1: the list of the scene does not put two type checks side by side without the rule (${together}), so it proves nothing`);
    // E2: a failing heavy pack is still asked a second time, alone, like any other
    const asked: string[] = [];
    const twice = await measureScenes(heavy, { scenes: p => packScenes(join(root, p)), now: () => 0, alone, run: async (p, ids) => { asked.push(p); return { failing: p.includes('by-mark') ? [...ids] : [], unable: [] }; } }, { minutes: 10, atOnce: 3 });
    assert.deepEqual([asked.filter(p => p.includes('by-mark')).length, twice.failing.length, twice.ran], [2, 1, 5], `E2: ${JSON.stringify({ asked, twice })}`);

    ctx.recorder.event('night.type-check-scenes-run-alone', { heavy: heavy.length, light: light.length, ran: said.ran, sideBySideWithoutTheRule: together });
    return { ok: true };
  },
}];
