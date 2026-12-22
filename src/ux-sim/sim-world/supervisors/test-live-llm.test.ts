import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveLimits } from '../../../cli/test-live-llm.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './test-live-llm.js';

test('policy clamps bounds and refuses a missing limit', () => {
  const { ceilings } = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/test-live-llm.yaml'), 'utf8'));
  const limits = liveLimits({ ceilings, maxCalls: -1, maxTokens: ceilings.maxTokens + 1, maxWallMs: 1.9 }); // source: R-TST36 · graphs/policies/test-live-llm.yaml · negative, over-ceiling and fractional inputs
  expect(limits).toEqual({ maxCalls: 1, maxTokens: ceilings.maxTokens, maxWallMs: 1 }); // source: R-TST36 · src/cli/test-live-llm.ts liveLimits · minimum positive integer
  expect(() => liveLimits({ ceilings, ...ceilings, maxCalls: NaN })).toThrow('invalid-policy');
});

for (const { id } of simWorldScenarios) test(id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'live-switch-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: id, engine: 'legacy', seed: 1, runDir, packRoot,
      expectFile: join(packRoot, 'expect/supervisors/test-live-llm.json'), expectBaseFile: null,
    });
    expect(result.rows.map(r => r.verdict === 'pass' ? 'pass' : r)).toEqual(['pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);
