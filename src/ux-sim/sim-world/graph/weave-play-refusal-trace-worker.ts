// Child of the graph scene: markers delimit only the real request, not Bun startup.
import { readFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES } from '../../../nexus/api/weave-play-wire.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';

const root = process.argv[2];
if (!root) throw new Error('missing isolated root');
const yaml = readFileSync(resolve(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8');
const policy = loadWeavePlayPolicy();
const cases = [
  { universe: 'test' },
  { from: 'no-such-node' },
  { edges: { count: policy.edges.maxCount + 1, seed: 1 } },
];
const results = [];
for (const [index, request] of cases.entries()) {
  writeSync(1, `REFUSAL_START_${index}\n`);
  const response = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play('weave-play-demo'),
    new Request('data:,', { method: 'POST', body: JSON.stringify({ yaml, ...request }) }), { root, policy });
  const body = await response.json();
  writeSync(1, `REFUSAL_END_${index}\n`);
  results.push({ status: response.status, body });
}
writeSync(1, `${JSON.stringify(results)}\n`);
