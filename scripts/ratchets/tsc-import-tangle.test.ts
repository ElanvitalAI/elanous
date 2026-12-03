// TSC-RADIUS ratchet — the land program's import tangle may only shrink (graphs/policies/tsc-radius.yaml `ratchet:`).
// Why: the typecheck radius of a PR is its affected roots' forward closure; while the largest SCC stands, the median module drags
// ~4,000 files into every program (12-04 aws1). Lower the baseline in the PR that cuts a chain; raising it needs a reason in the PR.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { closureBits } from '../../src/kit/tsc-radius/graph.js';
import { loadTscRadiusPolicy } from '../../src/kit/tsc-radius/live.js';
import { landGraph } from '../land/tsc-radius.js';

const root = resolve(import.meta.dir, '../..');
const ratchet = (parse(readFileSync(resolve(root, 'graphs/policies/tsc-radius.yaml'), 'utf8')) as { ratchet: { largest_scc_max: number; closure_p50_max: number } }).ratchet;

test('import tangle: largest SCC and median closure do not grow', () => {
  const g = landGraph(root, loadTscRadiusPolicy());
  const cb = closureBits(g);
  const largest = Math.max(...cb.scc.size);
  const sizes = g.files.map((f) => cb.sizeOfFile(f)).sort((a, b) => a - b);
  const p50 = sizes[sizes.length >> 1]!;
  const p75 = sizes[Math.floor(sizes.length * 0.75)]!;
  const mean = Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length);
  console.log(`TSC_TANGLE files=${g.files.length} largestScc=${largest} (max ${ratchet.largest_scc_max}) closureP50=${p50} (max ${ratchet.closure_p50_max}) · info closureP75=${p75} closureMean=${mean}`);
  expect(largest).toBeLessThanOrEqual(ratchet.largest_scc_max);
  expect(p50).toBeLessThanOrEqual(ratchet.closure_p50_max);
}, 60_000);
