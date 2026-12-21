import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/index.js';
import { spawnLive, type SpawnDeps, type PaneRow } from '../../../kit/hand-spawn/live.js';
import { runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-HAND-PLACEMENT-LIVE-LOAD-ROLE-PROOF',
  title: 'Route hands away from overloaded gates and propose moves after sustained hand CPU pressure',
  async run(ctx) {
    const policy = loadHandSpawnPolicy();
    const model = Object.keys(policy.models).find(m => policy.models[m]?.runtime === 'eln')!;
    const gate = 'g-' + ctx.seed, worker = 'w-' + ctx.seed;
    const start = Date.parse('2026-12-20T00:00:00Z');
    let now = start;
    const at = new Date(start).toISOString();
    const fact = (host: string, load1: number): HostFact => ({
      host, load1, loadAt: at, ncpu: 4, roles: ['hand'], tags: host === gate ? ['role:gate', 'role:hand'] : ['role:hand'],
      paid: false, paidApproved: false, health: 'healthy', source: 'ledger', hq: false, priority: 1, note: null,
      readiness: { at, verdict: 'ready', failed: [] },
    });
    const hosts = [fact(gate, 10), fact(worker, 2)];
    const panes: PaneRow[] = [];
    const probes: string[] = [];
    const fail = (): never => { throw Error('unexpected write'); };
    const deps: SpawnDeps = {
      elsTarget: () => true,
      now: () => now, log: () => {}, hqSsh: () => '', gateDomain: () => undefined, hqSeatsRoot: fail,
      elnBin: '', elsBin: '', sleep: fail, readScreen: fail, screenClass: fail, workEvents: fail,
      paceById: fail, codexAccountOrder: fail, releaseCell: fail, panes: async () => panes,
      registry: { rows: () => [], bind: fail, remove: fail },
      federation: { read: () => JSON.stringify({ hosts: { [gate]: {}, [worker]: {} } }), write: fail, lint: fail },
      run(argv) {
        probes.push(argv.join(' '));
        const probe = { home: '/sim', platform: 'linux', eln: true, cores: 4, memMb: 8192, shellKeyEnv: [] };
        return { status: 0, stdout: 'HANDSPAWN-PROBE ' + JSON.stringify(probe), stderr: '' };
      },
    };
    const requestHand = (host = '') => spawnLive({ host, model, dryRun: true }, { deps, hosts });
    const hot = await requestHand(gate), routed = await requestHand();
    if (!hot.line.includes('load/core 2.50 >') || hot.outcome !== 'refused' || probes.length !== 1 ||
        routed.outcome !== 'dry-run' || routed.host !== worker || !routed.line.includes('non-gate'))
      return { ok: false, reason: 'overload routing', diff: JSON.stringify([hot.line, routed.line, probes]) };
    hosts[0] = fact(gate, 0);
    if ((await requestHand()).host !== worker) return { ok: false, reason: 'gate preferred', diff: worker };
    const root = ctx.universeRoot;
    const converge = await runHandConvergeTick({
      stateRoot: root, healthRoot: root, now: deps.now, hosts: () => hosts, panes: deps.panes, federation: deps.federation,
      desired: () => 1, weights: () => ({ [model]: 1 }), openCell: fail, stop: fail,
      spawn: async host => ({ outcome: 'spawned', seat: 'HAND-' + ctx.seed, line: host }),
    });
    if (!converge.spawned[0]?.includes('@' + worker + '·')) return { ok: false, reason: 'converge choice', diff: JSON.stringify(converge) };
    const pane = (pid: number) => ({ seat: 'HAND-' + ctx.seed, host: gate, pid, address: gate + ':' + pid, kind: 'eln', working: false });
    panes.push(pane(11), pane(11));
    if ((await requestHand(gate)).outcome !== 'dry-run') return { ok: false, reason: 'same address counted twice', diff: 'expected dry-run' };
    panes.push(pane(12));
    const full = await requestHand(gate);
    if (full.outcome !== 'refused' || !full.line.includes('gate reserve')) return { ok: false, reason: 'reserve lost', diff: full.line };
    const tick = () => runHandConvergeTick({ stateRoot: root, healthRoot: root, now: deps.now, hosts: () => hosts,
      panes: deps.panes, federation: deps.federation, desired: () => -1, weights: fail, openCell: fail, spawn: fail, stop: fail,
      ps: () => '11 1 90\n12 1 90\n13 12 30\n14 1 400' });
    const before = await tick();
    now += policy.hostCap.breachMs - 1;
    const early = await tick();
    now++;
    const after = await tick();
    ctx.recorder.event('placement', { hot: hot.line, routed: routed.line, duplicates: after.duplicates, proposals: after.proposals });
    if (before.proposals.length || early.proposals.length || after.proposals[0]?.host !== gate || !after.duplicates[0]?.includes('2 live panes'))
      return { ok: false, reason: 'breach or duplicate fact', diff: JSON.stringify(after) };
    now = start + policy.hostCap.maxAgeMs + 1;
    const stale = await requestHand();
    return stale.outcome === 'refused' && stale.line.includes('stale') ? { ok: true } : { ok: false, reason: 'stale admission', diff: stale.line };
  },
}];
