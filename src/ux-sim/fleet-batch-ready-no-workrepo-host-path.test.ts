import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostPathLiteralsGate } from '../../scripts/ratchets/host-path-literals.js';

const root = join(import.meta.dir, '../..');
const scene = 'src/ux-sim/worlds/expect/supervisors/fleet-batch-ready-no-workrepo.json';

test('fleet checkout scene expectation does not introduce host paths', () => {
  const after = readFileSync(join(root, scene), 'utf8');
  expect(runHostPathLiteralsGate({
    diff: '',
    files: { [scene]: { before: '', after } },
  })).toBe(0);
});
