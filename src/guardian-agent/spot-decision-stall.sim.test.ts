import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../kit/gate-desk/capacity.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../loops/trigger-registry.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import { parse } from 'yaml';
import { setOpsValue } from '../kit/ops-values/door.js';
import { readResBudget } from '../res-graphs/spend.js';
import { liveDeps, loadSpotPolicy } from '../res-graphs/spot-workers.js';
import { wakeSpotWorkers } from '../kit/gate-desk/spot-wake.js';

const repo = resolve(import.meta.dir, '../..');
const cap = loadSpotPolicy(undefined, mkdtempSync(join(tmpdir(), 'no-ledger-'))).scaleUp.scaleSlotsMax;   // the file's own value
const MONTH = readResBudget()!;
const graph = 'guardian-spot-workers';
const now = new Date('2026-12-15T01:00:00Z'); // outside the graph's cron minute
const cleanup: Array<() => void> = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });

function scene(needSlots: number, monthSpendUsd = 0, quota: number | (() => number) = 100, held = 0) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-standing-'));
  const req: RequestRow = { v: 1, id: 'desk-1', type: 'request', kind: 'scale-up', at: '2026-12-15T00:59:00Z',
    by: 'GATE-DESK', why: 'queue', lane: 'test-run', slots: 3, ttlMin: 10, expiresAt: '2026-12-15T01:09:00Z',
    reason: { queued: 30, oldestAgeMin: 5, estMin: 3, targetMin: 10, running: 0, room: 0, needSlots } };
  const answer = decideCapacity({ rows: [req], nowMs: now.getTime(), planCapSlots: cap,
    policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')),
    candidates: [], leases: [], failures: [], spend: { estKrw: 0, capKrw: MONTH.monthlyCapKrw, usdKrw: MONTH.usdKrw } },
  { requestLease: () => { throw Error('unexpected lease'); }, releaseLease: () => {}, card: () => 'unexpected' });
  const op: string[] = [];
  const w = spotWorld(root, { now, monthSpendUsd, monthlyKrw: MONTH.monthlyCapKrw * 2, // looser than res-budget so only the canonical cap can block
    quotaAvailable: () => typeof quota === 'number' ? quota : quota(),
    deskRows: () => held ? [req, ...answer.rows, { ...answer.room, lanes: {
      [req.lane]: [{ host: req.id, leaseId: 'occupied', slots: held, freeSlots: 0, grantedAt: req.at, expiresAt: null }],
    } }] : [req, ...answer.rows], askOp: (_, detail) => op.push(detail) });
  cleanup.push(() => { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); });
  return { root, w, op, answer };
}

test('no candidate → pulse wakes the real trigger → one guarded spot launch and receipt in one tick', async () => {
  const { root, w, op, answer } = scene(3);
  const db = openTriggerRegistry(root);
  try {
    registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
    // Settle the prior cron window before the desk refusal arrives.
    await tickTriggers(db, { now: () => new Date('2026-12-15T00:57:00Z'), vars: { stateRoot: root, seatState: join(root, 'seat') },
      scheduleAction: async () => {}, postCard: async () => 'sim', runGraph: async (_, __, runId) => ({ status: 'done', runId }) });
    expect(wakeSpotWorkers(root, answer.responses, now)?.window).toBe(now.toISOString());
    expect(wakeSpotWorkers(root, answer.responses, now)).toBeNull();
    const paths: string[][] = [];
    await tickTriggers(db, { now: () => now, vars: { stateRoot: root, seatState: join(root, 'seat') },
      scheduleAction: async () => {}, postCard: async () => 'sim', runGraph: async (decl, _, runId) => {
        if (decl.graphId !== graph) throw Error(decl.graphId);
        paths.push(await w.walk(graph));
        return { status: 'done', runId };
      } });
    expect(paths).toEqual([['facts', 'guard', 'launch', 'report', 'done', 'prepare', 'done']]);
    expect(w.calls.filter(x => x.startsWith('launch:'))).toHaveLength(1);
    expect(w.events().filter(e => e.kind === 'launch')).toMatchObject([{ decidedBy: 'standing', requestIds: ['desk-1'], market: 'spot', instanceId: 'i-spot-aws-sim-1' }]);
    expect(w.fleet().workers[0]?.state).toBe('ready');
    w.tick(1);
    await w.walk(graph);
    expect(w.calls.filter(x => x.startsWith('launch:'))).toHaveLength(1);
    expect(op).toEqual([]);
  } finally { db.close(); }
}, 30_000);

test('runaway budget pace asks OP and never launches', async () => {
  const { w } = scene(3, 2_000_000);
  const messages: string[] = [];
  await w.walk(graph, { ...w.deps(), askOp: key => { messages.push(key); } });
  expect(w.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
  expect(messages).toEqual(['guardian-spot-budget-2026-12-15']);
}, 30_000);

test('the desk asks again while the round reads prices: the round goes on with the new id and need; an ask filled meanwhile ends it', async () => {
  const per = loadSpotPolicy().demand.slotsPerWorker, later = new Date(+now + 60_000);
  const round = async (need: number, answer?: 'refused' | 'approved') => {
    let pricing = false;
    const { w } = scene(per * 2, 0, () => { pricing = true; return 100; }), d = w.deps(), rows = d.deskRows!(), first = rows.find((r): r is RequestRow => r.type === 'request')!;
    const again: RequestRow = { ...first, id: 'desk-2', at: later.toISOString(), reason: { ...first.reason, needSlots: need } };
    const reply = { ...rows.find(r => r.type === 'response')!, id: 'answer-2', requestId: again.id, at: again.at, ...(answer === 'approved' ? { decision: answer, grantedSlots: again.slots } : {}) } as typeof rows[number];
    await w.walk(graph, { ...d, readyClock: () => pricing ? later : d.now, deskRows: () => pricing ? [...rows, again, ...(answer ? [reply] : [])] : rows });
    const of = (kind: string) => w.events().filter(e => e.kind === kind);
    return { spots: w.calls.filter(x => x.startsWith('launch:')).length, ids: [...new Set(of('launch').flatMap(e => e.requestIds as string[]))], denied: of('guard-deny').map(e => e.deny) };
  };
  expect(await round(per * 2)).toEqual({ spots: 2, ids: ['desk-2'], denied: [] });              // still waiting for its answer
  expect(await round(per)).toMatchObject({ spots: 1, ids: ['desk-2'] });                        // the need went down meanwhile
  expect(await round(per * 2, 'refused')).toEqual({ spots: 2, ids: ['desk-2'], denied: [] });   // answered after the round began
  for (const r of [await round(0), await round(per * 2, 'approved')]) expect(r).toEqual({ spots: 0, ids: [], denied: ['the desk needs no more'] });
}, 60_000);

for (const [need, spend, reason] of [[3, 0, 'scale_slots_max'], [3, MONTH.monthlyCapKrw / MONTH.usdKrw + 1, 'budget']] as const) {
  test(`outside standing approval: ${reason} → OP, no launch`, async () => {
    const { w, op } = scene(need, spend, 100);
    if (reason === 'scale_slots_max') seed(w, [Math.floor(cap / w.deps().policy.demand.slotsPerWorker), 'spot', 'ready']);
    expect(await w.walk(graph)).toEqual(['facts', 'guard', 'report', 'done']);
    expect(op).toHaveLength(1);
    expect(op[0]).toContain(reason);
    expect(w.calls.some(x => x.startsWith('launch:'))).toBe(false);
  });
}

test('zero need and quota exhaustion do not ask OP or start a worker', async () => {
  const zero = scene(0);
  expect(wakeSpotWorkers(zero.root, zero.answer.responses, now)).toBeNull();
  expect(await zero.w.walk(graph)).toEqual(['facts', 'guard', 'report', 'done']);
  const { w, op } = scene(3, 0, 0);
  expect(await w.walk(graph)).toEqual(['facts', 'guard', 'launch', 'report', 'done']);
  expect(w.calls.some(x => x.startsWith('launch:'))).toBe(false);
  expect(w.events().some(e => e.kind === 'launch')).toBe(false);
  expect([...zero.op, ...op]).toEqual([]);
});

test('the offer itself pushes projected spend over res-budget → OP before the actuator', async () => {
  const { w, op } = scene(3, MONTH.monthlyCapKrw / MONTH.usdKrw - 1);
  expect(await w.walk(graph)).toEqual(['facts', 'guard', 'launch', 'report', 'done']);
  expect(w.calls.some(x => x.startsWith('launch:'))).toBe(false);
  expect(op).toHaveLength(1);
  expect(op[0]).toContain('budget');
});

test('the ACCEL limit is inclusive and the launch wave remains step bounded', async () => {
  const { w, op } = scene(cap);
  expect((await w.walk(graph)).slice(0, 3)).toEqual(['facts', 'guard', 'launch']);
  const n = w.calls.filter(x => x.startsWith('launch:')).length;
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(Math.min(Math.floor(cap / w.deps().policy.demand.slotsPerWorker), w.deps().policy.scaleUp.stepMax));
  expect(op).toEqual([]);
});

/** Workers already in the fleet file before the walk. `stateAt` is before the desk's ask. */
function seed(w: ReturnType<typeof scene>['w'], ...groups: Array<[count: number, market: 'spot' | 'on-demand', state: 'ready' | 'launching']>) {
  const dir = join(w.deps().root, 'spot-workers'), offer = w.deps().policy.offers.find(o => o.provider === 'aws')!;
  const at = '2026-12-15T00:50:00Z';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: groups.flatMap(([count, market, state]) => Array.from({ length: count }, (_, i) => ({
    host: `sim-${market}-${state}-${i}`, provider: 'aws', offerId: offer.id, zone: `${offer.zone}-${i}`, type: offer.type, hourlyUsd: 0.2, market, fixed: market === 'on-demand',
    state, stateAt: at, launchedAt: at, instanceId: `i-${market}-${state}-${i}` }))) }));
}

test('ready fixed servers do not use up the spot ceiling of a desk ask', async () => {
  const { w, op } = scene(cap);
  seed(w, [Math.ceil(cap / w.deps().policy.demand.slotsPerWorker), 'on-demand', 'ready']);
  await w.walk(graph);
  expect(w.events().filter(e => e.kind === 'standing-deny')).toEqual([]);
  expect(w.events().filter(e => e.kind === 'launch').map(e => [e.decidedBy, e.market])).toContainEqual(['standing', 'spot']);
  expect(op).toEqual([]);
});

test('fixed, ready and launching workers together: spots fill what the ceiling leaves, and never pass it', async () => {
  // Desk-rented fixed/stopped machines in the room ledger do not consume the spot ceiling.
  const held = 3, { w } = scene(cap, 0, 100, held);
  const per = w.deps().policy.demand.slotsPerWorker, most = Math.floor(cap / per);
  const spots = () => w.fleet().workers.filter(x => x.market === 'spot' && !['gone', 'retired', 'failed'].includes(x.state)).length;
  const launches = () => w.calls.filter(x => x.startsWith('launch:')).length;
  seed(w, [7, 'on-demand', 'ready'], [2, 'spot', 'ready'], [2, 'spot', 'launching']);
  for (let tick = 0; tick < 4; tick++) {
    const before = launches();
    await w.walk(graph);
    expect(launches() - before).toBeLessThanOrEqual(w.deps().policy.scaleUp.stepMax);
    expect(spots()).toBeLessThanOrEqual(most);
    expect(spots() * per).toBeLessThanOrEqual(cap);
    w.tick(1);
  }
  expect(spots()).toBe(most);
  expect(launches()).toBe(most - 4);
});

test('a ceiling written in the operating ledger opens places in the guardian; without it the file decides, and money still ends it', async () => {
  const per = loadSpotPolicy().demand.slotsPerWorker, spots = 20, raised = spots * per, ceiling = 'guardian-spot-workers/fleet.yaml#scale_up.scale_slots_max';
  const run = async (ledger: Record<string, number>, spent = 0) => {
    const state = mkdtempSync(join(tmpdir(), 'desk-ceiling-')); cleanup.push(() => rmSync(state, { recursive: true, force: true }));
    for (const [key, value] of Object.entries(ledger)) expect(await setOpsValue({ key, value, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot: state })).toMatchObject({ ok: true });
    // The guardian's own wiring gets only where the ledger is, and reads the whole policy from it; the scene gives the cloud and the queue.
    const { w, op } = scene(raised, spent), { policy } = liveDeps({ input: { vars: { stateRoot: state, seatState: state } } });
    expect(policy.scaleUp.scaleSlotsMax).toBe(ledger[ceiling] ?? cap);   // what the wiring read: the ledger's number, or the file's
    seed(w, [Math.floor(cap / per), 'spot', 'ready']);   // the file's ceiling is full
    await w.walk(graph, { ...w.deps(), policy });
    return { launched: w.calls.filter(x => x.startsWith('launch:')).length, asked: op.join() };
  };
  const module = 'guardian-spot-workers/fleet.yaml#', open = { [ceiling]: raised, [`${module}fleet.max_workers`]: spots };
  expect((await run(open)).launched).toBeGreaterThan(0);
  expect((await run({})).launched).toBe(0);
  const stopped = [await run({ ...open, 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd': 1 }), await run(open, MONTH.monthlyCapKrw / MONTH.usdKrw - 1)];
  for (const r of stopped) expect([r.launched, r.asked]).toEqual([0, expect.stringContaining('budget')]);
}, 30_000);

test('a machine the cloud ended, with its tailnet name left, holds no place, and the name is tried again every tick', async () => {
  const { w } = scene(3); let refuse = true; const tried: string[] = [];
  const per = w.deps().policy.demand.slotsPerWorker;
  seed(w, [Math.floor(cap / per), 'spot', 'ready']);
  const file = join(w.deps().root, 'spot-workers/fleet.json'), fleet = JSON.parse(readFileSync(file, 'utf8'));
  for (const x of fleet.workers) Object.assign(x, { state: 'draining', tailnetDeletePending: true, launchedAt: '2026-12-14T22:00:00Z', endedAt: x.stateAt });
  writeFileSync(file, JSON.stringify(fleet));
  const tick = () => w.walk(graph, { ...w.deps(), removeTailnet: async host => { tried.push(host); if (refuse) throw Error('timed out'); } });
  expect(await tick()).toContain('launch');
  expect(w.calls.filter(x => x.startsWith('launch:'))).toHaveLength(1);
  expect(w.fleet().workers.filter(x => x.tailnetDeletePending)).toHaveLength(fleet.workers.length);
  refuse = false; w.tick(1); await tick();
  expect(tried).toHaveLength(fleet.workers.length * 2);
  expect(w.fleet().workers.filter(x => x.tailnetDeletePending || x.state === 'draining')).toEqual([]);
}, 30_000);
