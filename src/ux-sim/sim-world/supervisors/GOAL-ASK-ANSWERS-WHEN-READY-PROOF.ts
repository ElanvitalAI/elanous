// ASK-ANSWERS-WHEN-READY — the 12-22 asks: 63 of 66 refused, and nobody said what was being made or when. Real: the guardian's answer
// (decideCapacity), the shipped policy, the fleet files and the supply answer. Stand-ins: the clock and the machines.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseSupplyPolicy, readSupplyInput, supplyLine, supplyRows } from '../../../kit/capacity-door/spot-supply.js';
import { decideCapacity, type CapRow, type RequestRow, type SupplyRow } from '../../../kit/gate-desk/capacity.js';
import { capacityLedgerPath, jobKindsPath, liveGuardianCapacity, loadCapacityPolicy, readCapRows } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const T = Date.parse('2026-12-22T09:30:15Z'), at = (min: number) => new Date(T + min * 60_000).toISOString();   // not-policy: unit conversion
type Row = Record<string, unknown>;
/** Launched `ago` minutes before the ask, ready after `took` minutes; readyAt is the tick clock, as the fleet writes it. */
const made = (n: number, ago: number, took: number, x: Row = {}): Row => ({ host: `spot-a-${n}`, provider: 'aws', market: 'spot', state: 'retired', launchedAt: at(-ago), readyAt: at(-ago + 3.8), onboardedAt: at(-ago + took), ...x });
const failed = (n: number, ago: number, provider = 'aws', why = 'stock miss'): Row => ({ host: `spot-${provider}-f${n}`, provider, market: 'spot', state: 'failed', launchedAt: at(-ago), why });
const NO_LOGIN = "onboard sanitize exit 1: fatal: could not read Username for 'https://github.com'";
const past = [made(1, 300, 12.5), made(2, 200, 13.1), made(3, 150, 13.3), made(4, 100, 16), failed(1, 280), failed(2, 260)];
const gcp = [1, 2, 3, 4, 5, 6].map(n => failed(n, 40 * n, 'gcp', NO_LOGIN));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ASK-ANSWERS-WHEN-READY-PROOF',
  title: 'A refused ask is followed by what is being made, by when, or why nothing is',
  async run(ctx) {
    const policy = loadCapacityPolicy(), supply = parseSupplyPolicy(readFileSync(jobKindsPath(), 'utf8'));
    const ask: RequestRow = { v: 1, type: 'request', at: at(0), id: 'request-1', kind: 'scale-up', lane: 'test-run', slots: 4, by: 'GATE-DESK', why: 'queue', ttlMin: 10, expiresAt: at(10),
      reason: { queued: 172, oldestAgeMin: 90, estMin: 5, targetMin: 15, running: 0, room: 0, needSlots: 27 } };
    const refused = decideCapacity({ rows: [ask], nowMs: T + 60_000, policy, candidates: [], failures: [], leases: [], planCapSlots: 27, spend: { estKrw: 0, capKrw: 1, usdKrw: 1400 } },
      { requestLease: () => { throw Error('none'); }, releaseLease() {}, card: () => '' }).rows;
    ok(refused.some(r => r.type === 'response' && r.decision === 'refused'));
    const read = (workers: Row[], min: number, events: Row[] = [], before: CapRow[] = []) => {
      const root = mkdtempSync(join(ctx.universeRoot, 'spot-')), dir = join(root, 'spot-workers');
      mkdirSync(dir);
      writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers }));
      writeFileSync(join(dir, 'events.jsonl'), events.map(e => JSON.stringify(e)).join('\n'));
      const rows = supplyRows([ask, ...refused, ...before], policy.slotsPerHost, readSupplyInput(root, T + min * 60_000, supply));
      ctx.recorder.event('supply', { min, rows, line: rows.map(r => supplyLine(r, new Date(T + min * 60_000))) });
      return rows;
    };
    const one = (...a: Parameters<typeof read>): SupplyRow => { const r = read(...a); equal(r.length, 1); return r[0]!; };
    const coming = (min: number, x: Row = {}): Row => ({ host: 'spot-a-9', provider: 'aws', market: 'spot', state: 'onboarding', launchedAt: at(min), deskRequestIds: ['request-1'], ...x });

    // C1 a machine is being made: the time is its launch plus the measured p90 (16 min, not the tick clock's 3.8), with the success rate
    const building = one([...past, ...gcp, coming(3)], 5);
    equal(building.state, 'building');
    equal(building.etaAt, at(19));
    deepStrictEqual([building.eta.median_s, building.eta.p90_s, building.eta.samples, building.eta.ok, building.eta.launched], [786, 960, 4, 4, 12]);
    deepStrictEqual([building.eta.few, supplyLine(building, new Date(T)).includes('4대 실측 · 표본이 적음')], [true, true]);
    match(supplyLine(building, new Date(T + 5 * 60_000)), /만드는 중 .*14분 남음.*보통 13분, 늦으면 16분.*12대 중 4대 성공 · gcp 6대 모두 실패/u);

    // C2 the only machine on its way belongs to a provider that never made one: that is not «being made»
    const shut = one([...gcp, coming(3, { provider: 'gcp' })], 5);
    equal(shut.state, 'blocked');
    equal(shut.etaAt, undefined);
    match(shut.limit!, /every provider's launches failed.*could not read Username/u);
    ok(shut.next);

    // C3 a machine made for the ask took it
    const got = one([...past, coming(3, { state: 'ready', onboardedAt: at(16) })], 17);
    deepStrictEqual([got.state, got.hosts, got.granted], ['assigned', ['spot-a-9'], policy.slotsPerHost]);

    // E1 later than the p90: the slowest measured start is the new time; later than that, no time at all
    const slow = [...past, ...Array.from({ length: 8 }, (_, n) => made(20 + n, 90 + n, 13)), made(30, 80, 22)];
    equal(one([...slow, coming(3)], 10).etaAt, at(19));
    equal(one([...slow, coming(3)], 20).etaAt, at(25));
    const lost = one([...slow, coming(3)], 26);
    deepStrictEqual([lost.state, lost.etaAt, lost.eta.known], ['building', undefined, false]);

    // E2 two measured starts are no measurement · a server enrolled by hand is neither a launch nor a sample
    const few = one([...past.slice(0, 2), made(7, 50, 0.1, { fixed: true, market: 'on-demand' }), coming(3)], 5);
    deepStrictEqual([few.etaAt, few.eta.samples, few.eta.launched], [undefined, 2, 2]);
    match(supplyLine(few, new Date(T)), /언제 될지 모름/u);

    // E3 the same answer is written once; the machine dies and another starts → a new row with a later time
    deepStrictEqual(read([...past, ...gcp, coming(3)], 6, [], [building]), []);
    equal(one([...past, coming(3, { state: 'failed' }), coming(9, { host: 'spot-a-10' })], 10, [], [building]).etaAt, at(25));

    // E4 a pause after a failed launch is named with its door; once a launch follows, the old refusal explains nothing
    const deny = { ts: at(2), kind: 'guard-deny', action: 'launch', deny: 'failed launch backoff (20분)' };
    const paused = one(past, 5, [deny]);
    match(paused.limit!, /backoff/u);
    match(paused.next!, /쉬는 시간/u);
    equal(one(past, 5, [deny, { ts: at(4), kind: 'launch' }]).limit, 'nothing launched for this ask yet');

    // E5 a stop for one provider names its own door even when its cause mentions another word; a trial still running has its own too
    const door = (text: string) => one(past, 5, [{ ...deny, deny: text }]).next!;
    match(door('stopped: 5 failures in a row for one reason · next try 2026-12-22T12:00:00.000Z · budget API denied'), /실패 원인/u);
    match(door('one try at a time after a failure'), /시험 한 대/u);
    match(door('3 first tries running'), /처음 띄운 시험/u);

    // E6 the answer is the same but one more launch failed: the rate changed, so there is a new row
    const worse = one([...past, ...gcp, failed(9, 5), coming(3)], 6, [], [building]);
    deepStrictEqual([worse.etaAt, worse.eta.ok, worse.eta.launched], [building.etaAt, 4, 13]);

    // E7 a machine made for other work is named, not promised
    const other = one([...past, coming(3, { deskRequestIds: undefined })], 5);
    deepStrictEqual([other.state, other.limit], ['blocked', 'nothing launched for this ask yet · coming for other work: spot-a-9']);

    // E8 two asks of one lane that need different hosts: each has its own answer, and the machine belongs to one of them
    const tagged: RequestRow = { ...ask, id: 'request-2', at: at(1), requiredHostTag: 'userns' };
    const refusal = refused.find(r => r.type === 'response')!;
    const both = read([...past, coming(3)], 5, [], [tagged, { ...refusal, id: 'response-2', requestId: tagged.id } as CapRow]);
    deepStrictEqual(both.map(r => [r.requestId, r.state]), [['request-1', 'building'], ['request-2', 'blocked']]);

    // C4 through the guardian's own pass: ask on the desk's ledger → refused → what is being made, on the same ledger
    const state = join(ctx.universeRoot, 'guardian'), seat = join(ctx.universeRoot, 'seat-state'), ledger = capacityLedgerPath(state), fleet = join(seat, 'RES', 'graph-state', 'spot-workers');
    for (const dir of [dirname(ledger), fleet]) mkdirSync(dir, { recursive: true });
    writeFileSync(ledger, JSON.stringify(ask) + '\n');
    writeFileSync(join(fleet, 'fleet.json'), JSON.stringify({ workers: [...past, coming(3)] }));
    const before = process.env.ELANOUS_SEAT_STATE;
    process.env.ELANOUS_SEAT_STATE = seat;
    try { liveGuardianCapacity(state, T + 5 * 60_000); liveGuardianCapacity(state, T + 6 * 60_000); }   // not-policy: unit conversion
    finally { if (before === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before; }
    const live = readCapRows(ledger);
    ctx.recorder.event('live', { rows: live });
    ok(live.some(r => r.type === 'response' && r.requestId === ask.id && r.decision === 'refused'));
    deepStrictEqual(live.flatMap(r => r.type === 'supply' ? [[r.requestId, r.state, r.hosts, r.etaAt]] : []), [[ask.id, 'building', ['spot-a-9'], at(19)]]);
    return { ok: true };
  },
}];
