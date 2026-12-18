import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preProcessFile } from 'typescript';
import { accountPinFor, liveDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

// Walk sibling imports and re-exports, including type-only edges. An active ancestor is a cycle.
function structure() {
  const dir = join(import.meta.dir, '../../../kit/fleet-conductor');
  const lines = new Map<string, number>();
  function visit(file: string, path: string[]) {
    if (path.includes(file)) throw new Error([...path, file].join(' -> '));
    if (lines.has(file)) return;
    const source = readFileSync(join(dir, file), 'utf8');
    lines.set(file, source.split('\n').length - 1);
    for (const { fileName } of preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith('./')) visit(fileName.slice(2).replace(/\.js$/, '.ts'), [...path, file]);
    }
  }
  visit('graph-nodes.ts', []);
  return Object.fromEntries(lines);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-GRAPH-NODES-649644',
  title: 'Fleet account selection and remote batch reads preserve graph behavior',
  async run({ universeRoot, recorder }) {
    const lines = structure();
    recorder.event('fleet.structure', { lines });
    // wc -l on main at 97dddcf3b963
    if (!(lines['graph-nodes.ts']! < 3220 && lines['account-pin.ts'] && lines['batch-read.ts'] && lines['pregate-ledger.ts'])) {
      return { ok: false, diff: JSON.stringify(lines) };
    }

    const policy = loadFleetConductorPolicy();
    const pick = (account: string) => accountPinFor(false, policy.placement.account, provider =>
      ({ provider, account, model: null, verdict: 'subscription', why: 'window open' }));
    const pin = pick('worker-a');
    const unsafe = pick('../worker');

    const work = join(universeRoot, 'worker', 'batch-a');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'batch.rc'), '0\n');
    writeFileSync(join(work, 'batch.out'), '{"envelopes":[]}');
    const hop = join(universeRoot, 'fake-ssh');
    writeFileSync(hop, '#!/bin/sh\nexec sh -c "$2"\n', { mode: 0o755 });
    const placement = { ...policy.placement, sshArgv: [hop], remoteWork: join(universeRoot, 'worker') };
    const vars = { stateRoot: universeRoot, seatState: universeRoot };
    const { ports } = liveDeps({ input: { vars } }, { policy: { ...policy, placement } });
    const finished = ports.readBatch('worker-a', 'batch-a');
    writeFileSync(join(work, 'batch.rc'), '1\n');
    const failed = ports.readBatch('worker-a', 'batch-a');
    const invalid = ports.readBatch('../worker', 'batch-a');
    const observed = { pin, unsafe, finished, failed, invalid };
    recorder.event('fleet.batch', observed);
    const ok = pin.account === 'worker-a' && pin.why === 'window open' && unsafe.account === null &&
      finished === '{"envelopes":[]}' && invalid === null && typeof failed === 'object' && failed !== null &&
      'died' in failed && failed.died === 'remote batch exit 1 without a usable outcome';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
