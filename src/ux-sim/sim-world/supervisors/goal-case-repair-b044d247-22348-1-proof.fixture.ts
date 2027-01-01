// The child process disables only legacy undo recognition in memory; the checkout stays untouched.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const original = readFileSync(resolve(import.meta.dir, '../../../kit/fleet-conductor/graph-nodes.ts'), 'utf8');
const selection = '(g.external && /^UNDO-MEASURE-';
if (original.split(selection).length !== 2) throw new Error('legacy recognition mutation must match exactly once');
let mutated = 0;
Bun.plugin({ name: 'undo-legacy-off', setup(build) {
  build.onLoad({ filter: /fleet-conductor[\\/]graph-nodes\.ts$/ }, () => {
    mutated++;
    return { contents: original.replace(selection, '(false && g.external && /^UNDO-MEASURE-'), loader: 'ts' };
  });
} });
const { proveUndoShipment } = await import('./goal-case-repair-b044d247-22348-1-proof.js');
const refusal = await proveUndoShipment(process.argv[2]!, true);
process.stdout.write(JSON.stringify({ mutated, refusal }) + '\n');
