import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52734-1', title: 'A refused reservation moves to the next server in the same placement',
  async run(ctx) {
    const id = 'COREFIX-52734-1';
    const calls: string[] = [];
    const hosts = ['fixture-refused', 'fixture-first', 'fixture-second'];
    const r = rig(join(ctx.universeRoot, 'conductor'), id, () => false, {
      hosts: (purpose, placement) => {
        if (purpose !== 'ta-launch') return [];
        if (!placement) return hosts;
        return placement.candidates.map(c => c.host).filter(h => h !== 'fixture-refused');
      },
      launch: (host) => { calls.push(host); return host === 'fixture-first' ? { ok: false, detail: 'no slots' } : { ok: true, detail: 'started' }; },
    });
    r.hosts = hosts;
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    const result = await runConductorNode('place', d);
    assert.deepEqual(calls, ['fixture-first', 'fixture-second']);
    assert.equal(result.outcome, 'placed');
    assert.equal(readLedger(d).goals[id]?.host, 'fixture-second');
    await runConductorNode('place', d);
    assert.deepEqual(calls, ['fixture-first', 'fixture-second'], 'a second pass must not start the goal twice');
    return { ok: true };
  },
}];
