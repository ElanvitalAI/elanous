// SIM-WORLD supervisors · HAND-POOL-LEDGER-SCALE (0.3.40 P0 · 대표 11-29 12:1x «원장을 관리하여 누가 손 탭을 어떻게 쓰는지 지속 관리 ·
// 부족하면 더 늘리기 · 스케일 관리자 = 수호자»). The shipped policy (graphs/policies/burst-actuators.yaml hand_pool) and the
// shipped graph (graphs/triggers/hand-pool.yaml · supervisors primary loop:guardian@1) over a 5-minute tick world: the hand
// steward writes demand rows, a fake seat door opens HAND-<nn> panes, the return ritual writes released rows. Only the outside
// is faked (clock · door · panes); the fold, the KPIs and the plan are the product's kit (src/kit/hand-pool-scale).
//   HAND-POOL-SCALE   ready 100+ · hands 10 → +4 at the first 5-min tick that covers the 12-min sustain window (15), one
//                     step per window · cells gone → close after the ritual,
//                     floor min_hands · day budget → blocked budget · no first turn → quarantined · the graph names the
//                     guardian primary (DSP = demand rows) · the registry's graph validation passes · no legacy block (live from register) · edges through the real applyHandPoolPlan: the seat
//                     door fails → retried next tick · a close fails → retried · one incident per window · the budget near
//                     its end · max_hands 30
// Literal expectations (OPS-RULES 11) · placeholder seats only · LLM 0 · no ssh · no mail.
import { oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Fact } from '../../../fed-state/ledger.js';
import { handUsageEvents, workEventFact } from '../../../fed-state/work-event.js';
import { applyHandPoolPlan, type HandPoolDoors } from '../../../kit/hand-pool-scale/apply.js';
import { remoteHandCommand } from '../../../kit/remote-hand/index.js';
import { pickBurstHands } from '../../../kit/seat-area/contract.js';
import { loadSeatRoles } from '../../../kit/seat-area/index.js';
import { createSeatWorkPull, hqWorkNext } from '../../../tui/seat-work-pull.js';
import { parseHandPoolScalePolicy, quarantinedSeats, tickFrom, type PoolHand, type PoolScalePlan, type PoolTick } from '../../../kit/hand-pool-scale/index.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

export const policy = parseHandPoolScalePolicy(parse(readFileSync(join(repo, 'graphs/policies/burst-actuators.yaml'), 'utf8')));
export const COST = 1.5; // the hands lane $/h in op-pulse.rhythm.yaml (a literal here — rule 11)
export const T0 = new Date(2026, 10, 29, 9, 0).getTime(); // local 09:00 — the day budget counts local calendar hours
export const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
export const iso = (t: number) => new Date(t).toISOString();

/** A tiny world: live hands, the ledger rows, a fake seat door (also the ux-sim scenes' world). */
export class HandPoolWorld {
  facts: Fact[] = [];
  hands = new Map<string, PoolHand>();
  next = 1;
  log: string[] = [];
  constructor(n: number, public now = T0) { for (let i = 0; i < n; i++) this.addHand('idle'); }
  addHand(state: PoolHand['state'], cell?: string): string {
    const seat = `HAND-${String(this.next++).padStart(2, '0')}`;
    this.hands.set(seat, { seat, home: 'TC', state, since: this.now, ...(cell ? { cell } : {}), pane: state === 'working' ? 'WORKING' : 'IDLE' });
    return seat;
  }
  demand(ready: number) {
    const live = [...this.hands.values()].filter((h) => h.state !== 'no-pane');
    this.facts.push({ ts: iso(this.now), type: 'hand', state: 'demand', ready, idle: live.filter((h) => h.state === 'idle').length, hands: live.length, source: 'dsp' });
  }
  last: PoolTick | null = null;
  /** The product's own fold (tickFrom — the same as the live measure) over this world's ledger and pool. */
  plan(): PoolScalePlan {
    this.last = tickFrom({ now: this.now, policy, costPerHandHourUsd: COST, facts: this.facts, events: handUsageEvents(this.facts), pool: [...this.hands.values()] });
    return this.last.plan;
  }
  /** Apply the last plan through the product's applyHandPoolPlan — only the outside is fake: the seat door mints HAND-<nn>,
   *  els close drops the pane, the first-turn readback answers from `pulls`, mail is a log, the clock is this world's. */
  /** Outside faults for the edge scenes: the next N door opens / pane closes throw. */
  failOpen = 0; failClose = 0;
  async apply(p: PoolScalePlan, pulls: ReadonlySet<string> = new Set()): Promise<string[]> {
    if (!this.last || this.last.plan !== p) throw new Error('apply the plan this world just made');
    const doors: HandPoolDoors = {
      firstTurn: (o) => pulls.has(o.seat),
      open: async (count) => {
        if (this.failOpen > 0) { this.failOpen--; throw new Error('els seat door: socket closed'); }
        const units = Array.from({ length: count }, () => { const seat = this.addHand('idle'); this.log.push(`open ${seat}`); return { id: `pane-${seat}`, host: seat }; });
        return { units };
      },
      close: async (pane) => {
        if (this.failClose > 0) { this.failClose--; throw new Error('els close: exit 1'); }
        const seat = pane.replace(/^pane-/u, '');
        const prev = this.facts.at(-1);
        this.log.push(`${prev?.state === 'first-turn-failed' && prev.seat === seat ? 'quarantine' : 'close'} ${seat}`);
        this.hands.delete(seat);
      },
      paneOf: async (seat) => (this.hands.has(seat) ? `pane-${seat}` : undefined),
      postIncident: (to, body) => { this.mail.push(`${to}: ${body}`); return this.mail.length; },
      record: (f) => { this.facts.push(f); return true; },
    };
    return applyHandPoolPlan(this.last, doors, { now: this.now });
  }
  mail: string[] = [];
  tick(min: number) { this.now += min * MIN; }
  liveCount() { return [...this.hands.values()].filter((h) => h.state !== 'no-pane').length; }
}


async function handPoolScale(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const extra = Math.floor(ctx.random() * 40); // seeded: the ready count varies, the outcome must not
  // G — the shipped graph: the registry accepts it, the guardian is primary, DSP observes.
  const decl = readTriggerDecl(join('graphs', 'triggers', 'hand-pool.yaml'), repo);
  const graph = readGraphFile(join(repo, 'graphs', 'triggers', 'hand-pool.yaml')) as { supervisors: Array<{ ref: string; role: string }> };
  const sup = graph.supervisors.map(s => `${s.ref} ${s.role}`).join(' · ');
  if (!decl.cron || sup !== 'loop:guardian@1 primary') return fail('G-graph', { cron: decl.cron ?? null, sup });
  // G2 — the graph runner's parse at fire time passes (installed 11-29: the authority list was refused, both fires exception).
  const parsed = parseGraphTemplateYaml(oldFormText(readFileSync(join(repo, 'graphs', 'triggers', 'hand-pool.yaml'), 'utf8'), join(repo, 'graphs', 'triggers', 'hand-pool.yaml')), 'hand-pool.yaml');
  if (parsed.errors.length) return fail('G2-register-validation', parsed.errors);
  if (decl.legacy !== undefined) return fail('G3-live-from-register', 'a legacy block makes the registry start it in shadow');
  // U — ready 100+ · hands 10 → +4 at 15 min (sustain 12 on 5-min ticks), then one step per window (30) → 18.
  const w = new HandPoolWorld(10);
  const ups: string[] = [];
  for (let m = 0; m <= 30; m += 5) { w.demand(100 + extra); const p = w.plan(); ups.push(`${m}:${p.up}`); await w.apply(p, new Set(w.hands.keys())); w.tick(5); }
  if (ups.join(' ') !== '0:0 5:0 10:0 15:4 20:0 25:0 30:4' || w.liveCount() !== 18) return fail('U-up', { ups, live: w.liveCount() });
  // D — the cells run out: idle 60 min, low use → close (released first), never under min_hands.
  const d = new HandPoolWorld(4);
  d.facts.push({ ...workEventFact({ seat: 'HAND-01', cell: 'C-1', event: 'claimed', coordinator: 'TC' }), ts: iso(d.now) } as Fact);
  d.tick(2); d.facts.push({ ts: iso(d.now), type: 'cell', cell: 'C-1', state: 'green', doneBy: 'HAND-01' });
  for (const h of d.hands.values()) d.hands.set(h.seat, { ...h, state: 'idle', since: d.now });
  d.tick(61); d.demand(0);
  // No released row yet → no hand closes, used or not (the ritual first, for every hand).
  const held = d.plan();
  if (held.close.join(',') !== '' || held.awaitingRelease.join(',') !== 'HAND-01,HAND-02,HAND-03,HAND-04') return fail('D-ritual-first', held);
  for (const seat of ['HAND-01', 'HAND-02']) d.facts.push({ ts: iso(d.now), type: 'hand', seat, state: 'released', source: 'hand-release' });
  const closing = d.plan();
  if (closing.close.join(',') !== 'HAND-01,HAND-02') return fail('D-after-ritual', closing);
  await d.apply(closing);
  if (d.liveCount() !== 2 || d.facts.filter(f => f.type === 'hand' && f.state === 'closed').map(f => `${f.seat} ${f.result}`).join(',') !== 'HAND-01 low-use,HAND-02 low-use') return fail('D-floor', { live: d.liveCount(), log: d.log });
  // b379d09ac8 raised the shipped daily budget. Scale the synthetic billed rate to cross
  // that boundary, keeping the spent-budget and projected-budget refusal checks intact.
  const budgetPlan = (w: HandPoolWorld) => tickFrom({ now: w.now, policy,
    costPerHandHourUsd: policy.budgetUsdPerDay / (26 * 12), facts: w.facts,
    events: handUsageEvents(w.facts), pool: [...w.hands.values()] }).plan;
  // B — by late evening the synthetic hands have already spent the daily budget.
  const b = new HandPoolWorld(26);
  b.now = new Date(2026, 10, 29, 23, 0).getTime();
  for (const seat of b.hands.keys()) b.facts.push({ ts: iso(new Date(2026, 10, 29, 0, 0).getTime()), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
  for (let m = 0; m <= 15; m += 5) { b.demand(100 + extra); if (m < 15) b.tick(5); }
  const bp = budgetPlan(b);
  if (bp.up !== 0 || bp.blocked !== 'budget') return fail('B-budget', bp);
  // Q — a hand that never pulls is closed and quarantined.
  const q = new HandPoolWorld(10);
  for (let m = 0; m <= 15; m += 5) { q.demand(100 + extra); if (m < 15) q.tick(5); }
  await q.apply(q.plan());
  q.tick(20); q.demand(100 + extra);
  await q.apply(q.plan(), new Set(['HAND-11', 'HAND-13', 'HAND-14']));
  const qRows = q.facts.filter(f => f.type === 'hand' && f.source === 'hand-pool').map(f => `${f.state} ${f.seat}${f.result ? ` ${f.result}` : ''}`).join(',');
  if (q.log.join(' ') !== 'open HAND-11 open HAND-12 open HAND-13 open HAND-14 quarantine HAND-12' || [...quarantinedSeats(q.facts, q.now, policy)].join(',') !== 'HAND-12'
    || qRows !== 'opened HAND-11,opened HAND-12,opened HAND-13,opened HAND-14,first-turn-failed HAND-12,closed HAND-12 first-turn-failed') return fail('Q-quarantine', { log: q.log, qRows });
  // E1 — the seat door fails: no opened row, the line says why, the next tick (no cooldown — nothing opened) retries.
  const e = new HandPoolWorld(10);
  for (let m = 0; m <= 15; m += 5) { e.demand(100 + extra); if (m < 15) e.tick(5); }
  e.failOpen = 1;
  const e1 = await e.apply(e.plan());
  if (!e1.some(l => l.startsWith('늘림 실패: els seat door: socket closed')) || e.facts.some(f => f.state === 'opened')) return fail('E1-door-fail', e1);
  e.tick(5); e.demand(100 + extra);
  const retry = e.plan();
  await e.apply(retry);
  if (retry.up !== 4 || e.log.join(' ') !== 'open HAND-11 open HAND-12 open HAND-13 open HAND-14') return fail('E1-retry', { up: retry.up, log: e.log });
  // E2 — a close fails: no closed row, the hand stays live, the next tick closes it.
  const c = new HandPoolWorld(3);
  c.facts.push({ ts: iso(c.now), type: 'hand', seat: 'HAND-01', state: 'released', source: 'hand-release' });
  c.tick(61); c.demand(0);
  c.failClose = 1;
  const c1 = await c.apply(c.plan());
  if (!c1.some(l => l.startsWith('닫기 HAND-01: els close: exit 1')) || c.liveCount() !== 3 || c.facts.some(f => f.state === 'closed')) return fail('E2-close-fail', c1);
  c.tick(5); c.demand(0);
  await c.apply(c.plan());
  if (c.liveCount() !== 2 || c.facts.filter(f => f.state === 'closed').map(f => f.seat).join(',') !== 'HAND-01') return fail('E2-retry', c.log);
  // E3 — an anomaly mails the cell's coordinator once per window (incident row = the dedupe), not every tick.
  const a = new HandPoolWorld(0);
  for (const seat of ['HAND-01', 'HAND-02']) {
    a.hands.set(seat, { seat, home: 'TC', state: 'working', cell: 'GRAPH-EDGE', since: a.now, pane: 'WORKING' });
    a.facts.push({ ...workEventFact({ seat, cell: 'GRAPH-EDGE', event: 'claimed', coordinator: 'TC' }), ts: iso(a.now) } as Fact);
  }
  a.tick(5); a.demand(1); await a.apply(a.plan());
  a.tick(5); a.demand(1); await a.apply(a.plan());
  if (a.mail.length !== 1 || !a.mail[0]!.startsWith('TC: [수호자 · 손 풀] cell-multi-writer: GRAPH-EDGE 에 손 2(HAND-01,HAND-02)')) return fail('E3-incident', a.mail);
  // S — HAND-POOL-STALE-SESSION-MULTI-WRITER: the work events never saw the switch (no claim row for the next cell) but
  //     the pool row is the live truth — the moved-on hand's open session on STALE-CELL settles switched, so the hand
  //     genuinely working STALE-CELL reads 0 cell-multi-writer (before: a false pair with the hand that moved on).
  const sw = new HandPoolWorld(0);
  sw.hands.set('HAND-01', { seat: 'HAND-01', home: 'TC', state: 'working', cell: 'NEXT-CELL', since: sw.now + MIN, pane: 'WORKING' });
  sw.facts.push({ ...workEventFact({ seat: 'HAND-01', cell: 'STALE-CELL', event: 'claimed', coordinator: 'TC' }), ts: iso(sw.now) } as Fact);
  sw.hands.set('HAND-02', { seat: 'HAND-02', home: 'TC', state: 'working', cell: 'STALE-CELL', since: sw.now + MIN, pane: 'WORKING' });
  sw.facts.push({ ...workEventFact({ seat: 'HAND-02', cell: 'STALE-CELL', event: 'claimed', coordinator: 'UX' }), ts: iso(sw.now) } as Fact);
  sw.tick(20);
  const swTick = tickFrom({ now: sw.now, policy, costPerHandHourUsd: COST, facts: sw.facts, events: handUsageEvents(sw.facts), pool: [...sw.hands.values()] });
  if (swTick.usage.anomalies.filter((x) => x.rule === 'cell-multi-writer').length !== 0) return fail('S-stale-switched', swTick.usage.anomalies);
  if (swTick.usage.hands.find((r) => r.hand === 'HAND-01')?.lastResult !== 'switched') return fail('S-last-result', swTick.usage.hands);
  // E4 — current spend is below the cap, but working hands project above it by midnight.
  const n = new HandPoolWorld(0);
  for (let i = 0; i < 26; i++) n.addHand('working', `C-${i}`);
  for (const seat of n.hands.keys()) n.facts.push({ ts: iso(new Date(2026, 10, 29, 0, 0).getTime()), type: 'hand', seat, state: 'opened', ref: `pane-${seat}`, source: 'hand-pool' });
  for (let m = 0; m <= 15; m += 5) { n.demand(100 + extra); if (m < 15) n.tick(5); }
  const np = budgetPlan(n);
  if (np.spentTodayUsd >= policy.budgetUsdPerDay) return fail('E4-must-test-projection', np);
  if (np.up !== 0 || np.blocked !== 'budget') return fail('E4-budget-near', np);
  // E5 — max_hands 30.
  const x = new HandPoolWorld(30);
  for (let m = 0; m <= 15; m += 5) { x.demand(500 + extra); if (m < 15) x.tick(5); }
  const xp = x.plan();
  if (xp.up !== 0 || xp.blocked !== 'max') return fail('E5-max', xp);
  ctx.recorder.event('sup:hand-pool-scale', { ups, close: held.close, budget: bp.blocked, quarantine: q.log.at(-1) });
  return { ok: true };
}

/** Deterministic shuffle by the run's random (the picker must not depend on the registry's row order). */
function shuffled<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

/**
 * HAND-POOL-DOOR-REUSE (대표 11-30 05:3x «손 스케일링 동작하는지 확인») — the 11-30 live shape behind «늘림 0/4» for 6 h:
 *   R1 16 live local hands (local_max 16) · HAND-17 live on hostb · HAND-18…99 = dead rows bound to hostc (closed, no pane) →
 *      the old picker skipped every remote row and the mint found no free name. Now: the federated list knows every host →
 *      a dead remote row is a free name for the next remote place (lowest first, quarantined skipped) · registry order free
 *   R2 unknown liveness (no federated list) → every remote row holds its name and place (nothing reopened · mint refused)
 *   R3 a live remote row is never reused · a quarantined local row is never reopened · a dead remote row never reopens locally
 *   K1 a remote hand's idle knock runs the HQ wrapper (`<hq-bin>/eln work next --json --seat <seat>`): claim → one turn ·
 *      exit 3 → «일감 0» with the HQ breakdown · ssh fail → «일감 조회 실패» (no turn) · the tab command names the wrapper
 */
async function runDoorReuse(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const roles = loadSeatRoles();
  const spaces = [{ name: 'HND', id: 'w-hnd' }];
  const name = (n: number) => `HAND-${String(n).padStart(2, '0')}`;
  const local = Array.from({ length: 16 }, (_, i) => ({ address: name(i + 1), host: 'local', wake: 'els' }));
  const dead = Array.from({ length: 82 }, (_, i) => ({ address: name(i + 18), host: 'hostc', wake: 'els', target: `els:w9/t${i}/p${i}` }));
  const bindings = shuffled([...local, { address: 'HAND-17', host: 'hostb', wake: 'els', target: 'els:w8/t8/p8' }, ...dead], ctx.random);
  const live = local.map((b, i) => ({ seat: b.address, address: `w-hnd/t${i}/p${i}`, kind: 'eln' }));
  const taken = new Set(bindings.map((b) => b.address));
  const placement = { localMax: 16, remoteHosts: ['hostb', 'hostc'], remoteMax: 8 };
  const remoteLive = new Set([...local.map((b) => b.address), 'HAND-17']);
  const quarantined = new Set(['HAND-18', 'HAND-20']);
  const r1 = pickBurstHands({ bindings, policy: roles, live, taken, workspaces: spaces, count: 4, placement, remoteLive, quarantined });
  const r1Line = r1.picks.map((p) => `${p.seat}@${p.host ?? 'local'}${p.mint ? ' mint' : ''}`).join(',');
  if (r1Line !== 'HAND-19@hostb,HAND-21@hostb,HAND-22@hostb,HAND-23@hostb' || r1.skipped.length) return fail('R1-reuse-dead-remote', { r1Line, skipped: r1.skipped });
  // R2 — no federated list: nothing reused, the mint is out of names (the 11-29 23:30 → 11-30 05:3x refusal).
  const r2 = pickBurstHands({ bindings, policy: roles, live, taken, workspaces: spaces, count: 4, placement, quarantined });
  if (r2.picks.length !== 0 || r2.skipped.join('|') !== 'mint (no free general name)') return fail('R2-unknown-liveness', r2);
  // R3 — live remote rows held · quarantined local row not reopened · dead remote row not reopened while local has room.
  const r3 = pickBurstHands({ bindings: [{ address: 'HAND-01', host: 'local', wake: 'els' }, { address: 'HAND-02', host: 'hostb', wake: 'els' }, { address: 'HAND-03', host: 'hostc', wake: 'els' }],
    policy: roles, live: [], taken: new Set(['HAND-01', 'HAND-02', 'HAND-03']), workspaces: spaces, count: 1, placement, remoteLive: new Set(['HAND-02']), quarantined: new Set(['HAND-01']) });
  if (r3.picks.map((p) => `${p.seat}@${p.host ?? 'local'}${p.mint ? ' mint' : ''}`).join(',') !== 'HAND-04@local mint') return fail('R3-held', r3);
  // K1 — the remote knock through the HQ wrapper.
  const argvs: string[] = [];
  const claim = hqWorkNext('HAND-19', '/s/HAND-19/.hq-bin/eln', (argv) => { argvs.push(argv.join(' ')); return { status: 0, stdout: 'noise\n{"code":0,"cell":{"id":"CELL-A"},"from":null,"line":"claimed CELL-A"}\n', stderr: '' }; });
  if (argvs.join('|') !== '/s/HAND-19/.hq-bin/eln work next --json --seat HAND-19' || claim.code !== 0) return fail('K1-argv', { argvs, claim });
  const notices: string[] = []; let keys = 0;
  const knock = (stdout: string, status: number) => createSeatWorkPull({ seat: 'HAND-19', busy: () => false, hqEln: '/s/HAND-19/.hq-bin/eln', runHq: () => ({ status, stdout, stderr: status === 255 ? 'ssh: connect to host hq-host: timed out' : '' }),
    wipStore: { last: () => undefined, mark: () => {} }, enqueueNotice: (t) => { notices.push(t); }, injectKey: () => { keys++; }, queueWake: {} })();
  const k0 = knock('{"code":0,"cell":{"id":"CELL-A"},"from":null,"line":"claimed CELL-A"}', 0);
  const k3 = knock('{"code":3,"line":"일감 0","breakdown":"board 216 · claimable 0"}', 3);
  const kf = knock('', 255);
  if (JSON.stringify(k0) !== '{"claimed":"CELL-A"}' || JSON.stringify(k3) !== '{"noWork":"일감 0 — board 216 · claimable 0"}' || JSON.stringify(kf) !== '{"noWork":"일감 조회 실패 — HQ work next exit 255: ssh: connect to host hq-host: timed out"}'
    || keys !== 1 || notices.join('|') !== '[SEAT-WORK-PULL · eln work next] claimed CELL-A') return fail('K1-knock', { k0, k3, kf, keys, notices });
  if (!remoteHandCommand('HAND-19', '/s/HAND-19')[2]!.includes(' ELANOUS_HQ_ELN=/s/HAND-19/.hq-bin/eln;')) return fail('K1-tab-command', remoteHandCommand('HAND-19', '/s/HAND-19'));
  ctx.recorder.event('sup:hand-pool-door-reuse', { r1: r1Line, r2: r2.skipped[0], knock: 'hq' });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HAND-POOL-SCALE', title: 'shipped hand_pool policy ⊕ hand-pool graph: ready ÷ idle > 2 for 12 min → +4 per window · cells gone → close after the ritual (floor min_hands) · day budget → blocked · no first turn → quarantined · a ledger-missed switch settles switched (no false cell-multi-writer) · guardian primary', run: handPoolScale },
  { id: 'HAND-POOL-DOOR-REUSE', title: 'the 11-30 «늘림 0/4» shape: dead remote rows are free names for the next remote place (quarantined · live · unknown liveness held) · a remote hand knocks HQ through its wrapper', run: runDoorReuse },
];
