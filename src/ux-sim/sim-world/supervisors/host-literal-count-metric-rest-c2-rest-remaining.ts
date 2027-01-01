import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { jointKpi } from '../../../kit/fleet-spot-kpi/index.js';
import { executeKitNode } from '../../../graph-runner/kit-node-kinds.js';
import { kitHostPickHandler } from '../../../graph-runner/kit-host-pick-handler.js';
import { guardianLive } from '../../../guardian-agent/live.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { pickHost } from '../../../kit/resource-facts/route.js';
import { hostDispatchLedgerPath, recordHostDispatch } from '../../../kit/resource-facts/host-spread.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldScenarios as previous } from './host-literal-count-metric-rest-c2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C2-REST-REMAINING',
  title: 'Host selection decisions use the ledger at selection time',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'historical'), now = Date.parse('2026-12-23T03:00:00Z');
    const world = resourceLedgerPath(root), fleet = join(root, 'loop-agents/fleet-conductor/events.jsonl');
    mkdirSync(dirname(world), { recursive: true }); mkdirSync(dirname(fleet), { recursive: true });
    const actor = (offset: number, state: string) => ({ event: 'world-actor', at: new Date(now + offset).toISOString(), by: 'GUARDIAN', actor: { id: 'host:old', kind: 'host', mode: 'owner', host: 'old', registered: true, meta: { registryState: state } } });
    writeFileSync(world, [actor(-4000, 'active'), actor(-2000, 'retired'), actor(-500, 'active')].map(x => JSON.stringify(x)).join('\n') + '\n');
    writeFileSync(fleet, [-3000, -1000].map(offset => JSON.stringify({ kind: 'placed', host: 'old', ts: new Date(now + offset).toISOString() })).join('\n') + '\n');
    recordHostDispatch('old', 'review', { stateRoot: root, nowMs: now - 1000 });
    const k = jointKpi(root, now, join(root, 'res'));
    if (k.retiredHostSelections !== 2 || k.retiredHostSelectionsTarget !== 0) return simWorldFailure(`historical decisions: got ${k.retiredHostSelections}, expected 2 (target 0)`);
    writeFileSync(hostDispatchLedgerPath(root), '{broken\n');
    if (jointKpi(root, now, join(root, 'res')).retiredHostSelections !== null) return simWorldFailure('broken dispatch was measured');
    const blockedRoot = join(ctx.universeRoot, 'blocked-dispatch');
    mkdirSync(hostDispatchLedgerPath(blockedRoot), { recursive: true });
    const facts = resolveFacts({ actors: [], policy: { hosts: { old: { roles: ['gate'], registryHealth: 'ready' } } } });
    const blocked = pickHost('tsc', { facts: { ...facts, hosts: facts.hosts.filter(h => h.host === 'old') }, stateRoot: blockedRoot, nowMs: now, leaseFull: new Set(), inflight: {}, capacities: {}, probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 30000 }) });
    if (blocked.host !== null || blocked.why !== 'host selection could not be recorded') return simWorldFailure(`unrecorded selection returned: ${blocked.host} (${blocked.why})`);
    const graphRoot = join(ctx.universeRoot, 'graph-selection');
    const graphWorld = resourceLedgerPath(graphRoot), graphFleet = join(graphRoot, 'loop-agents/fleet-conductor/events.jsonl');
    mkdirSync(dirname(graphWorld), { recursive: true }); mkdirSync(dirname(graphFleet), { recursive: true });
    writeFileSync(graphWorld, JSON.stringify({ ...actor(-4000, 'retired'), at: new Date(Date.now() - 60_000).toISOString() }) + '\n');
    writeFileSync(graphFleet, '');
    const graphPick = await executeKitNode({ kitName: 'host-pick', root: graphRoot, stateRoot: graphRoot, artifactsDir: graphRoot,
      inputs: { purpose: 'tsc', facts: { ...facts, hosts: facts.hosts.filter(h => h.host === 'old') }, leaseFull: [], probeMap: { old: { host: 'old', reachable: true, load1: 0, ncpu: 8 } } } });
    if (!graphPick.ok || (graphPick.result as { host?: string }).host !== 'old') return simWorldFailure('graph host selection did not succeed');
    const graphKpi = jointKpi(graphRoot, Date.now(), join(graphRoot, 'res'));
    if (graphKpi.retiredHostSelections !== 1 || graphKpi.retiredHostSelectionsTarget !== 0) return simWorldFailure(`graph selection count=${graphKpi.retiredHostSelections}; expected 1 target 0`);
    const pickedByHandler = await kitHostPickHandler({ stateRoot: graphRoot, graphId: graphRoot, runId: ctx.universeRoot, nodeId: graphRoot, outputs: {}, input: { probes: [{ host: 'old', reachable: true, load1: 0, ncpu: 8 }] } });
    if (!pickedByHandler.ok || (pickedByHandler.result as { host?: string }).host !== 'old') return simWorldFailure('graph in-process host selection failed');
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = graphRoot;
      if (effectiveInstanceRoot() !== graphRoot) return simWorldFailure('Guardian instance was not isolated');
      const guardian = guardianLive(new Date(), [], { later: true, procs: () => null, registry: () => [] });
      try { guardian.ports.writeRoute({ host: 'old', why: 'sim', ranked: [], at: new Date().toISOString() }); }
      finally { guardian.close(); }
    } finally {
      if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousRoot;
    }
    const allKpi = jointKpi(graphRoot, Date.now(), join(graphRoot, 'res'));
    if (allKpi.retiredHostSelections !== 3 || allKpi.retiredHostSelectionsTarget !== 0) return simWorldFailure(`graph and Guardian selections count=${allKpi.retiredHostSelections}; expected 3 target 0`);
    ctx.recorder.event('historical-selections', { count: k.retiredHostSelections, target: k.retiredHostSelectionsTarget });
    return { ok: true };
  },
}];
