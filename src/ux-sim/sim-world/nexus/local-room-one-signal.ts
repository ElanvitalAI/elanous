import { FACTS_REFRESH_MS } from '../../../guardian-agent/hosts.js';
import { strict as assert } from 'node:assert';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { hostRoom, planRemoteLane } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, withGuardianHeadroom } from '../../../kit/stage-slots/live.js';
import { simCli } from '../../in-process-cli.js';
import { demandExtra, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'LOCAL-ROOM-ONE-SIGNAL';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Guardian observations reach the registry and measured implementation lane',
  async run(ctx) {
    const now = new Date();
    // S1 fixture: OP LOCAL-ROOM-ONE-SIGNAL contract.
    const probes = [
      { host: 'sim-room', reachable: true, ncpu: 18, load1: 7.6, memAvailGb: 8, diskFreeMb: 1024 },
      { host: 'sim-overloaded', reachable: true, ncpu: 18, load1: 36, memAvailGb: 8, diskFreeMb: 1024 },
    ];
    const ports = { checkHq: () => null, poolSize: () => probes.length,
      publish: (event: string, data: Record<string, unknown>) => ctx.recorder.event(event, data), card: () => null };
    const path = resourceLedgerPath(ctx.universeRoot);
    // An unchanged observation refreshes the heartbeat at the keepalive boundary.
    const first = new Date(now.getTime() - FACTS_REFRESH_MS);
    assert.equal(runHostAvailabilityPulse(probes, first, ctx.universeRoot, ports, path), probes.length);
    assert.equal(runHostAvailabilityPulse(probes, now, ctx.universeRoot, ports, path), probes.length);
    const cli = await simCli(['--config-dir', ctx.universeRoot, 'world', 'host', 'ls', '--all', '--json'], {
      mode: 'spawn', stateRoot: ctx.universeRoot, allowPaths: [['world', 'host', 'ls']],
    });
    assert.equal(cli.exitCode, 0, cli.stderr);
    const rows = JSON.parse(cli.stdout) as Array<{ host: string; guardian?: { lastHeartbeatAt?: string; capacity?: Record<string, number> } }>;
    for (const probe of probes) {
      const guardian = rows.find(row => row.host === probe.host)?.guardian;
      assert.equal(guardian?.lastHeartbeatAt, now.toISOString());
      assert.deepEqual(guardian?.capacity, { cores: probe.ncpu, load1: probe.load1, memAvailGb: probe.memAvailGb, diskFreeGb: 1 });
    }
    const lane = withGuardianHeadroom(liveStageSlotsPolicy()).stages.impl?.remoteLane;
    assert.ok(lane);
    const hosts = probes.map(p => {
      const capacity = rows.find(row => row.host === p.host)?.guardian?.capacity;
      assert.ok(capacity);
      return { host: p.host, ok: true, why: '', capacity: null, active: 0, ncpu: capacity.cores, load1: capacity.load1 };
    });
    assert.ok(hostRoom(hosts[0]!, lane) >= 6);
    assert.equal(hostRoom(hosts[1]!, lane), 0);
    const plan = planRemoteLane({ hosts, need: 6, prevOpen: [], policy: lane });
    assert.deepEqual(plan.open.map(item => item.host), ['sim-room']);
    const demand = demandExtra({ stages: { impl: { cap: plan.room + 1, localRoom: plan.room, signalAgeMin: 0, kpi: { waitPerSlot: 1 } } } }, loadSpotPolicy());
    assert.equal(demand?.extra, 1);
    assert.equal(demand?.stageLocal, true);
    ctx.recorder.event('local-room.observed', { hosts: probes.length, room: plan.room, overloadedRoom: 0, spotExtra: demand.extra });
    return { ok: false, diff: 'ten consumer integrations are not yet verified', reason: 'ten consumer integrations are not yet verified' };
  },
}];
