import { test } from 'bun:test';
import { runProof } from '../../ux-sim/sim-world/supervisors/goal-roster-refill-auto-proof.js';

test('ROSTER-REFILL-AUTO · BRD tick, ordered moves, fallback and replay', async () => {
  const result = await runProof();
  if (!result.ok) throw Error(result.diff);
}, 30000);
