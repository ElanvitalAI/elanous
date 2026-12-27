import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { preProcessFile } from 'typescript';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('50650 proof imports the baseline through the emitted JavaScript path', () => {
  const source = readFileSync(join(import.meta.dir, 'GOAL-POST-LAND-CORE-50650-PROOF.ts'), 'utf8');
  const imports = preProcessFile(source, true, true).importedFiles.map(file => file.fileName);
  expect(imports).toContain('../ops/gcp-project-baseline.js');
  expect(imports).not.toContain('../ops/gcp-project-baseline.ts');
});

test('SimKit 49884 recovery proof keeps unrelated failures unresolved', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-post-land-49884-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GOAL-POST-LAND-CORE-49884-PROOF',
    seeds: [1, 2, 3],
    isolate: 'inline',
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-POST-LAND-CORE-49884-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 300_000);

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/GOAL-POST-LAND-CORE-50650-PROOF is green on 3 seeds — restored scenarios registered, checker tracks current main', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-post-land-50650-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GOAL-POST-LAND-CORE-50650-PROOF',
    seeds: [1, 2, 3],
    isolate: 'inline',
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-POST-LAND-CORE-50650-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 300_000);
