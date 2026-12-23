// SIM-WORLD supervisors · GATE-DESK 2b scale contract (LOOP-AGENT-V4-FANOUT · 내부 문서 `GATE-INTAKE` §6). The product's desk
// tick (kit/gate-desk capacity.ts planScale over the real file job ledger) and the product's guardian answer (decideCapacity) over a
// minute-tick world, the ledger round-tripped through its JSONL text every minute. Only the outside is fake: the clock, the base room,
// the lease graph (a requested lease turns active — or failed — two minutes later), the month's spend and the signed plan cap.
// Numbers = graphs/policies/job-kinds.yaml (shipped kinds and capacity: block).
//   GATE-DESK-S1  surge: 40 queued · room 2 → no request before 3 min · +4 at m3 (two cheapest hosts) · next only after the 10 min
//                 cooldown (m13 · one host left → partial)
//   GATE-DESK-S2  budget: the month is at the cap → refused at m3 and m13 · ONE card key · all 40 jobs still queued (유실 0)
//   GATE-DESK-S3  empty: the queue drains at m6 → scale-down only when empty for the policy idle window AND the leases are 30 min old · leases stopped
//   GATE-DESK-S4  flap: the cheapest host fails to come up twice → 30 min cooldown row → the third grant picks the next host
//   GATE-DESK-S5  blip: over target for 2 minutes only → no request at all
//   GATE-DESK-S6  silent guardian: a request unanswered past its ttl → the desk asks again after the cooldown · the guardian
//                 answers «expired» for the old one and grants the new one
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail · host names are scene names (vm*), never real hosts.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cancel, fileDeskStore, parseJobKinds, submit, type DeskStore, type JobKinds } from '../../../kit/gate-desk/index.js';
import { decideCapacity, latestRoom, leasedRoom, parseCapacityPolicy, parseCapLedger, planScale, type CapRow, type CapacityPolicy, type LeaseCandidate, type LeaseFact, type ScaleState } from '../../../kit/gate-desk/capacity.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const packText = readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8');
const kinds: JobKinds = parseJobKinds(packText);
const policy: CapacityPolicy = parseCapacityPolicy(packText);
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const T0 = Date.UTC(2026, 11, 1, 22, 0);
const LANE = 'test-run';
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (reason: string, got: unknown, want: unknown): SimWorldScenarioOutcome | null => (JSON.stringify(got) === JSON.stringify(want) ? null : fail(reason, { got, want }));

interface WorldOpts {
  readonly candidates: ReadonlyArray<{ host: string; rate: number }>;
  readonly spendKrw?: number;
  readonly planCap?: number | null;
  /** host → does its n-th lease come up (true) or fail (false) */
  readonly comesUp?: (host: string, n: number) => boolean;
}
/** The world: a real job ledger in a scratch dir · the capacity ledger as JSONL text · a fake lease graph and clock. */
class ScaleWorld {
  readonly dir = mkdtempSync(join(tmpdir(), 'gate-desk-scale-sim-'));
  readonly store: DeskStore;
  now = T0;
  ledger = '';
  state: ScaleState = { lanes: {} };
  leases: Array<{ id: string; host: string; state: LeaseFact['state']; at: string; endsAt?: string | null; flipAt: number; up: boolean }> = [];
  failures: Array<{ host: string; at: string }> = [];
  cards: string[] = [];
  guardianUp = true;
  baseRoom = 2;
  maxTickMs = 0;
  constructor(readonly o: WorldOpts, readonly random: () => number) { this.store = fileDeskStore(join(this.dir, 'gate-desk'), () => this.now); }
  get rows(): CapRow[] { return parseCapLedger(this.ledger); }
  min(): number { return Math.round((this.now - T0) / MIN); }
  submitN(n: number): void { for (let k = 0; k < n; k++) submit(this.store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: `CELL-${k}`, build: 'b1', version: '0.4.3' } }, this.now); }
  drain(): void { for (const j of this.store.list()) cancel(this.store, j.key, this.now); }
  private append(rows: readonly CapRow[]): void { this.ledger += rows.map((r) => `${JSON.stringify(r)}\n`).join(''); }
  /** One minute: the lease graph moves · the desk tick · the guardian pulse. */
  tick(): void {
    for (const l of this.leases) {
      if (l.state !== 'requested' || this.now < l.flipAt) continue;
      l.state = l.up ? 'active' : 'failed';
      if (!l.up) this.failures.push({ host: l.host, at: new Date(this.now).toISOString() });
    }
    const rows = this.rows;
    // While jobs wait, the dispatcher has already filled every free slot: with free room the desk no longer asks for hosts (GUARDIAN-IDLE-WHILE-QUEUED b3fca31)
    const filled = this.store.list().some((j) => j.status === 'queued');
    const room = filled ? 0 : this.baseRoom + leasedRoom(latestRoom(rows), LANE, new Set()).reduce((s, h) => s + h.free, 0);
    const t = Date.now();
    const plan = planScale({ jobs: this.store.list(), kinds, policy, room: { [LANE]: room }, rows, state: this.state, nowMs: this.now });
    this.maxTickMs = Math.max(this.maxTickMs, Date.now() - t);
    this.state = plan.state;
    this.append(plan.requests);
    if (this.guardianUp) {
      // the seed shuffles the order the facts arrive in — the decision must not depend on it
      const cands: LeaseCandidate[] = [...this.o.candidates].sort(() => this.random() - 0.5).map((c) => ({ host: c.host, lanes: [LANE], ratePerHourUsd: c.rate }));
      const d = decideCapacity({ rows: this.rows, policy, nowMs: this.now, candidates: cands, leases: this.leases.map(({ flipAt: _f, up: _u, ...l }) => l),
        failures: this.failures, spend: { estKrw: this.o.spendKrw ?? 0, capKrw: 3_000_000, usdKrw: 1400 }, planCapSlots: this.o.planCap === undefined ? 8 : this.o.planCap }, {
        requestLease: (host, ttlMin) => {
          const n = this.leases.filter((l) => l.host === host).length;
          const id = `L-${host}-${n + 1}`;
          this.leases.push({ id, host, state: 'requested', at: new Date(this.now).toISOString(), endsAt: new Date(this.now + ttlMin * MIN).toISOString(), flipAt: this.now + 2 * MIN, up: this.o.comesUp?.(host, n + 1) ?? true });
          return id;
        },
        releaseLease: (id) => { const l = this.leases.find((x) => x.id === id); if (l) l.state = 'stopped'; },
        card: (key) => { this.cards.push(key); return `card ${key}`; },
      });
      const prev = latestRoom(this.rows);
      this.append(d.rows.filter((r) => r.type !== 'room' || JSON.stringify(r.lanes) !== JSON.stringify(prev?.lanes ?? {})));
    }
  }
  run(toMin: number, at?: Record<number, () => void>): void { while (this.min() <= toMin) { at?.[this.min()]?.(); this.tick(); this.now += MIN; } }
  requests(): string[] { return this.rows.filter((r) => r.type === 'request').map((r) => `m${Math.round((Date.parse(r.at) - T0) / MIN)} ${r.type === 'request' ? `${r.kind} ${r.slots}` : ''}`); }
  responses(): string[] { return this.rows.filter((r) => r.type === 'response').map((r) => (r.type === 'response' ? `m${Math.round((Date.parse(r.at) - T0) / MIN)} ${r.decision} ${r.grantedSlots} ${r.hosts.join(',') || '-'}` : '')); }
  cleanup(): void { rmSync(this.dir, { recursive: true, force: true }); }
}
const CANDS = [{ host: 'vm3', rate: 1 }, { host: 'vm4', rate: 1.2 }, { host: 'vm5', rate: 2 }];

async function s1Surge(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: CANDS }, ctx.random);
  try {
    w.submitN(40); w.run(16);
    return same('S1 surge → +4 after 3 min · next after the cooldown · partial when one host is left', { requests: w.requests(), responses: w.responses(), cards: w.cards.length, tickFast: w.maxTickMs < 2000 },
      { requests: ['m3 scale-up 4', 'm13 scale-up 4'], responses: ['m3 approved 4 vm3,vm4', 'm13 partial 2 vm5'], cards: 0, tickFast: true }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s2Budget(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: CANDS, spendKrw: 2_999_000 }, ctx.random);
  try {
    w.submitN(40); w.run(16);
    return same('S2 over the monthly cap → refused · one card key · jobs kept', { requests: w.requests(), responses: w.responses(), cardKeys: [...new Set(w.cards)], leases: w.leases.length, queued: w.store.list().filter((j) => j.status === 'queued').length },
      { requests: ['m3 scale-up 4', 'm13 scale-up 4'], responses: ['m3 refused 0 -', 'm13 refused 0 -'], cardKeys: ['gate-desk-budget:test-run:2026-12'], leases: 0, queued: 40 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s3Empty(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: CANDS }, ctx.random);
  try {
    w.submitN(20); w.run(40, { 6: () => w.drain() });
    const room = latestRoom(w.rows);
    const down = 6 + policy.scaleDownIdleMin; // the queue drains at m6 · the shipped idle window (job-kinds.yaml scale_down_idle_min · 20 → 30 min) is longer than the 30 min lease age
    return same('S3 empty ⊕ lease 30 min → scale-down once · leases stopped · room empty', { requests: w.requests(), responses: w.responses(), leases: w.leases.map((l) => `${l.id} ${l.state}`), room: room?.lanes[LANE] ?? [] },
      { requests: ['m3 scale-up 4', `m${down} scale-down 4`], responses: ['m3 approved 4 vm3,vm4', `m${down} approved 4 vm3,vm4`], leases: ['L-vm3-1 stopped', 'L-vm4-1 stopped'], room: [] }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s4Flap(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: [{ host: 'vm3', rate: 1 }, { host: 'vm4', rate: 3 }], planCap: 2, comesUp: (host) => host !== 'vm3' }, ctx.random);
  try {
    w.submitN(40); w.run(40);
    const cool = w.rows.filter((r) => r.type === 'cooldown').map((r) => (r.type === 'cooldown' ? `m${Math.round((Date.parse(r.at) - T0) / MIN)} ${r.host} fails ${r.fails} until m${Math.round((Date.parse(r.until) - T0) / MIN)}` : ''));
    return same('S4 flap: two come-up failures → 30 min cooldown → the next host', { responses: w.responses(), cooldown: cool, vm3Leases: w.leases.filter((l) => l.host === 'vm3').length },
      { responses: ['m3 partial 2 vm3', 'm13 partial 2 vm3', 'm23 partial 2 vm4', 'm33 refused 0 -'], cooldown: ['m15 vm3 fails 2 until m45'], vm3Leases: 2 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s5Blip(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: CANDS }, ctx.random);
  try {
    w.submitN(40); w.run(20, { 2: () => w.drain() });
    return same('S5 a 2-minute blip → no request', { requests: w.requests(), responses: w.responses(), leases: w.leases.length }, { requests: [], responses: [], leases: 0 }) ?? { ok: true };
  } finally { w.cleanup(); }
}

async function s6Silent(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = new ScaleWorld({ candidates: CANDS }, ctx.random);
  try {
    w.submitN(40); w.guardianUp = false;
    w.run(16, { 15: () => { w.guardianUp = true; } });
    return same('S6 silent guardian → expired · the desk asks again after the cooldown', { requests: w.requests(), responses: w.responses() },
      { requests: ['m3 scale-up 4', 'm13 scale-up 4'], responses: ['m15 expired 0 -', 'm15 approved 4 vm3,vm4'] }) ?? { ok: true };
  } finally { w.cleanup(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GATE-DESK-S1', title: 'gate desk scale: surge 40 · room 2 → +4 after 3 min · next only after the 10 min cooldown (partial)', run: s1Surge },
  { id: 'GATE-DESK-S2', title: 'gate desk scale: month at the budget cap → refused · one card key · no job lost', run: s2Budget },
  { id: 'GATE-DESK-S3', title: 'gate desk scale: empty (policy idle window) ⊕ lease 30 min → one scale-down · leases stopped', run: s3Empty },
  { id: 'GATE-DESK-S4', title: 'gate desk scale: a host that fails to come up twice cools down 30 min → the next grant picks another', run: s4Flap },
  { id: 'GATE-DESK-S5', title: 'gate desk scale: a 2-minute blip over target → no request', run: s5Blip },
  { id: 'GATE-DESK-S6', title: 'gate desk scale: an unanswered request expires → asked again after the cooldown', run: s6Silent },
];
