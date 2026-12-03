// SimKit A/B side runner — runs one side of `eln sim ab` with THAT side's sim-world kernel (its own scene modules), and this
// checkout's SimKit run pipeline (so a side at an older commit, before SimKit existed, is still measurable).
// Input: env ELANOUS_SIMKIT_SIDE_REQUEST = { sideRoot, ref, world?, seeds, engine, parent }. Output: last stdout line = receipt JSON.
// cell: SIMKIT-AB-COMPARE · expires: never (product runner of src/ux-sim/simkit/ab.ts)
import { join } from 'node:path';
import { runSimKit } from '../src/ux-sim/simkit/run.js';

const raw = process.env.ELANOUS_SIMKIT_SIDE_REQUEST;
if (!raw) { console.error('simkit-side: ELANOUS_SIMKIT_SIDE_REQUEST is not set'); process.exit(2); }
const request = JSON.parse(raw) as { sideRoot: string; ref: string; world?: string; seeds: number[]; engine: 'legacy' | 'graph' | 'both'; parent: string; sourceHead: string | null };
try {
  const kernel = await import(join(request.sideRoot, 'src/ux-sim/sim-world/kernel.ts')) as typeof import('../src/ux-sim/sim-world/kernel.js');
  const result = await runSimKit({ ref: request.ref, ...(request.world ? { world: request.world } : {}), seeds: request.seeds, engine: request.engine,
    parent: request.parent, packRoot: join(request.sideRoot, 'src/ux-sim/worlds'), runWorlds: kernel.runSimWorlds, applyEnvToProcess: true,
    sourceHead: request.sourceHead, publish: () => null });
  console.log(JSON.stringify(result.receipt));
} catch (error) {
  console.error(`simkit-side: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
