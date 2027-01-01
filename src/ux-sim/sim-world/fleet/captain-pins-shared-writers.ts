import assert from 'node:assert/strict';
import { sharedWriterGrids, type SharedWriterGrid } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenarioContext } from '../types.js';

const goals: { readonly id: string; readonly files: readonly string[] }[] = [
  { id: 'WRITER-A', files: ['src/shared.ts'] },
  { id: 'WRITER-B', files: ['src/shared.ts'] },
  { id: 'INDEPENDENT', files: ['src/independent.ts'] },
] as const;

export interface SharedWritersProof {
  readonly grids: readonly SharedWriterGrid[];
  readonly sharedGrid: string;
  readonly independentGrid: string;
}

export function runSharedWritersScene(ctx: SimWorldScenarioContext): { ok: true; proof: SharedWritersProof } {
  const grids = sharedWriterGrids(goals);
  const proof = {
    grids,
    sharedGrid: grids[0]!.grid,
    independentGrid: grids[1]!.grid,
  } as const;
  assert.deepEqual(proof.grids, [
    { grid: 'grid:WRITER-A', goals: ['WRITER-A', 'WRITER-B'], files: ['src/shared.ts'], serial: true },
    { grid: 'grid:INDEPENDENT', goals: ['INDEPENDENT'], files: ['src/independent.ts'], serial: false },
  ]);
  assert.equal(proof.sharedGrid, 'grid:WRITER-A');
  assert.equal(proof.independentGrid, 'grid:INDEPENDENT');
  ctx.recorder.event('captain-pins-shared-writers', {
    shared: ['WRITER-A', 'WRITER-B'], independent: ['INDEPENDENT'],
    order: ['WRITER-A', 'WRITER-B'], grids: grids.map(grid => grid.grid),
  });
  return { ok: true, proof };
}

export const simWorldScenarios = [{
  id: 'CAPTAIN-PINS-SHARED-WRITERS',
  title: 'Shared-file writers stay ordered in one grid',
  run(ctx: SimWorldScenarioContext) { return runSharedWritersScene(ctx); },
}];
