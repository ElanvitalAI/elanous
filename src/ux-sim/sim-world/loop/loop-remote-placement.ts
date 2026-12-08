// LOOP-RUN-REMOTE-WORKER ② — placement of loop-run nodes: heavy kinds → a remote worker chosen by the real resource-facts
// router (pickHost · eligibility · probe · spread), light kinds stay on HQ, no eligible remote = defer (never HQ instead).
// Real policy file · real router · synthetic host facts and probes.
import { readFileSync } from 'node:fs';
import { pickHost } from '../../../kit/resource-facts/route.js';
import type { HostFact, ResourceFacts } from '../../../kit/resource-facts/types.js';
import { loadLoopRunRemotePolicy, loopRunRemotePolicyPath, parseLoopRunRemotePolicy, placeLoopNode, type LoopNodePlacement } from '../../../loops/loop-run-remote.js';
import type { SimWorldScenario } from '../types.js';

// The kinds a loop graph run carries (harness node kinds) — 30 graphs, mixed heavy and light nodes. The expectation is the
// cell's spec, independent of the policy file under test: model/agent work goes remote, judgment and ledger work stays home.
// Cell spec: agent · llm · tool · subgraph go remote — harness names: llm = prompt · tool = capability. judge is a judgment node (HQ).
const KINDS = ['gate', 'decision', 'observe', 'agent', 'prompt', 'capability', 'judge', 'subgraph', 'memory', 'git'] as const;
const SPEC_HEAVY: ReadonlySet<string> = new Set(['agent', 'prompt', 'capability', 'subgraph']);

// The router reads only the host rows and warnings of the facts (pickHost) — the rest of ResourceFacts is not in play here.
function facts(hosts: readonly HostFact[]): ResourceFacts {
  return { hosts, warnings: [] } as unknown as ResourceFacts;
}
const host = (name: string, partial: Partial<HostFact> = {}): HostFact => ({
  host: name, roles: ['test', 'gate'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 16, note: null, source: 'ledger', ...partial,
} as HostFact);

/** Run 30 graphs × their nodes through placement; the router sees each placement as one more in-flight job on its host. */
function burst(reachable: boolean) {
  const loaded = loadLoopRunRemotePolicy();
  const world = facts([host('hq-box', { hq: true, roles: ['test', 'gate'] }), host('gate-a'), host('gate-b'), host('gate-c')]);
  const inflight: Record<string, number> = {};
  const pick = (purpose: Parameters<typeof pickHost>[0]) => pickHost(purpose, {
    facts: world, leaseFull: new Set(), recordDispatch: false, inflight: { ...inflight }, capacities: {},
    probe: (h) => ({ host: h, reachable, load1: 1, ncpu: 16, diskFreeMb: 50_000, ...(reachable ? {} : { why: 'ssh timeout (injected)' }) }),
  });
  const rows: LoopNodePlacement[] = [];
  for (let g = 0; g < 30; g++) {
    for (const kind of KINDS.slice(0, 3 + (g % (KINDS.length - 2)))) {
      const p = placeLoopNode(kind, loaded.policy, pick);
      if (p.place === 'remote') inflight[p.host] = (inflight[p.host] ?? 0) + 1;
      rows.push(p);
    }
  }
  return { loaded, rows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-REMOTE-HEAVY-NODES',
  title: '30 graphs: heavy nodes are placed on remote workers spread by the router, light nodes stay on HQ, HQ is never a remote host',
  async run(ctx) {
    const { loaded, rows } = burst(true);
    if (!loaded.policy) return { ok: false, reason: 'shipped loop-run-remote.yaml did not parse', diff: loaded.errors.join(' · ') };
    const heavy = rows.filter((r) => SPEC_HEAVY.has(r.kind));
    const light = rows.filter((r) => !SPEC_HEAVY.has(r.kind));
    const perHost: Record<string, number> = {};
    for (const r of heavy) if (r.place === 'remote') perHost[r.host] = (perHost[r.host] ?? 0) + 1;
    ctx.recorder.event('loop-remote.placement', { heavy: heavy.length, light: light.length, perHost });
    const seen = new Set(heavy.map((r) => r.kind));
    if ([...SPEC_HEAVY].some((k) => !seen.has(k))) return { ok: false, reason: 'the burst did not exercise every heavy kind', diff: JSON.stringify([...seen]) };
    if (!heavy.length || !heavy.every((r) => r.place === 'remote')) return { ok: false, reason: 'a heavy node was not placed remotely', diff: JSON.stringify(heavy.filter((r) => r.place !== 'remote').slice(0, 3)) };
    if (!light.every((r) => r.place === 'hq')) return { ok: false, reason: 'a light node left HQ', diff: JSON.stringify(light.filter((r) => r.place !== 'hq').slice(0, 3)) };
    if (perHost['hq-box']) return { ok: false, reason: 'the HQ host was used as a remote worker', diff: JSON.stringify(perHost) };
    const counts = Object.values(perHost);
    if (counts.length < 3 || Math.max(...counts) - Math.min(...counts) > 1) return { ok: false, reason: 'heavy nodes were not spread across the remote workers', diff: JSON.stringify(perHost) };
    return { ok: true };
  },
}, {
  id: 'LOOP-REMOTE-UNREACHABLE',
  title: 'Every remote worker unreachable: heavy nodes are deferred with the router reason — none runs on HQ instead',
  async run(ctx) {
    const { loaded, rows } = burst(false);
    if (!loaded.policy) return { ok: false, reason: 'shipped loop-run-remote.yaml did not parse', diff: loaded.errors.join(' · ') };
    const heavy = rows.filter((r) => SPEC_HEAVY.has(r.kind));
    ctx.recorder.event('loop-remote.unreachable', { heavy: heavy.length, sample: heavy[0] });
    if (!heavy.length || !heavy.every((r) => r.place === 'defer' && r.why.includes('unreachable'))) return { ok: false, reason: 'an unreachable fleet did not defer heavy nodes with the reason', diff: JSON.stringify(heavy.filter((r) => r.place !== 'defer' || !r.why.includes('unreachable')).slice(0, 3)) };
    if (!rows.filter((r) => !SPEC_HEAVY.has(r.kind)).every((r) => r.place === 'hq')) return { ok: false, reason: 'light nodes stopped running while remotes were down', diff: 'light' };
    return { ok: true };
  },
}, {
  id: 'LOOP-REMOTE-POLICY-REFUSED',
  title: 'A malformed or misspelled placement policy is refused with every reason · a crashing router defers with its reason',
  async run(ctx) {
    const shipped = readFileSync(loopRunRemotePolicyPath(), 'utf8');
    const broken = parseLoopRunRemotePolicy(shipped.replace(/route_purpose: \w+/, 'route_purpose: hq-anything').replace(/kinds: \[[^\]]*\]/, 'kinds: []'));
    const typo = parseLoopRunRemotePolicy(shipped.replace(/kinds: \[[^\]]*\]/, 'kinds: [agen, "", subgraph]'));
    ctx.recorder.event('loop-remote.refused', { errors: broken.errors, typo: typo.errors });
    if (broken.policy || broken.errors.length !== 2) return { ok: false, reason: 'a malformed policy was accepted or under-reported', diff: JSON.stringify(broken) };
    if (typo.policy || !typo.errors.some((e) => e.includes('«agen»')) || !typo.errors.some((e) => e.includes('empty'))) return { ok: false, reason: 'a misspelled node kind was accepted', diff: JSON.stringify(typo) };
    // Terra #44186: an HQ-only kind (gate · judge) listed as remote is refused with its name — gate never leaves HQ.
    const gateRemote = parseLoopRunRemotePolicy(shipped.replace(/kinds: \[[^\]]*\]/, 'kinds: [agent, gate, judge]'));
    ctx.recorder.event('loop-remote.hq-only', { errors: gateRemote.errors });
    if (gateRemote.policy || !gateRemote.errors.some((e) => e.includes('«gate» is HQ-only')) || !gateRemote.errors.some((e) => e.includes('«judge» is HQ-only'))) return { ok: false, reason: 'an HQ-only kind was accepted as remote', diff: JSON.stringify(gateRemote) };
    const loaded = loadLoopRunRemotePolicy();
    const thrown = placeLoopNode('agent', loaded.policy, () => { throw new Error('router crashed (injected)'); });
    if (thrown.place !== 'defer' || !thrown.why.includes('router crashed')) return { ok: false, reason: 'a crashing picker did not defer with its reason', diff: JSON.stringify(thrown) };
    const placed = placeLoopNode('agent', broken.policy, () => { throw new Error('picker must not run without a policy'); });
    if (placed.place !== 'hq' || !placed.why.includes('invalid')) return { ok: false, reason: 'no-policy placement is not the visible HQ fallback', diff: JSON.stringify(placed) };
    return { ok: true };
  },
}];
