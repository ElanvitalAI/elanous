import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { loadTscRadiusPolicy } from '../../src/kit/tsc-radius/live.js';
import { sccOf } from '../../src/kit/tsc-radius/graph.js';
import { landGraph } from './tsc-radius.js';

// Contract: SeatBootDeps and the synchronous seat boot entry points stay intact,
// while the production land graph keeps the preamble out of its largest cycle.
test('seat boot preamble stays outside the largest import SCC', () => {
  const root = resolve(import.meta.dir, '../..');
  const graph = landGraph(root, loadTscRadiusPolicy(resolve(root, 'graphs/policies/tsc-radius.yaml')));
  const file = graph.index.get('src/seat/seat-boot-preamble.ts');
  expect(file).toBeDefined();
  const { comp, size } = sccOf(graph);
  expect(size[comp[file!]!]!).toBeLessThan(Math.max(...size));
}, 60_000);
