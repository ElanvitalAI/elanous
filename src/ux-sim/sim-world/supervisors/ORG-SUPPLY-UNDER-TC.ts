// ORG-SUPPLY-UNDER-TC ⊕ TC-STALE-PRESCRIPTION-CLOSE (지시 12-18 13:2x «BRD·DSP·RUN-DOCTOR 를 TC 소속으로 — TC 가 칸 공급부터 착지까지 흐름
// 전체를 책임» · 13:3x «병목 의사도 TC 소속 · 사다리 = 단계 주인 → TC(지렛대) → OP 는 crown·예산·조직만»). No shadow mode.
// S: 12-18 13:2x tc-super-agent «acted-0 205분» — its front-red row waited 3355 min on WIN-BUNDLED-PWSH7-RUNTIME, whose PR #47711 had
//    landed · the supply levers (BRD ready · DSP reassign) were not on TC's table (OP direct organs) · the doctor's rung 4 parked
//    land-ratchet 58 h · merge-conflict 59 h at OP.
// Synthetic events on the shipped tables (tc-stage-jam · rx-levers · coordinator-authority · cos-capacity escalation · liaison-map):
//   ORG          BRD · DSP · RUN-DOCTOR climb to TC · retired BOTTLENECK-DOCTOR aliases TC · OP keeps no supply organ
//   SUPPLY-BRD   claimable 0 · 7 hands asking (claim_requests_unanswered 7 · idle_with_work 0) → TC supply row to BRD → brd-ready-refill clears
//                the landed predecessor (undo first) → done → ready_binding 0 → verified
//   SUPPLY-NONE  nothing blocked by a landed predecessor → the lever fails with the facts → the row climbs to TC (never COS / OP)
//   SUPPLY-DSP   idle_with_work 3 → the row goes to DSP → dsp-reassign re-fires the fleet conductor → done
//   STALE        the front red's cell landed → its row closes «done» with the PR · the next red is the front red
//   DOCTOR-RUNG  a failed land episode climbs to the TC rung → the TC lever row (TRAIN-MANAGER land-queue-jam) is written FIRST, then the
//                TC mail · TRAIN-MANAGER's tick pulls it · a spent ladder of a flow cause asks TC, not OP
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { judgeCoordinator, observeCoordinatorOrgan, prescriptionsPath, staleFrontRedRows, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { landedPrOf } from '../../../kit/elan-organ/cell-landed.js';
import type { SeatCellState } from '../../../kit/elan-organ/sources.js';
import { brdReadyRefillLever, dspReassignLever, handTabRestartLever, type RefillCell } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { loopMembership, readAgents } from '../../../kit/supervisor-index/owners.js';
import { cycle, doctorHome, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { livePorts, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { decide, draft, MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-18T04:20:00.000Z'); // 13:20 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const T = { lands_per_hour: 30, greens_per_hour: 10 };
const OK = { greens_per_hour: 10, judge_queue_median_wait: 100, lands_per_hour: 31, land_queue_depth: 2 };
const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

function universe(ctx: SimWorldScenarioContext, name: string) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };
  const tc = (min: number, facts: Record<string, number>) => observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min), actPort: false, mail,
    stageFacts: () => ({ facts, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  const rows = (part: string) => readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.includes(part));
  return { root, tc, rows };
}

function org(): SimWorldScenarioOutcome | null {
  const doc = parseYaml(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, { up?: string; down?: string[]; aliases?: string[] }> };
  const ups = ['BRD', 'DSP', 'RUN-DOCTOR'].map(a => doc.actors[a]?.up);
  // LEAD-CONSOLIDATE-9 (#49137): TC owns diagnosis; the doctor is its historical alias.
  if (doc.actors['BOTTLENECK-DOCTOR'] || !doc.actors.TC?.aliases?.includes('BOTTLENECK-DOCTOR'))
    return fail('ORG: the retired doctor resolves to TC', doc.actors.TC);
  if (ups.some(u => u !== 'TC')) return fail('ORG: the supply organs climb to TC', ups);
  if ((doc.actors.OP?.down ?? []).some(a => ['BRD', 'DSP', 'RUN-DOCTOR'].includes(a))) return fail('ORG: OP keeps no supply organ', doc.actors.OP?.down);
  // the loops themselves live in the TC space, and TC's supply levers keep their hourly limits (from #48420)
  const members = loopMembership(readAgents(REPO));
  const spaces = ['brd', 'dsp', 'run-doctor'].map(id => members.find(m => m.id === id)?.space);
  if (spaces.some(space => space !== 'TC')) return fail('ORG: the supply loops belong to the TC space', spaces);
  const authority = parseYaml(readFileSync(join(REPO, 'graphs/policies/coordinator-authority.yaml'), 'utf8')).organs.tc.decisions as Record<string, { owner: string; per_hour_max: number }>;
  const limits = ['brd-ready-refill', 'dsp-reassign'].map(id => [authority[id]?.owner, authority[id]?.per_hour_max]);
  if (JSON.stringify(limits) !== '[["BRD",2],["DSP",4]]') return fail('ORG: BRD and DSP keep their hourly limits', limits);
  const causes = loadDoctor().policy.escalation?.op_causes ?? {};
  if (causes.host_load_per_cpu !== 'budget' || Object.values(causes).some(c => !['crown', 'budget', 'org'].includes(c))) return fail('ORG: OP receives only crown, budget and org causes', causes);
  // a self-breach climbs to TC and ends there — no actor's ladder reaches COS or OP (OP gets crown · budget · org causes only)
  const sb = parseYaml(readFileSync(join(REPO, 'graphs/policies/self-breach-levers.yaml'), 'utf8')) as { actors: Record<string, { escalate?: string[] }> };
  const ladders = Object.entries(sb.actors).filter(([, a]) => JSON.stringify(a.escalate ?? []) !== '["TC"]').map(([id, a]) => `${id}:${(a.escalate ?? []).join('>')}`);
  if (ladders.length) return fail('ORG: every self-breach ladder ends at TC (not COS · not OP)', ladders);
  return null;
}

// the board: CHILD (P0) waits on PARENT, whose PR landed (#47711) but whose cell stays yellow on its judge receipt (12-18 13:2x replay)
function refillPorts(cells: RefillCell[], landed: Record<string, number>) {
  const writes: Array<{ cell: string; keep: readonly string[]; why: string }> = []; const undo: unknown[] = [];
  return { writes, undo, ports: {
    cells: () => cells, statusOf: (id: string) => (id in landed || id === 'OPEN-DEP' ? 'yellow' : 'green'),
    landedOf: (id: string) => landed[id] ?? null,
    writeUndo: (rows: unknown) => { undo.push(rows); return '/undo/brd-ready-refill.json'; },
    setPredecessors: (cell: string, _v: string, keep: readonly string[], why: string) => { writes.push({ cell, keep, why }); },
  } };
}
const STARVED = { ...OK, ready_to_claim_per_hour: 0, ready_binding: 1, idle_with_work: 0, claim_requests_unanswered: 7 };

async function supplyBrd(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'supply-brd');
  const o = await u.tc(0, STARVED);
  const row = u.rows(':stage-jam:supply:ready-starved')[0];
  if (o.stageJam?.stage !== 'supply' || row?.actor !== 'BRD' || row.verify !== 'ready_binding <= 0') return fail('SUPPLY-BRD: claimable 0 with 7 hands asking → one supply row to BRD', { sj: o.stageJam, row });
  const f = refillPorts([{ id: 'CHILD', version: '0.4.19', predecessors: ['PARENT', 'DONE-DEP'] }, { id: 'REAL', version: '0.4.19', predecessors: ['OPEN-DEP'] }], { PARENT: 47711 });
  const h = subRxTick({ stateRoot: u.root, actor: 'BRD', now: at(1), levers: { 'brd-ready-refill': brdReadyRefillLever(f.ports) } });
  if (h.pulled.length !== 1 || h.pulled[0]!.lever !== 'brd-ready-refill' || h.handedUp.length) return fail('SUPPLY-BRD: BRD pulls brd-ready-refill once', h);
  if (f.undo.length !== 1 || JSON.stringify(f.writes.map(w => [w.cell, w.keep])) !== JSON.stringify([['CHILD', ['DONE-DEP']]]) || !f.writes[0]!.why.includes('PARENT landed #47711'))
    return fail('SUPPLY-BRD: undo first · only CHILD loses its landed predecessor (the open dependency of REAL is kept)', f);
  if (u.rows(':stage-jam:supply:')[0]?.status !== 'done') return fail('SUPPLY-BRD: done', u.rows(':stage-jam:supply:')[0]);
  await u.tc(10, { ...STARVED, ready_to_claim_per_hour: 31, ready_binding: 0, claim_requests_unanswered: 0 });
  if (u.rows(':stage-jam:supply:')[0]?.status !== 'verified') return fail('SUPPLY-BRD: verified when the hands are answered', u.rows(':stage-jam:supply:')[0]);
  ctx.recorder.event('supply-brd', { why: h.pulled[0]!.why, writes: f.writes.map(w => w.cell) });
  return null;
}

async function supplyNone(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'supply-none');
  await u.tc(0, STARVED);
  const f = refillPorts([{ id: 'REAL', version: '0.4.19', predecessors: ['OPEN-DEP'] }], {});
  const h = subRxTick({ stateRoot: u.root, actor: 'BRD', now: at(1), levers: { 'brd-ready-refill': brdReadyRefillLever(f.ports) } });
  if (h.pulled.length || h.handedUp.length !== 1 || h.handedUp[0]!.to !== 'TC' || !h.handedUp[0]!.why.includes('true ready starvation')) return fail('SUPPLY-NONE: nothing stale → the row climbs to TC with the facts (not COS · not OP)', h);
  if (f.writes.length || f.undo.length) return fail('SUPPLY-NONE: no write, no undo', f);
  ctx.recorder.event('supply-none', { to: h.handedUp[0]!.to, why: h.handedUp[0]!.why });
  return null;
}

async function supplyDsp(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const u = universe(ctx, 'supply-dsp');
  await u.tc(0, { ...STARVED, ready_to_claim_per_hour: 4, idle_with_work: 3 });
  const row = u.rows(':stage-jam:supply:hands-idle-with-work')[0];
  if (row?.actor !== 'DSP') return fail('SUPPLY-DSP: hands idle beside ready cells → the row goes to DSP', row);
  const fired: string[] = [];
  const h = subRxTick({ stateRoot: u.root, actor: 'DSP', now: at(1), levers: { 'dsp-reassign': dspReassignLever({ conductor: 'fleet-conductor', fire: (g) => { fired.push(g); return { ok: true, line: 'queued' }; } }) } });
  if (h.pulled.length !== 1 || JSON.stringify(fired) !== '["fleet-conductor"]') return fail('SUPPLY-DSP: DSP re-fires the fleet conductor once', { h, fired });
  ctx.recorder.event('supply-dsp', { why: h.pulled[0]!.why });
  return null;
}

function stale(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const spec = loadOrgans().flatMap(o => (o.spec ? [o.spec] : [])).find(o => o.id === 'tc')!;
  const since = '2026-12-16T00:25:00.000Z'; // 3355 min before 13:20 KST
  const pending = [{ id: 'WIN-BUNDLED-PWSH7-RUNTIME@0.4.19', since, landed: 47711 }, { id: 'NEXT-RED@0.4.19', since: '2026-12-16T22:00:00.000Z' }];
  const j = judgeCoordinator(spec, 'tc-super-agent', { pending, members: {}, hands: null }, T0);
  if (j.frontRed?.unit !== 'NEXT-RED@0.4.19' || j.kpi.seatCellsWaiting !== 1 || JSON.stringify(j.landedYellow) !== JSON.stringify([{ unit: 'WIN-BUNDLED-PWSH7-RUNTIME@0.4.19', pr: 47711 }]))
    return fail('STALE: the landed cell leaves the hand KPI and the front red', j);
  const open = { kind: 'rx' as const, id: `tc:WIN-BUNDLED-PWSH7-RUNTIME@0.4.19@${since}`, elan: 'TC', kpi: 'oldest_cell_wait_min', symptom: 's', actor: 'DSP', door: 'eln work next --seat TC',
    due: at(60).toISOString(), verify: 'oldest_cell_wait_min <= 1440', succession: ['TC', 'OP'], step: 0, status: 'open' as const, at: since };
  // r1t m5: the close reads the cell's own state (never «not in pending») — landed in the window closes · off the window / still
  // yellow on this seat / a negated claim («#47711 MERGED 아님» → landedPrOf null → no landed) is kept
  const state = (s: Partial<SeatCellState>) => () => ({ status: 'yellow', owner: 'TC', inWindow: true, ...s });
  const closing = staleFrontRedRows([open], 'TC', state({ landed: 47711 }), 'tc', 'TC', T0);
  if (closing.length !== 1 || closing[0]!.status !== 'done' || !(closing[0]!.why ?? '').includes('landed (#47711)')) return fail('STALE: the 3355-min row closes done with the PR', closing);
  const kept = [state({ landed: 47711, inWindow: false }), state({}), () => null].map(f => staleFrontRedRows([open], 'TC', f, 'tc', 'TC', T0).length);
  if (kept.some(n => n !== 0)) return fail('STALE: off the window · still yellow on the seat · unknown cell → kept', kept);
  if (landedPrOf(['#47711 MERGED 아님', 'PR #47711 착지하지 못함 — merge-conflict']) !== null) return fail('STALE: a negated landing claim is no landing', null);
  ctx.recorder.event('stale', { closed: closing[0]!.id, next: j.frontRed?.unit });
  return null;
}

function doctorRung(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const root = mkdtempSync(join(ctx.universeRoot, 'doctor-'));
  const config = loadDoctor();
  const ladder = config.policy.escalation!;
  if (ladder.exhausted_request_owner !== 'TC' || ladder.default.rungs.at(-1)?.owner !== 'TC') return fail('DOCTOR-RUNG: the shipped ladder ends at TC', ladder);
  const now = T0.getTime();
  const episode: Episode = { id: 'lands_per_hour@2026-12-16T00:00:00.000Z:rung-2', stage: 'land', owner: 'TRAIN-MANAGER', action: 'Restore landing throughput',
    cause_key: 'lands_per_hour', metric: 'lands_per_hour', bound: 30, below: true, score: 0, due_at: new Date(now - MINUTE).toISOString(),
    verify: 'lands_per_hour>=30', opened: now - (ladder.escalate_after_min + 1) * MINUTE, failures: 2, checked: now - MINUTE, rung: 2, state: 'failed', hosts: [] };
  mkdirSync(doctorHome(root), { recursive: true });
  writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
  const candidate = { stage: 'land', owner: 'TRAIN-MANAGER', action: 'Restore landing throughput', cause_key: 'lands_per_hour', metric: 'lands_per_hour', bound: 30, below: true, score: 0 };
  const facts = { at: now, throughputAt: null, overloadedHosts: [], metrics: { lands_per_hour: 5, land_queue_depth: 27 },
    risk: { at: T0.toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } } as unknown as Parameters<typeof cycle>[1];
  const report = cycle(root, facts, candidate, { ...candidate, due_at: episode.due_at, verify: episode.verify }, config.policy, livePorts(root, now)) as Record<string, unknown>;
  if (report.outcome !== 'escalated' || report.new_owner !== 'TC' || typeof report.tc_lever !== 'string') return fail('DOCTOR-RUNG: rung 3 = TC with the lever fired', report);
  const row = readRx(prescriptionsPath(root, 'tc')).find(r => r.id === report.tc_lever);
  if (row?.actor !== 'TRAIN-MANAGER' || row.verify !== 'lands_per_hour >= 30') return fail('DOCTOR-RUNG: one TC row to TRAIN-MANAGER (land-queue-jam) with a machine verify', row);
  const pulled: string[] = [];
  const h = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: at(1), levers: { 'land-repair-lane': (rx) => { pulled.push(rx.id); return { ok: true, why: 'repair lane woken' }; } } });
  if (h.pulled.length !== 1 || pulled[0] !== report.tc_lever) return fail('DOCTOR-RUNG: TRAIN-MANAGER pulls the lever on its own tick', h);
  ctx.recorder.event('doctor-rung', { lever: report.tc_lever, previous: report.previous_owner });
  return null;
}

// r1t m2 · m3 · m4: the impl rung → RUN-DOCTOR hand-tab-restart (pulled on its own tick) · the pregate rung (doctor stage test) →
// GATE-DESK gate-room-request, its row written BEFORE the TC mail · a failed lever write is kept on the episode and retried next tick
function doctorStages(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const config = loadDoctor();
  const ladder = config.policy.escalation!;
  const now = T0.getTime();
  const run = (name: string, stage: string, metric: string, verify: string, wrap?: (p: ReturnType<typeof livePorts>, calls: string[]) => ReturnType<typeof livePorts>, cause = metric) => {
    const root = mkdtempSync(join(ctx.universeRoot, `${name}-`));
    const episode: Episode = { id: `${cause}@2026-12-16T00:00:00.000Z:rung-2`, stage, owner: 'X', action: 'a', cause_key: cause, metric, bound: 0, below: false, score: 0,
      due_at: new Date(now - MINUTE).toISOString(), verify, opened: now - (ladder.escalate_after_min + 1) * MINUTE, failures: 2, checked: now - MINUTE, rung: 2, state: 'failed', hosts: [] };
    mkdirSync(doctorHome(root), { recursive: true });
    writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
    const candidate = { stage, owner: 'X', action: 'a', cause_key: cause, metric, bound: 0, below: false, score: 0 };
    const facts = (t: number) => ({ at: t, throughputAt: null, overloadedHosts: [], metrics: { [metric]: 9 }, risk: { at: T0.toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } }) as unknown as Parameters<typeof cycle>[1];
    const calls: string[] = [];
    const ports = (t: number) => { const p = livePorts(root, t); return wrap ? wrap(p, calls) : p; };
    const tick = (t: number) => cycle(root, facts(t), candidate, { ...candidate, due_at: episode.due_at, verify }, config.policy, ports(t)) as Record<string, unknown>;
    return { root, tick, calls };
  };
  // impl → RUN-DOCTOR · hand-tab-restart pulled on RUN-DOCTOR's tick
  const impl = run('impl', 'impl', 'stalled_hands', 'stalled_hands<=0');
  const ri = impl.tick(now);
  const irow = readRx(prescriptionsPath(impl.root, 'tc')).find(r => r.id === ri.tc_lever);
  if (irow?.actor !== 'RUN-DOCTOR') return fail('IMPL-RUNG: the impl rung writes a RUN-DOCTOR lever row', { ri, irow });
  const fired: string[] = [];
  const hi = subRxTick({ stateRoot: impl.root, actor: 'RUN-DOCTOR', now: at(1), levers: { 'hand-tab-restart': handTabRestartLever({ graph: 'hand-tab-health', fire: g => { fired.push(g); return { ok: true, line: 'queued' }; } }) } });
  if (hi.pulled.length !== 1 || fired[0] !== 'hand-tab-health') return fail('IMPL-RUNG: RUN-DOCTOR pulls hand-tab-restart on its tick', { hi, fired });
  // pregate (doctor stage test) → GATE-DESK · the lever row before the mail
  const pre = run('pregate', 'test', 'pregate_waiting', 'pregate_waiting<=3', (p, calls) => ({ ...p,
    tcLever: (row, lever) => { calls.push('lever'); return p.tcLever!(row, lever); }, prescribe: row => { calls.push('mail'); return p.prescribe(row); } }));
  const rp = pre.tick(now);
  const prow = readRx(prescriptionsPath(pre.root, 'tc')).find(r => r.id === rp.tc_lever);
  if (prow?.actor !== 'GATE-DESK' || JSON.stringify(pre.calls) !== '["lever","mail"]') return fail('PREGATE-RUNG: GATE-DESK lever row first, then the TC mail', { rp, calls: pre.calls });
  // a failed write → kept · retried on the next tick → written
  let fails = 1;
  const flaky = run('flaky', 'land', 'lands_per_hour', 'lands_per_hour>=30', p => ({ ...p, tcLever: (row, lever) => (fails-- > 0 ? { ok: false as const, why: 'ledger lock busy' } : p.tcLever!(row, lever)) }));
  const f1 = flaky.tick(now);
  if (f1.tc_lever !== null || f1.tc_lever_failed !== 'ledger lock busy') return fail('RETRY: the failed write is reported, not swallowed', f1);
  const f2 = flaky.tick(now + MINUTE);
  const retried = (f2.tc_lever_retry as { id?: string } | undefined)?.id;
  if (!retried || !readRx(prescriptionsPath(flaky.root, 'tc')).some(r => r.id === retried)) return fail('RETRY: the next tick writes the row', f2);
  // #47893 r1u m1: the lever is keyed by (stage, cause_key) — supply idle_with_work → DSP (not BRD) · ready_to_claim → BRD (the stage
  // default) · land ratchet and merge-conflict stay two levers (never one land-queue-jam row)
  const leverOf = (name: string, stage: string, metric: string, verify: string, cause?: string) => {
    const w = run(name, stage, metric, verify, undefined, cause); const r = w.tick(now);
    const row = readRx(prescriptionsPath(w.root, 'tc')).find(x => x.id === r.tc_lever);
    return row ? `${row.actor}:${/^tc:stage-jam:[^:]+:([^@]+)@/u.exec(row.id)?.[1]}` : `none(${JSON.stringify(r)})`;
  };
  // #47893 r1v m1: the real path — the shipped policy's decide() → draft() keys the idle-hands episode (never an injected cause_key) →
  // cycle at the TC rung → the DSP lever row
  {
    const root = mkdtempSync(join(ctx.universeRoot, 'sup-real-'));
    const f = { at: now, throughputAt: null, overloadedHosts: [], metrics: { idle_with_work: 3, lands_per_hour: 31, greens_per_hour: 10 },
      risk: { at: T0.toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } } as unknown as Parameters<typeof cycle>[1];
    const cand = decide(f, config.policy, config.risk, config.targets, config.owners).candidates[0];
    const d = draft(cand, now, config.policy);
    if (!cand || !d || d.stage !== 'supply' || d.cause_key !== 'idle-hands') return fail('REAL-PATH: decide keys the idle hands episode «idle-hands» on supply', { cand, d });
    const ep: Episode = { ...d, id: `${d.cause_key}@2026-12-16T00:00:00.000Z:rung-2`, opened: now - (ladder.escalate_after_min + 1) * MINUTE, failures: 2, checked: now - MINUTE, rung: 2, state: 'failed', hosts: [] };
    mkdirSync(doctorHome(root), { recursive: true });
    writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [ep], sample: null, missed: 0 }));
    const r = cycle(root, f, cand, d, config.policy, livePorts(root, now)) as Record<string, unknown>;
    const row = readRx(prescriptionsPath(root, 'tc')).find(x => x.id === r.tc_lever);
    if (r.new_owner !== 'TC' || row?.actor !== 'DSP' || !row.id.includes(':hands-idle-with-work@')) return fail('REAL-PATH: decide → cycle gives the DSP dsp-reassign row (not BRD)', { r, row });
    const fired: string[] = [];
    const h = subRxTick({ stateRoot: root, actor: 'DSP', now: at(1), levers: { 'dsp-reassign': dspReassignLever({ conductor: 'fleet-conductor', fire: (g) => { fired.push(g); return { ok: true, line: 'queued' }; } }) } });
    if (h.pulled[0]?.lever !== 'dsp-reassign' || fired[0] !== 'fleet-conductor') return fail('REAL-PATH: DSP pulls dsp-reassign on its tick', h);
  }
  const keyed = [leverOf('sup-idle', 'supply', 'idle_with_work', 'idle_with_work<=0', 'idle-hands'), leverOf('sup-ready', 'supply', 'ready_to_claim_per_hour', 'ready_to_claim_per_hour>=30'),
    leverOf('land-ratchet', 'land', 'lands_per_hour', 'lands_per_hour>=30', 'land-ratchet'), leverOf('land-conflict', 'land', 'lands_per_hour', 'lands_per_hour>=30', 'land-merge-conflict'),
    leverOf('land-stall', 'land', 'train_stall_min', 'train_stall_min<=40', 'train-stall')];
  if (JSON.stringify(keyed) !== JSON.stringify(['DSP:hands-idle-with-work', 'BRD:ready-starved', 'TRAIN-MANAGER:land-ratchet', 'TRAIN-MANAGER:land-merge-conflict', 'TRAIN-MANAGER:land-queue-jam']))
    return fail('CAUSE-KEYED: (stage, cause_key) picks the lever · the stage default only for an unlisted cause', keyed);
  // the two land rows meet two different answers on TRAIN-MANAGER's tick: merge-conflict → the repair lane · ratchet → structural card
  const lr = run('land-two', 'land', 'lands_per_hour', 'lands_per_hour>=30', undefined, 'land-ratchet'); lr.tick(now);
  const lc = run('land-two-c', 'land', 'lands_per_hour', 'lands_per_hour>=30', undefined, 'land-merge-conflict'); lc.tick(now);
  const repair = (root: string) => subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: at(1), levers: { 'land-repair-lane': () => ({ ok: true, why: 'repair lane woken' }) } });
  const hr = repair(lr.root); const hc = repair(lc.root);
  const ratchet = readRx(prescriptionsPath(lr.root, 'tc')).find(r => r.id.includes(':land-ratchet@'));
  if (hr.pulled.length || ratchet?.status !== 'carded' || !ratchet.no_act_door?.includes('ratchet')) return fail('CAUSE-KEYED: ratchet structural card', { hr, ratchet });
  if (hc.pulled[0]?.lever !== 'land-repair-lane') return fail('CAUSE-KEYED: a merge-conflict row pulls the repair lane', hc);
  ctx.recorder.event('doctor-stages', { impl: ri.tc_lever, pregate: rp.tc_lever, retried, keyed });
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const o = org(); if (o) return o;
  for (const s of [supplyBrd, supplyNone, supplyDsp]) { const r = await s(ctx); if (r) return r; }
  for (const s of [stale, doctorRung, doctorStages]) { const r = s(ctx); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ORG-SUPPLY-UNDER-TC', title: 'TC = 흐름 주인 — 공급 지렛대(BRD ready refill · DSP 재배정) · 착지한 처방 대상 자동 종결 · 병목 의사 사다리 TC 지렛대 먼저', run: scene },
];
