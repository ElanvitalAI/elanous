// SCENE-LOOKS-LAND-OVERLAP-ASKS-ONCE-REST-REMAINING — Remaining LAND-OVERLAP-ASKS-ONCE rows stay green.
// This extends the shipped supervisor scene and keeps each contract row as an independent literal check.
import assert from 'node:assert/strict';
import { CASE_NAMES, redOf } from '../land/land-overlap-asks-once.js';
import { simWorldScenarios as shippedProof, waitingWork } from './LAND-OVERLAP-ASKS-ONCE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SCENE-LOOKS-LAND-OVERLAP-ASKS-ONCE-REST-REMAINING',
    title: "Remaining LAND-OVERLAP-ASKS-ONCE rows stay green",
    async run(ctx) {
      const shipped = shippedProof[0];
      assert.ok(shipped, 'E1: shipped LAND-OVERLAP-ASKS-ONCE supervisor must stay registered');
      assert.equal(shipped.id, 'LAND-OVERLAP-ASKS-ONCE', 'E1: shipped LAND-OVERLAP-ASKS-ONCE supervisor remains the same scene');
      const shippedResult = await shipped.run(ctx);
      assert.deepEqual(shippedResult, { ok: true }, 'U1: synthetic input reaches the shipped supervisor through the real SimKit entry point');

      const rows: { name: string; red: string | null }[] = [];
      for (const name of CASE_NAMES) rows.push({ name, red: await redOf(name) });
      const failedRows = rows.filter(row => row.red !== null);
      ctx.recorder.event('land-overlap-asks-once.core-rows', { rows, event: 'LAND-OVERLAP-ASKS-ONCE' });
      assert.equal(failedRows.length, 0, `C1: every LAND-OVERLAP-ASKS-ONCE core row is green: ${JSON.stringify(failedRows)}`);

      const waitingRed = await waitingWork(ctx.universeRoot);
      ctx.recorder.event('land-overlap-asks-once.remaining', { event: 'LAND-OVERLAP-ASKS-ONCE', red: waitingRed });
      assert.equal(waitingRed, null, `E1: existing LAND-OVERLAP-ASKS-ONCE work remains green: ${waitingRed ?? ''}`);
      return { ok: true };
    },
  },
];
