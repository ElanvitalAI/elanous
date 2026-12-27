import { spawnSync } from 'node:child_process';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

function git(args: string[]): string {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
  return result.stdout;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit supervisors/GOAL-LAND-REPAIR-56376-PROOF checks merged CLEAR-WORLDS proof and proof-only gate', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-repair-56376-'));
  tempDirs.push(parent);
  const before = git(['status', '--porcelain']);
  const sourceHead = git(['rev-parse', 'HEAD']).trim();
  const result = await runSimKit({
    ref: 'supervisors/GOAL-LAND-REPAIR-56376-PROOF',
    seeds: [1],
    engine: 'both',
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead,
  });
  expect(git(['status', '--porcelain'])).toBe(before);
  expect(result.receipt.sourceHead).toBe(sourceHead);
  expect(result.receipt.runs[0]?.firstDiff).toBeNull();
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-56376-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 300_000);
