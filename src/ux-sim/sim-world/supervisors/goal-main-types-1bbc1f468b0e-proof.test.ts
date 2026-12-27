import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './goal-main-types-1bbc1f468b0e-proof.js';
import type { SimWorldScenarioContext } from '../types.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const scene = simWorldScenarios[0]!;

test('both compiler proofs run and the expectation row retains product inputs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'compiler-proof-'));
  const events: string[] = [];
  try {
    const result = await scene.run({
      universeRoot,
      readProduct: (file: string) => readFileSync(resolve(file), 'utf8'),
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['typescript-diagnostics', 'typescript-import-diagnostics']);
    const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-main-types-1bbc1f468b0e-proof.json', 'utf8'));
    expect(table.entries['supervisors/GOAL-MAIN-TYPES-1BBC1F468B0E-PROOF'].productFiles).toEqual([
      'src/graph-v2/from-old-form.ts', 'src/graph-v2/same-engine-input.ts', 'tsconfig.json',
    ]);
    expect(table.entries['supervisors/GOAL-MAIN-TYPES-1BBC1F468B0E-PROOF'].expect).toBe('green');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('registered supervisor scene passes through the world kernel', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'compiler-proof-world-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', seed: 1, engine: 'legacy', only: scene.id,
      runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);

test('invalid copied compiler configuration cannot pass', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'compiler-proof-'));
  try {
    await expect(scene.run({
      universeRoot,
      readProduct: (file: string) => file === 'tsconfig.json' ? '{invalid' : readFileSync(resolve(file), 'utf8'),
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext)).rejects.toThrow();
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
