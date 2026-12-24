// Partial proof: the production ledger reader must not use stale samples as fresh statistics.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { bodyCost } from '../../../resource-ledger/body-cost.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { fleetRoomReader } from '../../../kit/gate-desk/placement.js';
import { fleetStageRoom } from '../../../kit/stage-slots/live.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50091-PROOF', title: 'Fresh body cost samples',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'body-cost.jsonl');
    const now = Date.UTC(2026, 11, 23);
    const rows = Array.from({ length: 20 }, (_, i) => ({
      event: 'body-cost', at: new Date(now - (i < 19 ? 2 * 86400000 : 0)).toISOString(),
      by: 'sim', id: `sample-${i}`, kind: 'codex', verb: 'work', platform: 'linux', brain: 'codex', hostClass: 'sim',
      peakGib: i < 19 ? 4 : 2, medianGib: 1, cores: 1, scratchGib: null, durationMs: 1000,
      outcome: 'completed', coverage: 'process-tree',
    }));
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    const cost = bodyCost('codex', 'work', 'linux', { path, now });
    ctx.recorder.event('body-cost.read', { source: cost.source, samples: cost.samples });
    if (cost.source !== 'estimated' || cost.samples !== 1 || cost.buckets[0]?.peakGib.p95 !== 2)
      return simWorldFailure(`fresh samples: expected estimated/1/2, got ${cost.source}/${cost.samples}/${cost.buckets[0]?.peakGib.p95}`);
    const at = new Date(now).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'root_disk', 'root_scratch', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name', 'data_disk'] };
    const host: HostFact = { host: 'worker-a', roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: 32, load1: 2, loadAt: at, memAvailGb: 60, diskFreeMb: 105 * 1024, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null), preemptible: true };
    const ledger = resourceLedgerPath(ctx.universeRoot);
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, '');
    const room = () => fleetRoomReader(now, ctx.universeRoot, { facts: [host], evidence: [host], slots: null }, { event() {} }, true)(host.host, 0, 'codex-mission', []).left;
    const before = room();
    const second: HostFact = { ...host, host: 'worker-b', memAvailGb: 45 };
    const roomFor = (f: HostFact, running: readonly { body: 'codex-mission'; at: string }[] = []) =>
      fleetRoomReader(now, ctx.universeRoot, { facts: [f], evidence: [f], slots: null }, { event() {} }, true)(f.host, running.length, 'codex-mission', running).left;
    const secondBefore = roomFor(second);
    const completions = ['codex', 'claude', 'agy'].flatMap(kind => Array.from({ length: 20 }, (_, i) => ({ ...rows[19]!, id: `${kind}-mission-${i}`, kind, verb: 'mission', peakGib: 10, cores: 2 })));
    writeFileSync(ledger, completions.slice(0, 20).map(row => JSON.stringify(row)).join('\n') + '\n');
    const partial = room();
    writeFileSync(ledger, completions.map(row => JSON.stringify(row)).join('\n') + '\n');
    const after = room(), secondAfter = roomFor(second), unsettled = roomFor(host, [{ body: 'codex-mission', at }]);
    const stageRoom = fleetStageRoom([{ ...host, preemptible: false }], now, new Map(), 0, ctx.universeRoot);
    const again = room();
    const failure = { ...completions[0]!, id: 'oom', outcome: 'oom', peakGib: 20 };
    writeFileSync(ledger, [...completions, failure].map(row => JSON.stringify(row)).join('\n') + '\n');
    const oom = room();
    writeFileSync(ledger, '{broken\n');
    const broken = room();
    ctx.recorder.event('fleet.admission', { before, partial, after, secondBefore, secondAfter, unsettled, again, oom, broken, stageRoom });
    if (stageRoom !== 2) return simWorldFailure(`fleet stage room: expected 2, got ${stageRoom}`);
    if (before !== 4 || partial !== 2 || after !== 2 || secondBefore !== 2 || secondAfter !== 1 || unsettled !== 1 || again !== 2 || oom !== 1 || broken !== 4)
      return simWorldFailure(`fleet admission: expected 4/2/2/2/1/1/2/1/4, got ${[before, partial, after, secondBefore, secondAfter, unsettled, again, oom, broken].join('/')}`);
    return { ok: true };
  },
}];
