// Every generator that writes a cell through the store declares its CellOrigin.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { missingCellOrigins } from './door-callers.js';
import { runPlaceholderProofScene } from '../../ux-sim/sim-world/supervisors/placeholder-proof-cell-creators.js';

const ROOT = resolve(import.meta.dir, '../../..');

test('every store cell writer outside the CLI declares its origin (the cell door has no bypass)', () => {
  expect(missingCellOrigins(ROOT)).toEqual([]);
}, 60_000);

test('the store pins generated placeholder proofs and leaves full contracts placeable', async () => {
  const root = mkdtempSync('/tmp/placeholder-proof-');
  try {
    expect(await runPlaceholderProofScene(root)).toEqual({
      disposition: 'block', refusalWithCodeKind: 'disposition block',
      contract: 'goal-contract@1', contractDisposition: undefined, liveDebt: 'block', oldLiveDebt: 'block',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});