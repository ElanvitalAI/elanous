// ROSTER-KNOWS-GUARDIAN-VMS — 12-22 19:51: eight «running VM outside the table» incidents, one for each server the guardian had started and was
// using. The host table lists no machine the guardian makes. Real: the collect, judge and stop nodes. Stand-ins: the cloud and the incident door.
import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resRoot } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-22T10:51:21.000Z');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ROSTER-KNOWS-GUARDIAN-VMS-PROOF',
  title: "The guardian's own servers are not reported as strangers, and a real stranger still is",
  async run(ctx) {
    const seatState = join(ctx.universeRoot, 'seat-state'), root = resRoot(seatState);
    const graphId = (parseYaml(readFileSync(resolve(import.meta.dir, '../../../../graphs/triggers/vm-roster.yaml'), 'utf8')) as { graph_id: string }).graph_id;
    mkdirSync(join(root, 'spot-workers'), { recursive: true });
    writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [
      { host: 'worker-a', provider: 'aws', instanceId: 'i-a', hourlyUsd: 0.5 },   // not-policy: fixture
      { host: 'worker-c', provider: 'aws', instanceId: 'i-c', hourlyUsd: 0 }, { host: 'worker-e', provider: 'aws', instanceId: 'i-e' }, { host: 'worker-d', provider: 'gcp', instanceId: 'vm-d', hourlyUsd: 0.5 },   // not-policy: fixture
      { host: 'worker-b', provider: 'aws', instanceId: 'i-b', hourlyUsd: 0.5, endedAt: '2026-12-22T09:00:00.000Z' },   // not-policy: fixture
    ] }));
    const open = new Set(['vm-a', 'vm-c', 'vm-d', 'vm-e'].map(name => `vm-roster-warn:${name}:not-in-map`)), stops: string[] = [];
    const vm = (name: string, id: string, provider = 'aws') => [provider, name, 'running', 'sim-type', '', id].join('\t');
    const run = (command: string) => runNode(command, { graphId, runId: ctx.scenarioId, input: { stage: 'live', vars: { seatState, stateRoot: join(ctx.universeRoot, 'state') } }, nodeInput: { root } }, {
      now: () => now,
      incident: { raise: (i: { key: string }) => { open.add(i.key); return 'raised'; }, resolve: (key: string) => { open.delete(key); return 'resolved'; } },
      actuate(step: string, host: string) {
        if (step === 'roster-stop') stops.push(host);
        // E2 the name of a server in use on a machine the guardian never started: the identity is the instance, not the name
        return { status: 0, stderr: '', stdout: step === 'roster' ? [vm('vm-a', 'i-a'), vm('vm-b', 'i-b'), vm('worker-a', 'i-x'), vm('vm-c', 'i-c'), vm('vm-e', 'i-e'), vm('vm-d', '-', 'gcp'), '#probe-failed\tgcp'].join('\n') : '' };
      },
    });
    run('roster-collect'); if (run('roster-judge').outcome === 'stop') run('roster-stop');
    ctx.recorder.event('incidents', { open: [...open], stops });
    // C1 the guardian's server: its old incident closes, none opens, nothing stops it · E1 one the guardian ended and the cloud still runs is reported
    // E3 a worker with a price of zero, or no price field, is still the guardian's · E4 a provider whose lookup failed proves nothing: its old incident stays open
    deepStrictEqual([...open].sort(), ['vm-roster-probe:gcp', 'vm-roster-warn:vm-b:not-in-map', 'vm-roster-warn:vm-d:not-in-map', 'vm-roster-warn:worker-a:not-in-map']);
    deepStrictEqual(stops, []);
    return { ok: true };
  },
}];
