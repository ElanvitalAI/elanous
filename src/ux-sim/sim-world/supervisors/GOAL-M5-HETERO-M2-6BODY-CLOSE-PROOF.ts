import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hostKey } from '../../../../scripts/body-parity.js';
const machineId = (host: string) => createHash('md5').update(hostKey(host)).digest('hex');
import { bodies, parity, verifyBody } from '../../../../scripts/body-parity.js';
import { createBodyHandler, graphSubagentDoor, type BodyDoor } from '../../../graph-runner/body-handler.js';
import { GrokProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic host spellings; the check must treat one machine as one host name.
const COORD = 'Coord.local';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-HETERO-M2-6BODY-CLOSE-PROOF',
  title: 'M2 close line counts six bodies on two distinct remote hosts, not two spellings of one host',
  engines: ['graph'],
  async run(ctx) {
    const door: BodyDoor = async () => ({ ended: 'ok', text: 'PASS' });
    const subagent = graphSubagentDoor(async (_args, opts) => {
      await opts.dispatchTool!('Bash', { command: 'bun test ./parity.test.ts' });
      return { output: 'PASS' };
    }, GrokProvider, {}, () => 0);
    const handler = createBodyHandler({ installed: () => true, doors: { mission: door, acp: door, subagent, 'fleet-child-harness': door } });
    const runs = async (hostOf: (body: string) => string) => {
      const ids: string[] = [];
      for (const body of bodies) ids.push((await verifyBody(ctx.universeRoot, body, { handler, host: hostOf(body), machineId: machineId(hostOf(body)) })).runId);
      return parity(ctx.universeRoot, ids, { coordinator: COORD, machineId: machineId(COORD) });
    };
    const good = await runs(b => b === 'child-harness' ? 'box-a' : b === 'grok' ? 'Box-B.lan' : COORD);
    assert.equal(good.ok, true);
    assert.equal(good.close, '6/6 · hosts 2');
    // One remote machine spelled two ways is one host.
    const oneHost = await runs(b => b === 'child-harness' ? 'box-a' : b === 'grok' ? 'BOX-A.local' : COORD);
    assert.equal(oneHost.ok, false);
    assert.equal(oneHost.hosts.length, 1);
    // The coordinator under another spelling is not remote, so the child harness is not remote.
    const aliasLocal = await runs(b => b === 'child-harness' ? 'coord' : b === 'grok' ? 'box-a' : 'box-b');
    assert.equal(aliasLocal.ok, false);
    assert.equal(aliasLocal.remoteChild, false);
    ctx.recorder.event('body.m2.close', { synthetic: true, close: good.close, hosts: good.hosts });
    return { ok: true };
  },
}];
