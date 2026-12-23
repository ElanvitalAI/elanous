import assert from 'node:assert/strict';
import { bodies, parity, verifyBody } from '../../../../scripts/body-parity.js';
import { createBodyHandler, graphSubagentDoor, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { GrokProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-50194-PROOF',
  title: 'Parity rejects unverified machine aliases',
  engines: ['graph'],
  async run(ctx) {
    const door: BodyDoor = async () => ({ ended: 'ok', text: 'PASS' });
    const subagent = graphSubagentDoor(async (_args, opts) => {
      await opts.dispatchTool!('Bash', { command: 'bun test ./parity.test.ts' });
      return { output: 'PASS' };
    }, GrokProvider, {}, () => 0);
    const handler = createBodyHandler({ installed: () => true, doors: { mission: door, acp: door, subagent, 'fleet-child-harness': door } });
    const run = async (second: string, secondId: string | null, coordinatorId: string | null = '1'.repeat(32)) => {
      const ids: string[] = [];
      for (const body of bodies) {
        const child = body === 'child-harness';
        const other = body === 'grok';
        ids.push((await verifyBody(ctx.universeRoot, body, {
          handler, host: child ? 'node-a' : other ? second : 'control',
          machineId: child ? '2'.repeat(32) : other ? secondId : '1'.repeat(32),
        })).runId);
      }
      return parity(ctx.universeRoot, ids, { coordinator: 'control', machineId: coordinatorId });
    };
    assert.equal((await run('node-a.example.invalid', '2'.repeat(32))).ok, false);
    assert.equal((await run('node-b', null)).ok, false);
    assert.equal((await run('node-b', 'invalid')).ok, false);
    const unknownCoordinator = await run('node-b', '3'.repeat(32), null);
    assert.equal(unknownCoordinator.ok, false);
    assert.equal(unknownCoordinator.remoteChild, false);
    assert.equal((await run('node-b', '3'.repeat(32))).ok, true);
    ctx.recorder.event('parity.identity', { aliasesRejected: true, unknownRejected: true, distinctAccepted: true });
    return { ok: true };
  },
}];
