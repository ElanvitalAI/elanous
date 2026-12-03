// GUARDIAN-FULL-ELAN sim scenes — the REAL guardian pulse (runResidentPulse on the shipped agent.yaml) in a temp universe with a
// temp RES lease ledger, a scripted cloud list, the ONE worker census (WORKER-UNIFY: idle = the census) and recorded mail / child spawns. LLM 0 except the
// self-check scene's fake brain. Expectations are independent literals (OP rule 11) — statuses, rung ids, seats, counts.
// Scenes: 12-03 the VM hands nobody counted (18 idle > 1 h) · the VM organs (flap · creds · stale drain · deleted VM) · S2 local
// full → input cut → VM burst inside the budget ⊕ a child Elan ⊕ the TTL reclaim · S3 budget spent → no VM · one OP card · S14
// every OP line first-class · the shared self-check ⊕ brain (kit/elan-resident) picks a body action that the next pulse runs.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from './body.js';
import { guardianDef, resetGuardianDef } from './def.js';
import type { HostProbe } from './hosts.js';
import { runResidentPulse, type PulseDeps, type PulseReport } from './pulse.js';
import { fireReceiptsPath, fireStatePath, readFireState } from '../kit/fire/index.js';
import { activeClamps, readSwarm, type CloudState } from '../kit/res-organs/index.js';
import { discoverWorkers, type PaneRow, type RegistryWorkerRow } from '../kit/elan-resident/discovery.js';
import { buildWorkerCensus, type WorkerCensus } from '../worker/census.js';
import { loadWorkerProfilePolicy } from '../worker/profile.js';
import { runPulseElan } from '../kit/elan-resident/pulse.js';

const T0 = Date.parse('2026-12-03T02:00:00.000Z');
const at = (m: number) => new Date(T0 + m * 60_000);
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'guardian-full-elan-')); resetGuardianDef(); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); resetGuardianDef(); });

/** The worker ledgers the census joins here: VM hands bound only as seat-registry rows (the pool lists them «no pane») ⊕ panes. */
interface HandLedgers { readonly registry: readonly RegistryWorkerRow[]; readonly panes: readonly PaneRow[] | null }
interface World {
  probes: HostProbe[]; cloud: Map<string, CloudState> | null; ledgers: HandLedgers | null; ready: number;
  caps: Record<string, number>; posts: Array<{ key: string; to: string; body: string }>; spawns: Array<{ template: string; goal: string }>;
}
const resRoot = () => join(dir, 'res');
function world(o: Partial<World> = {}): World {
  return { probes: [{ host: 'host-x', reachable: true, load1: 2, ncpu: 10 }], cloud: new Map(), ledgers: null, ready: 0, caps: { test: 4, impl: 6 }, posts: [], spawns: [], ...o };
}
function writeRes(catalog: unknown[], leases: unknown[]): void {
  mkdirSync(resRoot(), { recursive: true });
  writeFileSync(join(resRoot(), 'host-catalog.json'), JSON.stringify(catalog));
  writeFileSync(join(resRoot(), 'leases.json'), JSON.stringify(leases));
}
// the census the way liveWorkerCensus joins it — the pool lists the bound hands with no pane · the discovery gives them their pane
function census(l: HandLedgers | null, now: Date): WorkerCensus | null {
  if (!l) return null;
  const hands = l.registry.map(r => ({ seat: r.address, home: 'TC', state: 'no-pane' as const }));
  return buildWorkerCensus({ hands, registry: [], policy: loadWorkerProfilePolicy(), census: null, now: now.getTime(),
    discovery: discoverWorkers({ registry: l.registry, panes: l.panes, live: new Set<string>(), isWorker: () => true }) });
}
const leases = (): Array<Record<string, unknown>> => JSON.parse(readFileSync(join(resRoot(), 'leases.json'), 'utf8'));
function deps(w: World, now: Date): PulseDeps {
  const state = join(dir, 'state'); mkdirSync(join(state, 'loop-agents', 'guardian'), { recursive: true });
  writeFileSync(join(state, 'loop-agents', 'guardian', 'hand-pool.json'), JSON.stringify({ waiting: { ready: w.ready } }));
  const memory = fileMemory(state, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const post = (key: string, to: string, body: string): number | null => { if (w.posts.some(p => p.key === key)) return 0; w.posts.push({ key, to, body }); return w.posts.length; };
  return {
    stateRoot: state, now, memory, probes: () => w.probes, fuelSnapshot: () => null, refreshFuel: () => {}, credentials: () => [], scanSecrets: () => [], supervisors: () => [], post,
    heavy: () => ({ view: { now, probes: w.probes, procs: new Map(), registry: new Map(), ready: null, hands: null }, ports: { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} }, close: () => {} }),
    beat: () => {},
    resRoot: () => resRoot(), cloudStates: () => w.cloud, census: () => census(w.ledgers, now),
    spawnElan: (template, goal) => { w.spawns.push({ template, goal }); return { ok: true, line: `pid ${1000 + w.spawns.length}` }; },
    stageCap: (stage) => w.caps[stage] ?? null,
  };
}
const pulse = (w: World, m: number): PulseReport => runResidentPulse(deps(w, at(m)));
const receipts = (): Array<Record<string, unknown>> => {
  const p = fireReceiptsPath(join(dir, 'state'), 'guardian');
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
};
const FIRST_CLASS = () => guardianDef({ fresh: true }).compiled!.voice.door!.firstClass;
const onlyFirstClassToOp = (w: World) => w.posts.filter(p => p.to === 'OP').every(p => FIRST_CLASS().some(f => p.key.startsWith(f)));

describe('GUARDIAN-FULL-ELAN — the real pulse', () => {
  test('12-03 VM hands: 18 hands bound on a cloud host idle 70 min (the pool saw them «no pane») → supply:land fires (hands-idle) inside 5 min · assign proposal to the COS bundle · still idle → one OP card', () => {
    writeRes([{ host: 'cloud-a', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1.1, source: 'discovered' }], []);
    const registry = Array.from({ length: 18 }, (_, i) => ({ address: `HAND-V${i + 1}`, host: 'cloud-a', target: `els:w9:p${i + 1}`, wake: 'els' }));
    const w = world({ ready: 40, cloud: new Map([['cloud-a', 'running']]),
      ledgers: { registry, panes: registry.map((r, i) => ({ address: `cloud-a:w9:p${i + 1}`, host: 'cloud-a', status: { state: 'IDLE', since: T0 - 70 * 60_000 } })) } });
    for (let m = 0; m <= 28; m += 2) pulse(w, m);   // one refractory window (fire_refractory_min 30)
    const fires = receipts().filter(r => r.threshold !== undefined);
    expect(fires.map(f => [f.comp, f.cause])).toEqual([['supply:land', 'hands-idle']]);
    expect(Date.parse(String(fires[0]!.at)) - T0).toBeLessThanOrEqual(5 * 60_000);
    // nobody assigns in this universe → the proposal did not help → the ladder's last rung: one first-class card (never silence)
    expect(receipts().filter(r => r.action).map(r => r.action)).toEqual(['assign-proposal', 'fire-card']);
    expect(w.posts.filter(p => p.to === 'OP').map(p => p.key.slice(0, 26))).toEqual(['fire:guardian:supply:land@']);
    // the proposal waits in the COS bundle (digest_every_min) — not a mail of its own
    expect(readFireState(fireStatePath(join(dir, 'state'), 'guardian', 'neuron')).digest.lines.some(l => l.includes('hands-idle → 제안 DSP:'))).toBe(true);
  });

  test('VM organs: flapping host held · a credentials start failure = one OP card (security) · stale draining closed once the cloud says stopped · a deleted VM leaves the catalog', () => {
    const flaps = [0, 4, 8, 12].map(m => ({ id: `R-host-a-${m}`, host: 'host-a', state: 'failed', requester: 'res-ready-pool', requestedAt: at(m - 20).toISOString(), startedAt: at(m - 20).toISOString(), stoppedAt: at(m - 19).toISOString(), ttlMin: 90 }));
    writeRes([
      { host: 'host-a', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1.1, source: 'discovered' },
      { host: 'host-b', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1.1, source: 'discovered' },
      { host: 'host-c', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1.3, source: 'discovered' },
      { host: 'host-gone', kind: 'cloud', ramGiB: 64, cpu: 8, ratePerHourUsd: 0.7, source: 'discovered' },
    ], [...flaps,
      { id: 'L-host-c-1', host: 'host-c', state: 'failed', requester: 'GATE-DESK', requestedAt: at(-10).toISOString(), note: 'start exit 1 (creds-missing)', failReason: 'creds-missing', ttlMin: 60 },
      { id: 'L-host-b-1', host: 'host-b', state: 'draining', requester: 'GATE-DESK', requestedAt: at(-45).toISOString(), startedAt: at(-40).toISOString(), note: 'stop exit 3', ttlMin: 120 }]);
    const w = world({ cloud: new Map<string, CloudState>([['host-a', 'stopped'], ['host-b', 'stopped'], ['host-c', 'stopped'], ['host-gone', 'absent']]) });
    const r = pulse(w, 0);
    expect(r.kpi.find(k => k.agent === 'vm')?.value).toContain(' · 손볼 것 0 · 보류 2 · 뺌 1 · 낡은 draining 0 · 자식 엘란 0');
    const holds = JSON.parse(readFileSync(join(resRoot(), 'holds.json'), 'utf8')) as Array<{ host: string }>;
    expect(holds.map(h => h.host).sort()).toEqual(['host-a', 'host-c']);
    expect(leases().find(l => l.id === 'L-host-b-1')?.state).toBe('stopped');
    expect((JSON.parse(readFileSync(join(resRoot(), 'host-absent.json'), 'utf8')) as Array<{ host: string }>).map(a => a.host)).toEqual(['host-gone']);
    const op = w.posts.filter(p => p.to === 'OP');
    expect(op.map(p => p.key.split(':').slice(0, 2).join(':'))).toEqual(['guardian-vm-cred:host-c']);
    expect(onlyFirstClassToOp(w)).toBe(true);
  });

  test('S2 one local host full → route-away cannot act → input cut (test 4→3 · impl 6→5) → still hot → VM burst inside the budget · a child Elan · reclaimed at TTL', () => {
    writeRes([{ host: 'host-cheap', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 0.1, source: 'discovered' }], []);
    const w = world({ probes: [{ host: 'host-x', reachable: true, load1: 30, ncpu: 10 }], cloud: new Map([['host-cheap', 'stopped']]) });
    // the burst takes the load off host-x (new work goes to the VM) → the next recovery check sees it recovered
    for (let m = 0; m <= 40; m += 2) { pulse(w, m); if (receipts().some(r => r.action === 'vm-burst')) w.probes = [{ host: 'host-x', reachable: true, load1: 2, ncpu: 10 }]; }
    const acts = receipts().filter(r => r.action).map(r => [r.action, r.ok]);
    expect(acts).toEqual([['route-away', false], ['input-cut', true], ['vm-burst', true]]);
    expect(receipts().filter(r => r.outcome).map(r => r.outcome)).toEqual(['recovered']);
    expect(activeClamps(join(dir, 'state'), at(40).getTime())).toEqual({ test: 3, impl: 5 });
    const g = leases().filter(l => l.requester === 'GUARDIAN');
    expect(g.map(l => [l.host, l.state, l.ttlMin])).toEqual([['host-cheap', 'requested', 120]]);
    expect(w.spawns.map(s => s.template)).toEqual(['vm-burst']);
    expect(readSwarm(join(dir, 'state')).map(c => [c.template, c.host])).toEqual([['vm-burst', 'host-cheap']]);
    // the lease graph made it active · the child never gave it back → TTL 120 + grace 15 → the vm sub returns it
    const all = leases(); const i = all.findIndex(l => l.requester === 'GUARDIAN');
    all[i] = { ...all[i], state: 'active', startedAt: all[i]!.requestedAt };
    writeFileSync(join(resRoot(), 'leases.json'), JSON.stringify(all));
    pulse(w, 170);
    expect(leases().find(l => l.requester === 'GUARDIAN')?.requesterDone).toBe(true);
    expect(readSwarm(join(dir, 'state'))[0]!.reclaimedAt).toBe(at(170).toISOString());
    expect(w.posts.filter(p => p.to === 'OP')).toHaveLength(0);
  });

  test('S3 the month cap is spent → no VM · input cut only · exactly one first-class OP card (the ladder\'s last)', () => {
    writeRes([{ host: 'host-cheap', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 0.1, source: 'discovered' }],
      [{ id: 'L-big-1', host: 'host-big', state: 'stopped', requester: 'OP', requestedAt: '2026-12-01T00:00:00.000Z', startedAt: '2026-12-01T00:00:00.000Z', stoppedAt: '2026-12-03T00:00:00.000Z', ratePerHourUsd: 1000, ttlMin: 2880 }]);
    const w = world({ probes: [{ host: 'host-x', reachable: true, load1: 30, ncpu: 10 }], cloud: new Map([['host-cheap', 'stopped']]) });
    for (let m = 0; m <= 40; m += 2) pulse(w, m);
    const acts = receipts().filter(r => r.action).map(r => [r.action, r.ok]);
    expect(acts.slice(0, 4)).toEqual([['route-away', false], ['input-cut', true], ['vm-burst', false], ['fire-card', true]]);
    expect(leases().filter(l => l.requester === 'GUARDIAN')).toHaveLength(0);
    expect(w.spawns).toHaveLength(0);
    const op = w.posts.filter(p => p.to === 'OP');
    expect(op).toHaveLength(1);
    expect(op[0]!.key.startsWith('fire:guardian:host:host-x@')).toBe(true);
    expect(onlyFirstClassToOp(w)).toBe(true);
  });

  test('shared self-check ⊕ brain (kit/elan-resident): every sub green while 3 VM hands idle 70 min next to ready cells → after 20 min one contradiction ⊕ one brain pick → the next pulse runs it (DSP request)', async () => {
    writeRes([{ host: 'cloud-a', kind: 'cloud', ramGiB: 128, cpu: 16, ratePerHourUsd: 1.1, source: 'discovered' }], []);
    const registry = [1, 2, 3].map(i => ({ address: `HAND-V${i}`, host: 'cloud-a', target: `els:w9:p${i}`, wake: 'els' }));
    const w = world({ ready: 9, cloud: new Map([['cloud-a', 'running']]),
      ledgers: { registry, panes: registry.map((r, i) => ({ address: `cloud-a:w9:p${i + 1}`, host: 'cloud-a', status: { state: 'IDLE', since: T0 - 70 * 60_000 } })) } });
    const spec = guardianDef({ fresh: true }).compiled!.elan!;
    let turns = 0;
    const organDeps = { agentId: 'guardian', existence: '연방의 몸을 지킨다', brain: () => ({ complete: async () => { turns++; return { text: '{"picks":[{"action":"assign-proposal","target":"supply:land","why":"VM 손 3 쉼"}]}', model: 'test/apex' }; } }) };
    const organs = async (r: PulseReport, m: number) => runPulseElan(spec, organDeps, { agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', now: at(m),
      kpi: { name: 'subs_kpi_breached', target: 0, dir: 'at_most', unit: '서브' }, value: 0, facts: r.elan!.facts, facet: r.elan!.facet, acted: {}, actions: ['assign-proposal', 'flap-hold'] }, join(dir, 'state'));
    const first = await organs(pulse(w, 0), 0);
    expect([first.picks.length, first.incidents.length, turns]).toEqual([0, 0, 0]);
    const second = await organs(pulse(w, 22), 22);
    expect(turns).toBe(1);
    expect(second.kpi).toBe(3);
    expect(second.incidents.map(i => i.key)).toEqual(['elan-contradiction:guardian:kpi-met-but-demand+acted-0']);
    expect(second.picks.map(p => `${p.action} ${p.target}`)).toEqual(['assign-proposal supply:land']);
    const next = pulse(w, 24);
    expect(next.elan!.ranPicks.map(l => l.slice(0, 42))).toEqual(['assign-proposal supply:land → ok DSP 배정 요청']);
    expect(w.posts.some(p => p.to === 'DSP' && p.body.startsWith('[수호자 · 엘란 두뇌 → DSP]'))).toBe(true);
  });
});
