import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSim } from '../judge-butler/sim.js';

test('judge simulation releases its temporary state after a run', async () => {
  const before = new Set(readdirSync(tmpdir()));
  await runSim(1, { ticks: 1 });
  expect(readdirSync(tmpdir()).filter(name => name.startsWith('butler-sim-1-') && !before.has(name))).toEqual([]);
});
