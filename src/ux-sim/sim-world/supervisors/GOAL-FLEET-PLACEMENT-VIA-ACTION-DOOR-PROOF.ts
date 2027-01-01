import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { recordSlotCapacityPolicy, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { elanGoalContract } from '../../../kit/fleet-conductor/external-goal.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-PLACEMENT-VIA-ACTION-DOOR-PROOF',
  title: 'Fleet spreads missions across ready workers and reuses cleared capacity',
  async run(ctx) {
    const root = mkdtempSync('/tmp/fleet-action-');
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world'), RESOURCE_FACTS_POLICY: join(root, 'absent'),
      ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      const at = new Date().toISOString();
      const seed = (host: string, meta: Record<string, unknown>) => {
        const readiness = { verdict: 'ready' as const, at, hqGeneration: 1, failed: [], passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'brain_login', 'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'root_disk', 'root_scratch', 'repo_fresh', 'relay_status', 'pty_spawn'] };
        return recordWorldEvents([{
          event: 'world-actor', at, by: 'loop:heal/readiness', actor: { id: 'host:' + host, kind: 'host', host,
            mode: 'owner', registered: true, owner: 'RES', meta: { roles: ['hand'], health: 'healthy', registryHealth: 'ready',
              readiness, capability: healMeasurements(readiness, null),
              ncpu: 64, memAvailGb: host === 'idle-a' ? 54 : 256, diskFreeMb: 65536, factsAt: at, load1: 0, ...meta } },
        }], env.RESOURCE_FACTS_LEDGER);
      };
      const launches: string[] = [];
      async function tick(runId: string, count: number) {
        resetResourceFactsCache();
        const live = liveDeps({ runId, input: { vars: { stateRoot: root, seatState: root } } });
        const { dir, policy, ports } = live;
        mkdirSync(dir, { recursive: true });
        const goals = Object.fromEntries(Array.from({ length: count }, (_, i) => {
          const id = runId + '-' + i;
          const contract = elanGoalContract(id, id, { edge: 'Placement respects host capacity', event: 'Placement launches the goal' });
          return [id, { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal',
            done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], contract,
            goal: `${id}\n\n${contractDocumentBlock(contract)}` }];
        }));
        if (count) writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
        const paths = { implement: 'mission' };
        writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: runId, paths: { local: paths, spot: paths }, limited: {} }));
        const before = launches.length;
        const out = await runConductorNode('place', { dir, now: live.now, runId,
          policy: { ...policy, yield: { ...policy.yield, capsuleShare: 0 } },
          ports: { ...ports, openPrs: () => [], launch: () => { throw new Error('Unexpected capsule'); }, prView: () => null,
            accountPin: () => ({ account: null, why: 'sim' }), missionAvailable: () => ({ door: 'native', why: 'sim' }),
            launchMission: (host: string) => ({ ok: true, id: 'mission-' + launches.push(host) }),
          } });
        const chosen = launches.slice(before);
        ctx.recorder.event('fleet.action', { runId, chosen, out });
        return { chosen, waiting: Object.values(readLedger({ dir }).goals).filter(g => g.status === 'verified').length };
      }
      seed('gate', { roles: ['hand', 'gate'], load1: 32 });
      seed('idle-a', { load1: 2 });
      seed('idle-b', { load1: 4 });
      seed('spot', { preemptible: true });
      seed('broken', { readiness: { verdict: 'ready', at, failed: ['git_identity'], passed: ['base', 'work_tree'] } });
      seed('full', {});
      recordSlotCapacityPolicy({ kind: 'host', host: 'full', capacity: 0 }, new Date(at), env.RESOURCE_FACTS_LEDGER);
      seed('low', { memAvailGb: 11 });
      seed('stale', { factsAt: new Date(0).toISOString() });
      const spread = await tick('spread', 3);
      if (spread.chosen.join() !== 'idle-a,idle-b,gate') return simWorldFailure(JSON.stringify(spread));
      // The current fleet-goal policy reserves cores, not an entire gate host.
      // The gate has the lower load: without its role reservation it must win.
      const readiness = { verdict: 'ready' as const, at, failed: [], passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
      const fact = (host: string, roles: string[], load1: number) => ({ host, roles, paid: false, paidApproved: false, hq: false,
        health: 'healthy', priority: 0, ncpu: 16, loadAt: at, load1, memAvailGb: 256,
        diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) });
      const facts = [fact('gate', ['hand', 'gate'], 9), fact('idle-a', ['hand'], 10)];
      const decisions: Array<Record<string, unknown>> = [];
      const place = (hosts: typeof facts) => gatePlacement(Date.parse(at), { event(row) { decisions.push(row); } }, undefined, { slots: null, facts: hosts as never })(
        { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: hosts.map(f => ({ host: f.host })) });
      const eligible = place(facts);
      const control = place([fact('gate', ['hand'], 9), facts[1]!]);
      if (eligible.join() !== 'idle-a' || (decisions[0]?.skipped as Record<string, string> | undefined)?.gate !== 'gate cores reserved' || control.join() !== 'gate,idle-a')
        return simWorldFailure('Gate cores were not reserved: ' + JSON.stringify({ eligible, control, decisions }));
      // Mission admission is a different action and does not apply fleet-goal's gate reservation.
      seed('gate', { roles: ['hand', 'gate'] });
      seed('spot', { preemptible: true, load1: 64 });
      seed('idle-b', { load1: 64 });
      if ((await tick('reserve', 1)).chosen.join() !== 'gate') return simWorldFailure('Mission placement chose the wrong host');
      seed('gate', { roles: ['hand', 'gate'], load1: 64 });
      const cap = await tick('cap', 7);
      if (cap.chosen.length !== 2 || cap.chosen.some(h => h !== 'idle-a') || cap.waiting !== 5) return simWorldFailure(JSON.stringify(cap));
      if ((await tick('still-full', 0)).waiting !== 5) return simWorldFailure('Existing batches must count across ticks');
      seed('idle-a', { load1: 64 });
      if ((await tick('queue', 1)).waiting !== 1) return simWorldFailure('No eligible host must queue');
      seed('broken', {});
      if ((await tick('cleared', 0)).chosen.join() !== 'broken') return simWorldFailure('Cleared worker did not return');
      seed('gate', { roles: ['hand', 'gate'] });
      seed('broken', { load1: 64 });
      if ((await tick('fallback', 1)).chosen.join() !== 'gate') return simWorldFailure('A lone gate worker can still help');
      const rows = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      // The mission door emits a separate admission row per host.
      const denied = rows.filter(r => r.action === 'mission' && r.chosen === null);
      if (!denied.some(r => r.skipped.stale === 'stale or missing facts') ||
          !denied.some(r => r.skipped.low === 'below RAM floor') ||
          !denied.some(r => r.skipped.full === 'room-0'))
        return simWorldFailure(JSON.stringify(denied));
      return { ok: true };
    } finally {
      for (const [key, v] of saved) if (v === undefined) delete process.env[key]; else process.env[key] = v;
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
