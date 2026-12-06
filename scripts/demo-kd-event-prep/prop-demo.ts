import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { randomUUID } from 'node:crypto';
import { decideGraphApproval, runGraph } from '../../src/graph-runner/runner.js';
import { policy, propHandlers, type PropInput } from './booth-prop.js';
import { createKdHandlers, type Bag } from './handlers.js';

const [photo, size, output] = process.argv.slice(2);
const sizeMm = Number(size);
if (!photo || !output || !Number.isFinite(sizeMm) || sizeMm <= 0) {
  throw new Error('Usage: bun scripts/demo-kd-event-prep/prop-demo.ts <photo> <longest-side-mm> <new-output-directory>');
}
const input: PropInput = { photo: resolve(photo), sizeMm, out: resolve(output) };
if (!statSync(input.photo).isFile()) throw new Error('The input photo must be a file.');
mkdirSync(input.out);
const graph = join(import.meta.dir, '../../graphs/demo/kd-event-prep/kd-event-prep.yaml');
const root = join(input.out, 'graph-run');
const unitContext = { parentRunId: randomUUID(), ancestors: [], remainingSteps: policy.steps, entryNodeId: 'prop-generate' };
// The runner binds every declared handler before it starts the selected entry.
const inProcessHandlers = { ...createKdHandlers({} as Bag), ...propHandlers(input) };
const options = { input: { ...input }, unitContext, quiet: true, deps: { root, inProcessHandlers } };
console.log('Generating the Booth Studio model from the supplied photo.');
let state = await runGraph(graph, options);
if (state.status === 'awaiting-approval' && state.pending?.nodeId === 'prop-meshy-file') {
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await reader.question('Meshy GLB from the same photo (Enter to skip): ')).trim();
    if (answer) {
      input.meshy = resolve(answer);
      if (!input.meshy.toLowerCase().endsWith('.glb') || !statSync(input.meshy, { throwIfNoEntry: false })?.isFile()) {
        throw new Error('The Meshy path must point to an existing GLB file.');
      }
    }
  } finally {
    reader.close();
  }
  decideGraphApproval('kd-event-prep', state.runId, input.meshy ? 'approved' : 'rejected', 'instructor', root);
  state = await runGraph(graph, { ...options, resumeRunId: state.runId });
}
if (state.nodes.some(node => node.nodeId === 'prop-verify' && node.ok)) {
  console.log(join(input.out, 'index.html'));
} else {
  const failure = Bun.file(join(input.out, 'failure.json'));
  console.error(await failure.exists() ? (await failure.json()).reason : `Demo ended with status: ${state.status}`);
  process.exitCode = 1;
}
