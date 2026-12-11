// PREGATE-LIGHT-TSC-MISSES-TRAIN-PRETSC: the real light pregate script's changed-tsc runs on main ⊕ head (the train pre-tsc tree).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLightPregate } from '../ux-sim/sim-world/supervisors/pregate-light-tsc-misses-train-pretsc.js';

const root = mkdtempSync(join(tmpdir(), 'pregate-tsc-parity-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('pregate-light changed-tsc ⇔ train pre-tsc parity', () => {
  test('C1 a main-side type change the head never saw makes light changed-tsc RED on the main ⊕ head tree', () => {
    const r = runLightPregate(root, { mainRenames: true, prImport: 'winA' });
    expect([r.failure, r.tsc?.exit, r.tsc?.tree]).toEqual(['changed-tsc', 2, 'main-merge']);
    expect([r.baseIsMain, r.headRestored, r.roots, r.codes]).toEqual([true, true, ['src/first-run-win.ts'], [2305]]);
  }, 30_000);

  test('main moved without touching the PR types → GREEN on the main ⊕ head tree', () => {
    const r = runLightPregate(root, { mainRenames: false, prImport: 'winA' });
    expect([r.failure, r.tsc?.exit, r.tsc?.tree]).toEqual([null, 0, 'main-merge']);
    expect([r.baseIsMain, r.headRestored, r.roots, r.codes]).toEqual([true, true, ['src/first-run-win.ts'], []]);
  }, 30_000);

  test('E1 a local type error in the PR alone stays RED as before', () => {
    const r = runLightPregate(root, { mainRenames: false, prImport: 'missing' });
    expect([r.failure, r.tsc?.exit]).toEqual(['changed-tsc', 2]);
    expect([r.baseIsMain, r.headRestored, r.codes]).toEqual([true, true, [2305]]);
  }, 30_000);

  test('E1 main at the merge-base keeps checking the head against the same base', () => {
    const r = runLightPregate(root, { mainRenames: false, prImport: 'winA', mainAtBase: true });
    expect([r.failure, r.tsc?.exit, r.tsc?.tree]).toEqual([null, 0, 'head']);
    expect([r.baseIsMain, r.headRestored, r.roots, r.codes]).toEqual([true, true, ['src/first-run-win.ts'], []]);
  }, 30_000);

  test('E1 documentation-only changes still skip changed-tsc', () => {
    const r = runLightPregate(root, { mainRenames: true, prImport: 'winA', docsOnly: true });
    expect([r.failure, r.tsc, r.headRestored, r.roots]).toEqual([null, undefined, true, []]);
  }, 30_000);
});
