import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';

const [root, repo, id, actor] = process.argv.slice(2);
if (!root || !repo || !id || !actor) throw Error('Missing simulation arguments');
const marker = join(root, 'concurrent-pr'), entered = join(root, 'sweep-entered'), log = join(root, 'sweep-calls');
const r = await railCanaryNode(root, { sweepDevice: { repo, gh: args => {
  if (args[1] === 'list') {
    if (args[args.indexOf('--head') + 1] !== 'canary/444444444444-1') return '[]';
    if (actor === 'host-a/account-a') {
      writeFileSync(entered, actor);
      const deadline = Date.now() + 15_000;
      while (!existsSync(join(root, 'sweep-release')) && Date.now() < deadline) Bun.sleepSync(25);
      if (!existsSync(join(root, 'sweep-release'))) throw Error('Timed out waiting for release');
    }
    return existsSync(marker) ? JSON.stringify([{ number: 21, title: 'Fleet canary implement-444444444444-1', isDraft: true, isCrossRepository: false, headRefName: 'canary/444444444444-1', headRefOid: '5'.repeat(40), createdAt: '2020-01-01T00:00:00.000Z' }]) : '[]';
  }
  if (args[1] === 'close') { appendFileSync(log, actor + '\n'); rmSync(marker); return ''; }
  throw Error('Unexpected call');
} } })({ nodeInput: { action: 'harvest' }, input: { receipt: `rail-request=${id}` }, outputs: {} } as never);
if (r.outcome !== 'ok') throw Error(JSON.stringify(r));
