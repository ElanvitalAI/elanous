import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../kit/gate-desk/capacity.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../loops/trigger-registry.js';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import { parse } from 'yaml';
import { readResBudget } from '../res-graphs/spend.js';
import { wakeSpotWorkers } from '../kit/gate-desk/spot-wake.js';

const repo = resolve(import.meta.dir, '../..');
const cap = parse(readFileSync(join(repo, 'graphs/loop-agents/gate-desk/agent.yaml'), 'utf8')).phase.knobs.scale_slots_max.ACCEL as number;
const MONTH = readResBudget()!;
const graph = 'guardian-spot-workers';
const now = new Date('2026-12-15T01:00:00Z'); // outside the graph's cron minute
const cleanup: Array<() => void> = [];
afterEach(() => { for (const f of cleanup.splice(0)) f(); });

function scene(needSlots: number, monthSpendUsd = 0, quota = 100, held = 0) {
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
    quotaAvailable: () => quota,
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
    expect(paths).toEqual([['facts', 'guard', 'launch', 'join', 'onboard', 'report', 'done']]);
    expect(w.calls.filter(x => x.startsWith('launch:'))).toHaveLength(1);
    expect(w.events().filter(e => e.kind === 'launch')).toMatchObject([{ decidedBy: 'standing', requestIds: ['desk-1'], market: 'spot', instanceId: 'i-spot-aws-sim-1' }]);
    expect(w.fleet().workers[0]?.state).toBe('ready');
    w.tick(1);
    await w.walk(graph);
    expect(w.calls.filter(x => x.startsWith('launch:'))).toHaveLength(1);
    expect(op).toEqual([]);
  } finally { db.close(); }
}, 30_000);

for (const [need, spend, reason] of [[3, 0, 'scale_slots_max'], [3, MONTH.monthlyCapKrw / MONTH.usdKrw + 1, 'budget']] as const) {
  test(`outside standing approval: ${reason} → OP, no launch`, async () => {
    const { w, op } = scene(need, spend, 100, reason === 'scale_slots_max' ? cap : 0);
    expect(await w.walk(graph)).toEqual(['facts', 'guard', 'report', 'done']);
    expect(op).toHaveLength(1);
    expect(op[0]).toContain(reason);
    expect(w.calls).toEqual([]);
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
  // The room ledger holds only stopped machines the desk rented under the same signed ceiling, so they still count.
  const held = 3, { w } = scene(cap, 0, 100, held);
  const per = w.deps().policy.demand.slotsPerWorker, most = Math.floor((cap - held) / per);
  const spots = () => w.fleet().workers.filter(x => x.market === 'spot' && !['gone', 'retired', 'failed'].includes(x.state)).length;
  const launches = () => w.calls.filter(x => x.startsWith('launch:')).length;
  seed(w, [7, 'on-demand', 'ready'], [2, 'spot', 'ready'], [2, 'spot', 'launching']);
  for (let tick = 0; tick < 4; tick++) {
    const before = launches();
    await w.walk(graph);
    expect(launches() - before).toBeLessThanOrEqual(w.deps().policy.scaleUp.stepMax);
    expect(spots()).toBeLessThanOrEqual(most);
    expect(spots() * per + held).toBeLessThanOrEqual(cap);
    w.tick(1);
  }
  expect(spots()).toBe(most);
  expect(launches()).toBe(most - 4);
});
