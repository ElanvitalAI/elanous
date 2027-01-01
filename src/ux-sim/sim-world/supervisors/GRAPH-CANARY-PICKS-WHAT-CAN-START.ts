// Synthetic conductor inputs; placement and selection run through the shipped entry points.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { bodyWrapLive } from '../../../worker/body-wrap.js';
import type { SimWorldScenario } from '../types.js';

async function placeNamed(root: string, name: string, only: string, o: { hosts?: number; light?: boolean; share?: number; live?: string; ceiling?: string; security?: string; tags?: string[]; lightHosts?: number; rows?: Record<string, object>; atOnce?: string; rounds?: number; inspect?: boolean } = {}) {
  const { hosts = 4, light = true, live = '1', ceiling = '3' } = o, share = o.share ?? 0;
  const state = join(root, name), dir = join(state, 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-23T00:00:00.000Z'), ids = ['A', 'B', 'C', 'D'], loaded = loadFleetConductorPolicy();
  mkdirSync(dir, { recursive: true });
  for (const [key, value] of [['body-wrap.yaml#live', live], ['body-wrap.yaml#only_goal', only], ...(o.atOnce ? [['body-wrap.yaml#next_at_once', o.atOnce] as const] : []), ...(light ? [['capsule-isolation.yaml#capsule.isolation.max_subagent_level', ceiling] as const] : [])] as const) { const r = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: state }); assert.ok(r.ok, r.error); }
  // Missions did better on this class of host, as in the fleet of 12-23: the plan sends every goal to a mission.
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: Object.fromEntries(ids.map(id => [id, { id, title: `${id} \`src/worker/body-wrap.ts\``, done: 'the part is made', version: 'sim', kind: 'implement', world: 'fleet',
    priority: 'P0', route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], goal: 'Make the part in src/worker/body-wrap.ts, shown by src/worker/body-wrap.test.ts', isolationTags: o.tags ?? ['verb:make'], files: [`src/worker/${id}.ts`],
      ...(o.security === id ? { contract: { core: [{ id: 'C1', claim: 'a key', security4: 'secret', proof: { kind: 'sim', ref: 'x', status: 'new' } }] } } : {}), ...o.rows?.[id] }])),
  batches: Object.fromEntries(([['mission', 50], ['capsule', 6]] as const).map(([path, good]) => { const old = Array.from({ length: 100 }, (_, i) => `${path}-${i}`); return [path, { id: path, host: 'old', at: now.toISOString(), finishedAt: now.toISOString(), state: 'harvested', account: null,
    goals: old, executionPath: path, hostClass: 'local', goalKinds: Object.fromEntries(old.map(o => [o, 'implement'])), produced: Object.fromEntries(old.slice(0, good).map((o, i) => [o, `pr:${path === 'mission' ? 1 : 2}${i + 1}`])) }]; })) }));
  const walks: string[] = [], missions: string[] = [], subagents: string[] = [];
  const ports: Partial<ConductorPorts> = { hosts: () => ids.slice(0, hosts).map(i => `pad-${i}`), missionAvailable: () => ({ door: 'native', why: 'sim' }), accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
    ...(light ? { batchHost: (hostname: string) => Number(hostname.at(-1)!.charCodeAt(0)) - 65 < hosts - (o.lightHosts ?? hosts) ? null : { hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 } } : {}),
    launch: (_host, _batch, goals, env, kind) => { (kind === 'subagent' ? subagents : walks).push(...goals.map(g => `${g.id}${bodyWrapLive(g.id!, env) ? '' : ' unwrapped'}`)); return { ok: true, detail: 'sim' }; },
    launchMission: (...sent: unknown[]) => { missions.push(ids.find(id => JSON.stringify(sent).includes(`"id":"${id}"`)) ?? '?'); return (o.rounds ? { ok: false, detail: 'synthetic no seat' } : { ok: true, id: `m${missions.length}` }) as never; } };
  const d = { dir, now, runId: name, ports: ports as ConductorPorts, policy: { ...loaded, placement: { ...loaded.placement, batchGoalsUnmeasured: 1 }, yield: { ...loaded.yield, explorationShare: 0, subagentShare: share } } };
  await runConductorNode('execution', d as never);
  const rounds: unknown[] = [];
  for (let i = 0; i < (o.rounds ?? 1); i++) {
    nodePlace(d as never);
    if (o.rounds) {
      const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
      const a = ledger.goals.A, c = ledger.goals.C;
      rounds.push({ aStatus: a.status, aMissed: a.walkMissed ?? null, aWait: a.wait?.code ?? null, cAsked: !!c.walkAsked, cMissed: c.walkMissed ?? null });
    }
  }
  const goals = o.inspect ? (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; walkAsked?: string; wait?: { code: string } }> }).goals : undefined;
  return { ...(o.rounds ? { rounds } : {}), ...(goals ? { dependencyState: { aAsked: goals.A!.walkAsked ?? null, aWait: goals.A!.wait?.code, cStatus: goals.C!.status } } : {}), walks: walks.sort().join(), missions: missions.length, ...(light ? { subagents: subagents.map(s => share ? s[0] : s).sort().join() } : {}),
    ...(o.lightHosts === 0 ? { waits: (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { wait?: { code: string } }> }).goals.A!.wait?.code } : {}) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-CANARY-PICKS-WHAT-CAN-START',
  title: 'Waiting goals are skipped and a pick yields after two rounds without a seat',
  async run(ctx) {
    const root = ctx.universeRoot;
    const waiting = await placeNamed(root, 'waiting', 'next', { rows: { A: { wait: { since: '2026-12-22T15:00:00.000Z', at: '2026-12-22T23:54:00.000Z', code: 'same-failure', why: 'sim' } } } });
    const dependency = await placeNamed(root, 'dependency', 'next', { rows: { A: { sharedRepairDeps: ['C'] } }, inspect: true });
    const dependencyDone = await placeNamed(root, 'dependency-done', 'next', { rows: { A: { sharedRepairDeps: ['C'] }, C: { status: 'done' } }, inspect: true });
    const firstMiss = await placeNamed(root, 'first-miss', 'next', { rows: { A: { walkAsked: '2026-12-22T23:48:00.000Z', walkMissed: 0 } } });
    const secondMiss = await placeNamed(root, 'second-miss', 'next', { rows: { A: { walkAsked: '2026-12-22T23:48:00.000Z', walkMissed: 1 } } });
    const consecutive = await placeNamed(root, 'consecutive', 'next', { hosts: 1, lightHosts: 0, rounds: 3 });
    ctx.recorder.event('placements', { waiting, dependency, dependencyDone, firstMiss, secondMiss, consecutive });
    assert.deepEqual([dependency.subagents, dependency.dependencyState?.aAsked, dependency.dependencyState?.aWait], ['B', null, 'cause-first'], 'an open goal dependency excludes A from the pick');
    assert.ok(['verified', 'placed'].includes(dependency.dependencyState?.cStatus ?? ''), 'the dependency remains open');
    assert.equal(dependencyDone.subagents, 'A', 'A becomes pickable when its dependency is done');
    assert.deepEqual(consecutive.rounds, [
      { aStatus: 'verified', aMissed: 0, aWait: 'host-room', cAsked: false, cMissed: null },
      { aStatus: 'verified', aMissed: 1, aWait: 'host-room', cAsked: false, cMissed: null },
      { aStatus: 'verified', aMissed: 2, aWait: 'launch-failed', cAsked: true, cMissed: 0 },
    ], 'two consecutive misses in one ledger yield the pick to C');
    assert.deepEqual([waiting.subagents, waiting.walks, waiting.missions], ['B', '', 3], 'a waiting goal is not picked');
    assert.deepEqual([firstMiss.subagents, firstMiss.walks, firstMiss.missions], ['A', '', 3], 'the first missed round retains the pick');
    assert.deepEqual([secondMiss.subagents, secondMiss.walks, secondMiss.missions], ['B', '', 3], 'the second missed round yields to the next goal');
    return { ok: true };
  },
}];
