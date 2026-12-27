// SIM-WORLD machine-infra · RESOURCE-FACTS-FROM-LEDGER (대표 11-27 «머신들도 원장에 의해서 라우팅되게» · «시뮬레이션 월드에서
//다 충분히 검증»). Each scenario writes REAL lease-ledger lines (world-actor rows — what the guardian/OP/RES write) or a
// REAL policy file under ctx.universeRoot, then asks every REAL caller on main again — the kit (`pickHost` · `hostsFor` ·
// `eln world facts get`) and the migrated call sites (land-graph retry rotation · throughput controller · RES policy ·
// ops dashboard). Only the outside is faked: host load probes (no ssh) and the clock.
// No real ledger, policy or state is opened: the facts paths point into the universe (RESOURCE_FACTS_* · restored after).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostProbe } from '../../../guardian-agent/hosts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { hostsFor, pickHost, type RoutePurpose } from '../../../kit/resource-facts/route.js';
import { liveHostSpreadPolicy } from '../../../kit/resource-facts/host-spread.js';
import { defaultRetryHosts, tscHostsFor } from '../../../land-graph/red-receipt.js';
import { retryHosts } from '../../../cli/land-graph-cli.js';
import { pregateHosts } from '../../../loops/throughput-controller-live.js';
import { resolveResPolicy } from '../../../res-policy/policy.js';
import { dashboardHosts } from '../../../ops-dashboard/operating-dashboard.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { preapprovalLine } from '../../../seat/resource-preapproval.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof detail === 'string' ? detail : JSON.stringify(detail) });

interface Universe { ledger: string; policy: string; root: string; write(host: string, extra: Record<string, unknown>, by?: string): void; policyFile(body: unknown): void }

/** Points the facts at the universe for the scenario body and restores the process env afterwards (never the real ledger). */
async function inUniverse(ctx: SimWorldScenarioContext, body: (u: Universe) => SimWorldScenarioOutcome | Promise<SimWorldScenarioOutcome>): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'resource-facts');
  mkdirSync(root, { recursive: true });
  const u: Universe = {
    root, ledger: join(root, 'events.jsonl'), policy: join(root, 'policy.json'),
    write(host, extra, by = 'loop:guardian') {
      recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by, actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', ...extra } }], u.ledger);
      resetResourceFactsCache(); // = the 30 s TTL elapsed
      ctx.recorder.event('ledger-line', { host, by, ...extra });
    },
    policyFile(b) { writeFileSync(u.policy, typeof b === 'string' ? b : JSON.stringify(b)); resetResourceFactsCache(); ctx.recorder.event('policy-edit', { body: typeof b === 'string' ? b.slice(0, 40) : b }); },
  };
  const saved = { ledger: process.env.RESOURCE_FACTS_LEDGER, policy: process.env.RESOURCE_FACTS_POLICY };
  process.env.RESOURCE_FACTS_LEDGER = u.ledger; process.env.RESOURCE_FACTS_POLICY = u.policy;
  resetResourceFactsCache();
  try { return await body(u); } finally {
    if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
    if (saved.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = saved.policy;
    resetResourceFactsCache();
  }
}

// The outside: load per core from a fixed table (msb1 idlest so it is the hardest host to make callers stop picking).
const LOAD: Record<string, number> = { 'msb1': 0.5, minim5: 3, mbp: 4, 'minih': 5 }; // Source: R-TST36 synthetic per-host load fixture
const probe = (h: string): HostProbe => ({ host: h, reachable: true, load1: LOAD[h] ?? 1, ncpu: 10, diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb });
/** Every caller → the hosts it would use now. The seat preapproval list is no caller: it says who needs an approval (preapproved-hosts-fail-closed.ts). */
function callers(_seatRoot: string): Record<string, readonly string[]> {
  const pick = (p: RoutePurpose) => { const r = pickHost(p, { probe, leaseFull: new Set() }); return r.host ? [r.host] : []; };
  return {
    'kit pickHost(pregate)': pick('pregate'),
    'kit pickHost(tsc)': pick('tsc'),
    'kit pickHost(review)': pick('review'),
    'kit hostsFor(full-gate)': hostsFor('full-gate'),
    'eln world facts get hosts.pregate': factGet(resourceFacts(), 'hosts.pregate', probe) as string[],
    'land-graph defaultRetryHosts': defaultRetryHosts(),
    'land-graph tscHostsFor': tscHostsFor(0).split(' '),
    'land-graph retryHosts(configured)': retryHosts({ retryHosts: ['msb1', 'minim5', 'mbp'] }),
    'throughput pregateHosts': pregateHosts(probe),
    'res-policy preApprovedTestHosts': resolveResPolicy(undefined).preApprovedTestHosts,
    'ops dashboard hosts': dashboardHosts(probe),
  };
}
const holding = (seatRoot: string, host: string) => Object.entries(callers(seatRoot)).filter(([, hs]) => hs.includes(host)).map(([k]) => k).sort();
/** Callers whose candidate set holds `host` by default (pickHost only when it would win). */
const EVERY_MSB1 = (seatRoot: string) => holding(seatRoot, 'msb1');

const unhealthy: SimWorldScenario = {
  id: 'RF-UNHEALTHY', title: 'the guardian marks msb1 unhealthy → every caller stops picking it; healthy again → every caller has it back',
  run: (ctx) => inUniverse(ctx, async (u) => {
    const seat = join(u.root, 'seat-state');
    for (const host of Object.keys(LOAD)) u.write(host, { meta: { health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    const pool = { hosts: ['msb1'], scope: '', source: 'scenario' };
    const mail = async () => {
      let body = '';
      const deps: SeatAssignDeps = {
        now: () => new Date(), coordinators: () => ({ hq: 'OP', spaces: [] }),
        federationSeats: () => new Set(['OP', 'HAND']),
        findCell: () => ({ version: '0.4.25', item: { id: 'RF-UNHEALTHY', title: 'resource facts', status: 'yellow', owner: 'OP', priority: 'P1', body: '', doneCriterion: 'healthy mail', updatedAt: new Date().toISOString(), updatedBy: 'OP' } }),
        writers: () => [], assign: () => ({ from: 'OP', outcome: 'assigned' }),
        post: m => { body = m.body; return { id: 1 }; }, wake: async () => ({ result: 'injected' }), pool: () => pool, log: () => {},
      };
      const result = await seatAssign({ seat: 'HAND', cellId: 'RF-UNHEALTHY', actor: 'OP' }, deps);
      if (!result.ok || !body) throw new Error('seat assignment did not post mail');
      return body;
    };
    const beforeLine = await mail();
    const before = EVERY_MSB1(seat);
    if (before.length !== Object.keys(callers(seat)).length) return fail('msb1 not used by every caller at start', before);
    u.write('msb1', { meta: { health: 'unhealthy', healthNote: 'load 135/32 · ssh flaps' } });
    const during = holding(seat, 'msb1');
    const duringLine = await mail();
    const skip = pickHost('pregate', { probe, leaseFull: new Set() }).skipped.find(s => s.host === 'msb1')?.why;
    u.write('msb1', { meta: { health: 'healthy' } });
    const after = holding(seat, 'msb1');
    const afterLine = await mail();
    ctx.recorder.event('rf-unhealthy', { during, skip, after: after.length, beforeLine, duringLine, afterLine });
    return beforeLine.includes('msb1') && !duringLine.includes('msb1') && afterLine.includes('msb1') && during.length === 0 && skip === 'unhealthy (load 135/32 · ssh flaps)' && after.length === before.length ? { ok: true } : fail('a caller kept an unhealthy host', { during, skip, after, beforeLine, duringLine, afterLine });
  }),
};

const maintenance: SimWorldScenario = {
  id: 'RF-MAINTENANCE', title: 'minim5 under maintenance (owner declares it off · RES reserves it in the policy file) → gone from every caller; back after',
  run: (ctx) => inUniverse(ctx, (u) => {
    const seat = join(u.root, 'seat-state');
    for (const host of Object.keys(LOAD)) u.write(host, { meta: { health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    const all = Object.keys(callers(seat)).filter(k => !k.startsWith('kit pickHost')); // pickHost picks the idlest (msb1)
    const pool = { hosts: ['minim5', 'msb1'], scope: '', source: 'scenario' };
    u.write('minim5', { declaredState: 'off' }, 'RES');
    const offLine = preapprovalLine(pool);
    const off = holding(seat, 'minim5');
    u.write('minim5', { declaredState: 'live' }, 'RES');
    u.policyFile({ hosts: { minim5: { health: 'reserved', note: 'maintenance window 11-27 13:00' } } });
    const reserved = holding(seat, 'minim5');
    const reservedLine = preapprovalLine(pool);
    u.policyFile({});
    const back = holding(seat, 'minim5');
    const backLine = preapprovalLine(pool);
    u.write('msb1', { meta: { health: 'unhealthy' } });
    const unhealthyLine = preapprovalLine(pool);
    u.write('minim5', { meta: { health: 'unhealthy' } });
    const allUnhealthyLine = preapprovalLine(pool);
    u.write('minim5', { meta: { health: 'healthy' } });
    u.write('msb1', { meta: { health: 'healthy' } });
    const recoveredLine = preapprovalLine(pool);
    writeFileSync(u.ledger, '{"event":"world-actor", broken\n\u0000\n');
    resetResourceFactsCache();
    const unreadableLine = preapprovalLine(pool);
    ctx.recorder.event('rf-maintenance', { off, reserved, back, offLine, reservedLine, backLine, unhealthyLine, recoveredLine, unreadableLine });
    if (offLine.includes('minim5') || !offLine.includes('inactive') || reservedLine.includes('minim5') || !reservedLine.includes('reservation') || !backLine.includes('minim5') || unhealthyLine.includes('msb1') || !unhealthyLine.includes('health') || !recoveredLine.includes('msb1') || allUnhealthyLine.includes('minim5') || allUnhealthyLine.includes('msb1') || !allUnhealthyLine.includes('check with RES') || unreadableLine.includes('msb1') || unreadableLine.includes('minim5') || unreadableLine !== 'resources: could not read host facts — ask RES before running') return fail('preapproval guidance did not reflect availability', { offLine, reservedLine, backLine, unhealthyLine, recoveredLine, unreadableLine });
    return off.length === 0 && reserved.length === 0 && all.every(k => back.includes(k)) ? { ok: true } : fail('maintenance host still routed', { off, reserved, back, all });
  }),
};

const paidNotApproved: SimWorldScenario = {
  id: 'RF-PAID-NOT-APPROVED', title: 'a paid VM is never routed — burst included — until OP approves it in the registry; approved → local still first; revoked → gone',
  run: (ctx) => inUniverse(ctx, (u) => {
    const seat = join(u.root, 'seat-state');
    for (const host of Object.keys(LOAD)) u.write(host, { meta: { health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    u.write('gcp2', { meta: { roles: ['test', 'gate', 'burst'], paid: true, health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    const pre = holding(seat, 'gcp2');
    const burstNoFlag = hostsFor('burst');
    u.write('gcp2', { meta: { paidApproved: true } }, 'OP');
    const approved = hostsFor('pregate', { probe });
    const stillLocal = pickHost('pregate', { probe: (h) => (h === 'gcp2' ? { host: h, reachable: true, load1: 0, ncpu: 64 } : probe(h)), leaseFull: new Set() }).host;
    u.write('gcp2', { meta: { paidApproved: false } }, 'OP');
    const revoked = holding(seat, 'gcp2');
    const burst = hostsFor('burst');
    ctx.recorder.event('rf-paid', { pre, burstNoFlag, approved, stillLocal, revoked, burst });
    return pre.length === 0 && burstNoFlag.length === 0 && approved.includes('gcp2') && stillLocal === 'msb1' && revoked.length === 0 && burst.length === 0
      ? { ok: true } : fail('paid VM routed without approval', { pre, burstNoFlag, approved, stillLocal, revoked, burst });
  }),
};

const ledgerDown: SimWorldScenario = {
  id: 'RF-LEDGER-DOWN', title: 'corrupt ledger and policy → no routing without a readable registry, default warning and no throw',
  run: (ctx) => inUniverse(ctx, (u) => {
    const seat = join(u.root, 'seat-state');
    writeFileSync(u.ledger, '{"event":"world-actor", broken\n\u0000\n');
    u.policyFile('{not json');
    let threw: string | null = null; let got: Record<string, readonly string[]> = {};
    try { got = callers(seat); } catch (e) { threw = (e as Error).message; }
    const f = resourceFacts();
    const empty = Object.entries(got).filter(([, hs]) => hs.length === 0).map(([k]) => k);
    const hq = holding(seat, 'mshq');
    ctx.recorder.event('rf-ledger-down', { threw, warnings: f.warnings, empty, hq });
    return threw === null && f.registryRead === false && empty.length === 10 && got['land-graph tscHostsFor']?.join() === '' && hq.length === 0 && f.warnings.some(w => w.startsWith('default used')) && f.warnings.some(w => w.includes('unreadable'))
      ? { ok: true } : fail('ledger down broke a caller', { threw, warnings: f.warnings, empty, hq });
  }),
};

const ledgerMissingThenBack: SimWorldScenario = {
  id: 'RF-LEDGER-RECOVERS', title: 'no ledger at all → defaults; the guardian writes its first host rows → the ledger wins (roles · a new host joins) without a restart',
  run: (ctx) => inUniverse(ctx, (u) => {
    const seat = join(u.root, 'seat-state');
    const cold = resourceFacts();
    const coldOk = cold.sources.join() === 'default' && cold.warnings.some(w => w.startsWith('world ledger missing'));
    for (const host of Object.keys(LOAD)) u.write(host, { meta: { health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    u.write('studio9', { meta: { roles: ['test', 'gate', 'review', 'hand'], priority: 0, ncpu: 24, health: 'healthy', diskFreeMb: liveHostSpreadPolicy().minDiskFreeMb, factsAt: new Date().toISOString() } });
    u.write('minih', { meta: { roles: ['hand'] } });
    const warm = resourceFacts();
    const joined = holding(seat, 'studio9');
    const minihGate = hostsFor('pregate', { probe }).includes('minih');
    ctx.recorder.event('rf-ledger-recovers', { coldOk, sources: warm.sources, joined, minihGate });
    return coldOk && warm.sources.includes('ledger') && joined.includes('throughput pregateHosts') && joined.includes('res-policy preApprovedTestHosts') && joined.includes('kit pickHost(pregate)') === false && !minihGate
      ? { ok: true } : fail('ledger rows did not take over from defaults', { coldOk, sources: warm.sources, joined, minihGate });
  }),
};

const allOut: SimWorldScenario = {
  id: 'RF-ALL-OUT', title: 'every gate host marked unhealthy → pickHost says «no host» with a reason per host (callers wait, nothing lands on HQ or an unapproved VM)',
  run: (ctx) => inUniverse(ctx, (u) => {
    for (const h of ['mshq', 'aws1', 'aws2', 'gcp1']) u.write(h, { meta: { health: 'healthy' } });
    for (const h of ['minim5', 'mbp', 'msb1', 'minih']) u.write(h, { meta: { health: 'unhealthy', healthNote: 'drill' } });
    const r = pickHost('pregate', { probe, leaseFull: new Set() });
    const lists = { pregate: hostsFor('pregate', { probe }), throughput: pregateHosts(probe) };
    ctx.recorder.event('rf-all-out', { host: r.host, why: r.why, lists });
    return r.host === null && r.why.startsWith('no host for pregate') && r.skipped.some(s => s.host === 'mshq' && s.why === 'no role gate') && r.skipped.some(s => s.host === 'aws1' && s.why === 'paid VM not approved') && lists.pregate.length === 0 && lists.throughput.length === 0
      ? { ok: true } : fail('all-out world still routed somewhere', { r, lists });
  }),
};

export const simWorldScenarios: readonly SimWorldScenario[] = [unhealthy, maintenance, paidNotApproved, ledgerDown, ledgerMissingThenBack, allOut];
