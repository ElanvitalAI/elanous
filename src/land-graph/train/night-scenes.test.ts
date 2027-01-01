import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureScenes, packChecksTypes, packScenes } from './night-scenes.js';

const packs = ['a.yaml', 'b.yaml', 'c.yaml', 'empty.yaml'];
const scenes = (p: string) => p === 'empty.yaml' ? [] : [`${p[0]!.toUpperCase()}1`, `${p[0]!.toUpperCase()}2`];

test('a scene counts when it fails twice, and the second time only the failing ones run', async () => {
  const runs: string[] = [];
  const said = await measureScenes(packs, { scenes, now: () => 0, run: async (p, ids) => {
    runs.push(`${p} ${ids.join()}`);
    return { failing: ids.filter(i => i === 'A2' || (i === 'B1' && ids.length === 2)), unable: ids.includes('C1') ? ['C1: tool missing: typst'] : [] };
  } }, { minutes: 10, atOnce: 2 });
  expect(said).toEqual({ ran: 5, failing: ['a.yaml > A2'], left: [], unable: ['c.yaml > C1: tool missing: typst'] });
  expect(runs.slice(3)).toEqual(['a.yaml A2', 'b.yaml B1']);
});

test('what the time ended is named, also a pack that is still running, and is no failure', async () => {
  const said = await measureScenes(['a.yaml', 'b.yaml', 'c.yaml'], { scenes, now: Date.now, run: async p => {
    if (p === 'a.yaml') return { failing: ['A1'], unable: [] }; // it cannot be asked a second time
    return await new Promise<never>(() => {});
  } }, { minutes: 0.005, atOnce: 1 });
  expect(said).toEqual({ ran: 2, failing: [], left: ['b.yaml', 'c.yaml', 'a.yaml'], unable: [] });
});

test('the scenes of a pack are read from it; a world file that only explains has none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'packs-'));
  try {
    writeFileSync(join(dir, 'x.yaml'), 'schema: 1\nworld: ops\nscenarios:\n  - { id: ONE, module: a.ts }\n  - id: TWO\n    module: b.ts\n'); writeFileSync(join(dir, 'y.yaml'), 'schema: 1\nworld: ops\nscenarios:\n');
    expect(packScenes(join(dir, 'x.yaml'))).toEqual(['ONE', 'TWO']); expect(packScenes(join(dir, 'y.yaml'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a pack that starts a type check runs with nothing beside it; the others as many at one time as before; all run', async () => {
  const all = ['a.yaml', 'types-1.yaml', 'b.yaml', 'c.yaml', 'types-2.yaml', 'd.yaml'], now: string[] = [], beside: Record<string, number> = {};
  const said = await measureScenes(all, { scenes: p => [p], now: () => 0, alone: p => p.startsWith('types-'), run: async p => {
    now.push(p); await new Promise(done => setTimeout(done, 5)); beside[p] = now.length; now.splice(now.indexOf(p), 1); // reason: lets the others start
    return { failing: [], unable: [] };
  } }, { minutes: 10, atOnce: 3 });
  expect(said).toEqual({ ran: 6, failing: [], left: [], unable: [] });
  expect([beside['types-1.yaml'], beside['types-2.yaml']]).toEqual([1, 1]);
  expect(Math.max(beside['a.yaml']!, beside['b.yaml']!, beside['c.yaml']!)).toBe(3);
});

test('what a pack does decides: its row says typeCheck, or the scene file starts the compiler', () => {
  const files: Record<string, string> = {
    'marked.yaml': 'schema: 1\nworld: gate\nscenarios:\n  - { id: A, module: plain.ts, typeCheck: true }\n',
    'by-file.yaml': 'schema: 1\nworld: gate\nscenarios:\n  - { id: B, module: plain.ts }\n  - { id: C, module: checks.ts }\n',
    'plain.yaml': 'schema: 1\nworld: gate\nscenarios:\n  - { id: D, module: plain.ts }\n  - { id: E, module: gone.ts, typeCheck: false }\n',
    'plain.ts': "// talks about tsc and tsgo in a comment only\nexport const x = 1;\n",
    'checks.ts': "spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--noEmit']);\n",
  };
  const read = (f: string) => { if (files[f] === undefined) throw new Error('no such file'); return files[f]!; };
  expect(['marked.yaml', 'by-file.yaml', 'plain.yaml', 'missing.yaml'].map(p => packChecksTypes(p, read))).toEqual([true, true, false, false]);
  // the compiler as a library, and a scene that only repeats another scene's proof
  const dir = 'src/ux-sim/sim-world/gate/';
  Object.assign(files, {
    'lib.yaml': `schema: 1\nworld: gate\nscenarios:\n  - { id: F, module: ${dir}in-process.ts }\n`,
    'repeats.yaml': `schema: 1\nworld: gate\nscenarios:\n  - { id: G, module: ${dir}repeats.ts }\n`,
    'ring.yaml': `schema: 1\nworld: gate\nscenarios:\n  - { id: H, module: ${dir}ring-a.ts }\n`,
    [`${dir}in-process.ts`]: "import ts from 'typescript';\nconst program = ts.createProgram(files, options, host);\n",
    [`${dir}repeats.ts`]: "import { simWorldScenarios as proof } from './in-process.js';\nimport type { SimWorldScenario } from '../types.js';\n",
    [`${dir}ring-a.ts`]: "import { b } from './ring-b.js';\n", [`${dir}ring-b.ts`]: "import { a } from './ring-a.js';\nimport { x } from '../../../kit/outside.js';\n",
  });
  expect(['lib.yaml', 'repeats.yaml', 'ring.yaml'].map(p => packChecksTypes(p, read))).toEqual([true, true, false]);
});
