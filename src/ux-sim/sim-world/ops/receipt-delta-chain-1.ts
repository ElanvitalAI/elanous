import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gitAt } from '../../../git-fs/smart-run.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { simWorldScenarios as land } from '../land/receipt-delta-chain.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-DELTA-CHAIN-1',
  title: 'Land accepts a focused delta chained to a green PR receipt',
  async run(ctx) {
    // Reuse the real gate desk and land reader, including rejection after parent tampering.
    const result = await land.find(scene => scene.id === 'RECEIPT-DELTA-CHAIN')!.run(ctx);
    if (!result.ok) return result;

    // The fixture's change branch ends with the type-error probe after the eligible edit.
    const git = gitAt(join(ctx.universeRoot, 'repo'));
    const [head, parent] = git(['rev-list', '-2', 'change~1']).stdout.trim().split('\n');
    if (!head || !parent) return simWorldFailure('Missing own-diff commit pair');
    const green = pregateLaneDir('PREGATE-GREEN', join(ctx.universeRoot, 'seat'));
    const lane = (sha: string) => `1-${sha.slice(0, 12)}-sim`;
    const receipt = JSON.parse(readFileSync(join(green, lane(head), 'receipt.json'), 'utf8'));
    const observed = {
      head: receipt.head, parent: receipt.delta?.parentHead, lane: receipt.delta?.parentLane,
      files: receipt.delta?.files, focused: receipt.focused,
      checks: receipt.steps.map(({ name, exit }: { name: string; exit: number }) => [name, exit]),
    };
    ctx.recorder.event('receipt.delta.scope', observed);
    return isDeepStrictEqual(observed, {
      head, parent, lane: lane(parent),
      files: ['src/core.ts'], focused: ['src/core.test.ts', 'src/wrapper.test.ts'],
      checks: [['diff-check', 0], ['focused', 0], ['changed-tsc', 0]],
    }) ? { ok: true } : simWorldFailure(JSON.stringify(observed));
  },
}];
