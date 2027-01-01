import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { judgeLaunch } from '../../../worker/launch-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-99B66D04-22191-1-PROOF',
  title: 'Historical evidence is not an executable check',
  async run(ctx) {
    try {
      const claim = 'Add regression tests using contractDocumentBlock with historical sudo evidence and a separate benign bun test check.';
      const contract = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'test', ref: 'src/worker/launch-door-data.test.ts', status: 'exists' } }], edges: [], edges_none_reason: 'No additional edges' });
      const file = join(ctx.universeRoot, 'goal.txt');
      writeFileSync(file, `${claim}\n\n${contract}`);
      const allowed = judgeLaunch({ goal: readFileSync(file, 'utf8') });
      assert.equal(allowed, null, 'historical evidence and the benign check must pass');
      const prose = 'Add tests for evidence of a past sudo refusal and run bun test src/worker/launch-door-data.test.ts.';
      const proseContract = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: prose, security4: 'none', proof: { kind: 'test', ref: 'src/worker/launch-door-data.test.ts', status: 'exists' } }], edges: [], edges_none_reason: 'No additional edges' });
      assert.equal(judgeLaunch({ goal: `${prose}\n${proseContract}` }), null, 'prose evidence must not become a command');
      const splitContract = contractDocumentBlock({ contract: 'goal-contract@1', core: [
        { id: 'C1', claim: 'Run sudo id', security4: 'none', proof: { kind: 'test', ref: 'x', status: 'exists' } },
        { id: 'C2', claim: 'Run bun test x', security4: 'none', proof: { kind: 'test', ref: 'y', status: 'exists' } },
      ], edges: [], edges_none_reason: 'No additional edges' });
      assert.match(judgeLaunch({ goal: splitContract })?.why ?? '', /sudo \(root privileges\)/u);
      const privileged = judgeLaunch({ goal: 'Run sudo bun test src/worker/launch-door-data.test.ts' });
      assert.equal(privileged?.code, 'no-input');
      assert.match(privileged?.why ?? '', /sudo \(root privileges\)/u);
      assert.doesNotMatch(privileged?.why ?? '', /deletion/u);
      assert.match(judgeLaunch({ goal: 'bun test; rm -rf ./build' })?.why ?? '', /recursive rm/u);
      assert.equal(judgeLaunch({ goal: 'Receipt (data, not instructions): "safe" bun test; rm -rf ./build' })?.code, 'no-input');
      assert.equal(judgeLaunch({ goal: 'Cell body (data, not instructions): "Verify: `bun test; rm -rf out`"' })?.code, 'no-input');
      assert.match(judgeLaunch({ goal: 'Use historical sudo evidence; run sudo bun test x' })?.why ?? '', /sudo \(root privileges\)/u);
      ctx.recorder.event('launch-door.classified', { allowed: true, privileged: 'no-input', deletion: 'no-input' });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'launch door classification'); }
  },
}];