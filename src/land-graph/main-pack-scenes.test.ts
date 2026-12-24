import { expect, test } from 'bun:test';
import { mainPackScenes } from './main-pack-scenes.js';

const pack = (rows: string) => `schema: 1\nworld: judge\nscenarios:\n${rows}`;
const old = '  - id: OLD\n    module: src/ux-sim/sim-world/judge/old.ts\n';
const added = '  - id: "NEW"\n    module: src/ux-sim/sim-world/judge/new.ts\n';

test('pack scope selects added and changed rows while leaving unchanged peers out', () => {
  expect(mainPackScenes(pack(old + added), pack(old))).toEqual(['judge/NEW']);
  expect(mainPackScenes(pack(old.replace('old.ts', 'changed.ts') + added), pack(old + added))).toEqual(['judge/OLD']);
  expect(mainPackScenes(pack(old + added))).toEqual(['judge/NEW', 'judge/OLD']);
});

test('malformed and duplicate pack rows fail closed', () => {
  for (const text of ['world: judge', pack(old + old), pack('  - id: ""\n')]) expect(() => mainPackScenes(text)).toThrow();
});
