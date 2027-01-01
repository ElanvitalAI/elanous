import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mainSays, readMainNight, type MainNight } from './main-says.js';

const night: MainNight = { night: 'n', main: 'm', failing: ['src/a.test.ts > one', 'src/ux-sim/worlds/packs/w/RED.yaml > RED'], unmeasured: new Set(['src/late.test.ts', 'src/ux-sim/worlds/packs/w/LATE.yaml', 'src/ux-sim/worlds/packs/w/UNABLE.yaml > UNABLE']),
  packs: ['RED', 'LATE', 'GOOD', 'UNABLE'].map(x => `src/ux-sim/worlds/packs/w/${x}.yaml`) };

test('main answers for tests and scenes that it measured, and says «unknown» for everything else', () => {
  expect(mainSays(night, 'src/a.test.ts')).toEqual({ red: 'src/a.test.ts > one' });
  expect(mainSays(night, 'src/ux-sim/sim-world/w/red.ts')).toEqual({ red: 'src/ux-sim/worlds/packs/w/RED.yaml > RED' });
  expect(['src/b.test.ts', 'src/ux-sim/sim-world/w/good.ts'].map(f => mainSays(night, f))).toEqual(['green', 'green']);
  expect(['src/late.test.ts', 'src/ux-sim/sim-world/w/late.ts', 'src/ux-sim/sim-world/w/unable.ts', 'src/ux-sim/sim-world/w/helper.ts', 'src/product.ts'].map(f => mainSays(night, f))).toEqual(Array(5).fill('unknown'));
  expect([mainSays(null, 'src/a.test.ts'), mainSays({ ...night, packs: null }, 'src/ux-sim/sim-world/w/good.ts')]).toEqual(['unknown', 'unknown']);
});

test('only a night that ended lately counts, and a red that did not come back is no red', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-says-')), desk = join(root, 'gate-desk'), end = Date.parse('2026-12-31T00:00:00Z');
  try {
    expect(readMainNight(root, root, end, 48)).toBeNull();
    mkdirSync(desk);
    writeFileSync(join(desk, 'main-suite.jsonl'), `${JSON.stringify({ night: '2026-12-30', main: 'abc', endedAt: new Date(end).toISOString() })}\n`);
    writeFileSync(join(desk, 'main-suite-known.json'), JSON.stringify({ failing: { 'src/a.test.ts > one': 0, 'src/b.test.ts > gone': 2 }, unmeasured: [] }));
    expect(readMainNight(root, root, end + 3_600_000, 48)).toMatchObject({ failing: ['src/a.test.ts > one'], packs: null });
    expect(readMainNight(root, root, end + 49 * 3_600_000, 48)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
