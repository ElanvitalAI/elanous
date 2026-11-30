// SIM-WORLD supervisors · INCIDENT-ONE-OWNER-CLOCK ⊕ LOOP-AGENT-V3-CLOSED-LOOP (대표 11-29 16:2x «오늘 다») — the shared incident
// kit (src/kit/incident) with the SHIPPED policy.yaml, on the real case ledger in the universe. Only the outside is faked:
// the clock, the detections, the seat that claims (or not) and the mail / card sink (a recorder). Live from the first
// minute (no shadow stage — the kit has none).
//   INCIDENT-MERGE-CLOCK     two supervisors see the same fault → ONE incident (both detectors listed · one mail) · a sharper
//                            second detection shortens the clock · owner silent → coordinator → eln OP → 대표 card, each climb
//                            at the exact clock minute · an owner who resolves inside the clock → no climb at all
//   INCIDENT-READBACK        assign → the seat claims inside 15 min → met, nothing else · never claims → at 15 one retry (the
//                            action runs again) → at 30 an incident owned by the issuer · unknown probe = not met at deadline,
//                            raised as its own «미측정» incident (unmeasured:<id> · OUTCOME-CHECK-ONE)
//   INCIDENT-FLOOD-OWNERLESS a detector without owners raises 30 faults → 12 incidents to its coordinator + 1 roll-up (13
//                            mails, not 30) · listed as a demotion candidate · the clock climbs 10 per tick, 4 the next ·
//                            one 대표 card for that detector per hour, the rest fold into it · a named coordinator owns its own
// Engines: legacy = the detectors call the kit directly and a minute timer ticks the ladder · graph = the detectors are
// the shipped units whose ticks raise, read back and climb through the runtime's `incidents` port: the demoted graph bodies
// watchers-check-agent · silence-watch-agent (graphs/triggers/<id>.yaml · readGraphBody card through the demoted tick graph,
// LOOP-AGENT-DEMOTE #40808) and the loop agent hand-steward (agent.yaml through supervisorTick). Literal expectations (OPS-RULES 11) · LLM 0 · no mail out.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkReadbacks, incidentStats, loadIncidentPolicy, raise, readback, readIncidents, readReadbacks, resolve, tick, type IncidentIo, type IncidentNotice, type IncidentPolicy } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type ActionResult, type AgentBody, type AgentPorts, type Observation } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-29T07:00:00Z');
const at = (m: number): Date => new Date(T0 + m * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Sent { readonly m: number; readonly kind: string; readonly to: string; readonly key: string; readonly deadline: number | null }
function universe(ctx: SimWorldScenarioContext, part: string) {
  const stateRoot = join(ctx.universeRoot, `${part}-${ctx.engine}-${ctx.seed}`); mkdirSync(stateRoot, { recursive: true });
  const { policy, error } = loadIncidentPolicy();
  if (!policy) throw new Error(error ?? 'policy');
  let clock = T0;
  const sent: Sent[] = [];
  const io: IncidentIo = { stateRoot, policy, notify: (n: IncidentNotice) => { sent.push({ m: (clock - T0) / 60_000, kind: n.kind, to: n.to, key: n.key, deadline: n.deadlineAt ? (Date.parse(n.deadlineAt) - T0) / 60_000 : null }); } };
  return { stateRoot, policy, io, sent, set: (m: number) => { clock = T0 + m * 60_000; }, now: () => new Date(clock) };
}

/** A shipped detector whose body observes through `observe(m)` (and may act) — graph engine detectors. `<id>-agent` = a demoted
 *  graph body (graphs/triggers · the same card and tick graph as `eln loop body <graph> tick`) · else a loop agent's agent.yaml. */
function agent(id: string, stateRoot: string, io: IncidentIo, body: (m: () => number) => AgentBody) {
  const gb = id.endsWith('-agent') ? readGraphBody(id) : null;
  const card = gb ? gb.card : loadCard(id);
  const memory = fileAgentMemory(stateRoot, id, card.supervisor);
  memory.setLevel('live', card.supervisor, 'sim: live');
  const posts: string[] = [];
  const ports: AgentPorts = { memory, post: (key, to) => { posts.push(`${to}:${key}`); return posts.length; }, beat: () => undefined, llm: null, incidents: io };
  let minute = 0;
  const b = body(() => minute);
  return { card, posts, tick: async (m: number) => { minute = m; return gb
    ? await tickAgent(card, b, ports, at(m), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) })
    : (await supervisorTick(card, b, ports, at(m))).report; } };
}
const quiet = (facts: string[] = []): Observation => ({ kpi: 0, subjects: [], facts });

// ── INCIDENT-MERGE-CLOCK ─────────────────────────────────────────────────────────────────────────────────────────────
async function mergeClock(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = universe(ctx, 'merge');
  const sev = (['P0', 'P1', 'P2'] as const)[ctx.seed % 3]!;           // the first detection's severity
  const CLOCK = { P0: 15, P1: 60, P2: 240 } as const;                  // literal (rule 11) — must equal the shipped policy
  if (!same(w.policy.clockMin, CLOCK) || !same(w.policy.ladder, ['owner', 'coordinator', 'eln_op', 'crown'])) return fail('policy-drift', { clock: w.policy.clockMin, ladder: w.policy.ladder });
  const clock = CLOCK[sev];
  const m0 = 1 + Math.floor(ctx.random() * 4);                          // the first detection minute (1–4)
  const K = 'seat-silent:TC-H-AX-3'; const K2 = 'pane-dead:UX-H-BX-1';
  // detections: A sees K at m0 (owner TC-H-AX-3) · B sees the same fault at m0+3 (sharper when sev ≠ P0) · K2 is resolved inside its clock
  const sharper = 'P0';
  const detections = (m: number, by: 'A' | 'B') => {
    const out: Array<Parameters<typeof raise>[1]> = [];
    if (by === 'A' && m === m0) out.push({ key: K, owner: 'TC-H-AX-3', severity: sev, detail: 'TC-H-AX-3 판단 기록 40분 멈춤', by: 'WATCHERS-CHECK' },
      { key: K2, owner: 'UX-H-BX-1', severity: sev, detail: 'UX-H-BX-1 창 응답 없음', by: 'WATCHERS-CHECK' });
    if (by === 'B' && m === m0 + 3) out.push({ key: K, owner: 'TC-H-AX-3', severity: sharper, detail: 'TC-H-AX-3 침묵 43분', by: 'SILENCE-WATCH' });
    return out;
  };
  const resolveAt = m0 + 13;                                           // the owner of K2 fixes it inside even the P0 clock (15)
  const end = m0 + 3 + 3 * CLOCK[sharper] + 3;
  if (ctx.engine === 'legacy') {
    for (let m = 0; m <= end; m++) {
      w.set(m);
      for (const d of [...detections(m, 'A'), ...detections(m, 'B')]) raise(w.io, d, w.now());
      if (m === resolveAt) resolve(w.io, K2, { by: 'UX-H-BX-1', why: 'pane back' }, w.now());
      tick(w.io, w.now());
    }
  } else {
    const mk = (id: string, by: 'A' | 'B') => agent(id, w.stateRoot, w.io, (minute) => ({
      observe: (c) => { w.set(minute()); for (const d of detections(minute(), by)) raise(w.io, d, c.now); return quiet(); },
      plan: () => [], actions: {},
    }));
    const a = mk('watchers-check-agent', 'A'); const b = mk('silence-watch-agent', 'B');
    for (let m = 0; m <= end; m++) {
      w.set(m);
      await a.tick(m); await b.tick(m);
      if (m === resolveAt) resolve(w.io, K2, { by: 'UX-H-BX-1', why: 'pane back' }, w.now());
    }
  }
  const inc = readIncidents(w.io);
  ctx.recorder.event('incident:merge', { sent: w.sent, n: inc.length });
  const k = inc.filter(i => i.key === K);
  if (k.length !== 1) return fail('one-incident', inc.map(i => i.key));
  const i = k[0]!;
  if (!same(i.meta.detectors, ['WATCHERS-CHECK', 'SILENCE-WATCH']) || i.meta.count !== 2 || i.meta.severity !== sharper) return fail('merged', i.meta);
  // the clock: the first mail's deadline is m0+clock(sev); the sharper detection at m0+3 cuts it to min(that, m0+3+clock(P0))
  const d0 = Math.min(m0 + clock, m0 + 3 + CLOCK[sharper]);
  const c = CLOCK[sharper];
  const want: Sent[] = [
    { m: m0, kind: 'mail', to: 'TC-H-AX-3', key: K, deadline: m0 + clock },
    { m: m0, kind: 'mail', to: 'UX-H-BX-1', key: K2, deadline: m0 + clock },
    { m: d0, kind: 'mail', to: 'TC', key: K, deadline: d0 + c },
    { m: d0 + c, kind: 'mail', to: 'OP', key: K, deadline: d0 + 2 * c },
    { m: d0 + 2 * c, kind: 'card', to: 'CROWN', key: K, deadline: null },
  ];
  if (!same(w.sent, want)) return fail('ladder-minutes', { got: w.sent, want });
  if (i.state !== 'escalated') return fail('escalated', i.state);
  const k2 = inc.find(x => x.key === K2);
  if (k2?.state !== 'resolved') return fail('resolved-inside-clock', k2);
  return { ok: true };
}

// ── INCIDENT-READBACK ────────────────────────────────────────────────────────────────────────────────────────────────
async function readbackScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = universe(ctx, 'readback');
  const dl = 15; // literal (rule 11): assign → claim within 15 min
  if (w.policy.readback.deadlineMin.assign !== dl || w.policy.readback.retry !== 1 || w.policy.readback.severity !== 'P1') return fail('policy-drift', w.policy.readback);
  const claimAt = 2 + Math.floor(ctx.random() * (dl - 3));             // HAND-A claims inside its deadline
  const claims = new Map<string, number>();                            // cell → minute the seat claimed it
  const unknownFor = ctx.seed % 2 === 0 ? 'CELL-C' : null;             // even seeds: CELL-C's source is unreadable (probe null)
  const assigns: Array<{ m: number; t: string }> = [];
  const plan = [{ m: 0, cell: 'CELL-A', seat: 'HAND-A' }, { m: 0, cell: 'CELL-B', seat: 'HAND-B' }, ...(unknownFor ? [{ m: 0, cell: 'CELL-C', seat: 'HAND-C' }] : [])];
  const probe = (rb: { target: string; ref?: string }): boolean | null => {
    const cell = (rb.ref ?? '').replace(/^cell:/u, '');
    if (cell === unknownFor) return null;
    return claims.has(cell);
  };
  const end = 2 * dl + 4;
  if (ctx.engine === 'legacy') {
    for (let m = 0; m <= end; m++) {
      w.set(m);
      if (m === claimAt) claims.set('CELL-A', m);
      const chk = checkReadbacks(w.io, w.now(), probe, { by: 'DSP' });
      for (const r of chk.retry) assigns.push({ m, t: `${r.ref}@${r.target}` });
      for (const p of plan.filter(x => x.m === m)) { assigns.push({ m, t: `cell:${p.cell}@${p.seat}` }); readback(w.io, { action: 'assign', target: p.seat, by: 'DSP', act: 'assign', ref: `cell:${p.cell}` }, w.now()); }
      tick(w.io, w.now());
    }
  } else {
    let minute = 0;
    const a = agent('hand-steward', w.stateRoot, w.io, (mm) => {
      const body: AgentBody = {
        observe: () => { minute = mm(); w.set(minute); if (minute === claimAt) claims.set('CELL-A', minute); return quiet(); },
        plan: () => plan.filter(p => p.m === minute).map(p => ({ action: 'assign', target: `${p.cell}@${p.seat}`, why: 'sim: idle hand · ready cell' })),
        actions: { assign: { describe: 'sim assign', run: (t): ActionResult => {
          assigns.push({ m: minute, t: `cell:${t}` });
          const [cell, seat] = t.split('@') as [string, string];
          return { ok: true, line: `${cell} → ${seat}`, ref: `cell:${cell}`, readback: { action: 'assign', target: seat, ref: `cell:${cell}` } };
        } } },
        readback: (rb) => probe(rb),
      };
      return body;
    });
    for (let m = 0; m <= end; m++) await a.tick(m);
  }
  const rbs = readReadbacks(w.stateRoot).map(r => `${r.ref}:${r.state}:${r.attempt}`).sort();
  ctx.recorder.event('incident:readback', { rbs, assigns, sent: w.sent });
  const wantRb = ['cell:CELL-A:met:0', 'cell:CELL-B:failed:1', ...(unknownFor ? ['cell:CELL-C:failed:1'] : [])];
  if (!same(rbs, wantRb)) return fail('readbacks', rbs);
  // assigns: each at 0 · the retry of B (and C) at the first deadline — A never again
  const wantAssigns = ['0:cell:CELL-A@HAND-A', '0:cell:CELL-B@HAND-B', ...(unknownFor ? ['0:cell:CELL-C@HAND-C'] : []), `${dl}:cell:CELL-B@HAND-B`, ...(unknownFor ? [`${dl}:cell:CELL-C@HAND-C`] : [])];
  if (!same(assigns.map(x => `${x.m}:${x.t}`).sort(), wantAssigns.sort())) return fail('retry-once', assigns);
  const keys = readIncidents(w.io).map(i => `${i.key}:${i.owner}:${i.meta.severity}`).sort();
  // OUTCOME-CHECK-ONE: CELL-C's source never read (probe null) → its own «미측정» key, not folded into «not met»
  const wantKeys = [`readback:assign:HAND-B:cell:CELL-B:DSP:P1`, ...(unknownFor ? [`unmeasured:assign:HAND-C:cell:CELL-C:DSP:P1`] : [])];
  if (!same(keys, wantKeys.sort())) return fail('readback-incident', keys);
  const first = w.sent.filter(s => s.key.startsWith('readback:') || s.key.startsWith('unmeasured:')).map(s => `${s.m}:${s.to}`);
  if (!same(first, [`${2 * dl}:DSP`, ...(unknownFor ? [`${2 * dl}:DSP`] : [])])) return fail('incident-mail', first);
  return { ok: true };
}

// ── INCIDENT-FLOOD-OWNERLESS ─────────────────────────────────────────────────────────────────────────────────────────
async function floodOwnerless(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = universe(ctx, 'flood');
  const p: IncidentPolicy = w.policy;
  // literal expectations (rule 11) — the shipped policy must say the same, else the scene is red before it starts
  const N = 30; const cap = 12; const sev = 'P1'; const c = 60;
  if (p.flood.openPerDetectorMax !== cap || p.flood.mailPerTickMax !== 10 || p.flood.crownPerDetectorH !== 1 || p.clockMin[sev] !== c) return fail('policy-drift', p.flood);
  const base = Math.floor(ctx.random() * 1000);
  const DET = 'TC-H-SIM'; // a TC-family detector: owner-less faults go to its coordinator TC (policy families)
  const faults = Array.from({ length: N }, (_, i) => ({ key: `ghost-run:${base + i}`, owner: null, severity: sev, detail: `run ${base + i} 주인 없음`, by: DET }));
  // also: an owner-less detection that names its coordinator → that coordinator owns it (not the default)
  const named = { key: `cell-stuck:UX-${base}`, owner: '', coordinator: 'UX', severity: sev, detail: 'UX 칸 멈춤', by: 'OTHER-DETECTOR' };
  if (ctx.engine === 'legacy') {
    w.set(0); for (const f of faults) raise(w.io, f, w.now()); raise(w.io, named, w.now());
    for (let m = 1; m <= 2 * c + 2; m++) { w.set(m); tick(w.io, w.now()); }
  } else {
    const a = agent('watchers-check-agent', w.stateRoot, w.io, (mm) => ({
      observe: (cx) => { w.set(mm()); if (mm() === 0) { for (const f of faults) raise(w.io, f, cx.now); raise(w.io, named, cx.now); } return quiet(); },
      plan: () => [], actions: {},
    }));
    // the runtime climbs only incidents its own address detected — this detector is not a loop agent, so its owner domain ticks
    for (let m = 0; m <= 2 * c + 2; m++) { await a.tick(m); w.set(m); tick(w.io, w.now()); }
  }
  const inc = readIncidents(w.io);
  const flood = inc.find(i => i.key === `flood:${DET}`);
  const fromDet = inc.filter(i => i.meta.detectors[0] === DET);
  ctx.recorder.event('incident:flood', { n: inc.length, sent: w.sent.length });
  if (fromDet.length !== cap + 1 || !flood || flood.meta.count !== N - cap) return fail('roll-up', { n: fromDet.length, flood: flood?.meta });
  const at0 = w.sent.filter(s => s.m === 0);
  if (at0.length !== cap + 2) return fail('mails-at-0', at0.length);                           // 12 + roll-up + the named-coordinator one
  if (at0.filter(s => s.key.startsWith('ghost-run:') || s.key.startsWith('flood:')).some(s => s.to !== 'TC')) return fail('ownerless→coordinator', at0);
  if (at0.find(s => s.key === named.key)?.to !== 'UX') return fail('named-coordinator', at0);
  const st = incidentStats(w.io, at(1));
  if (!same(st.ownerlessDetectors, [{ detector: DET, n: cap }])) return fail('demote-candidate', st.ownerlessDetectors);
  // the clock at c: 14 due (UX + roll-up + 12 ghosts) → 10 mails this tick (mail_per_tick_max) · 4 the next minute
  const atC = w.sent.filter(s => s.m === c); const atC1 = w.sent.filter(s => s.m === c + 1);
  if (atC.length !== 10 || atC1.length !== 4) return fail('per-tick-cap', { atC: atC.length, atC1: atC1.length });
  // the 대표 rung at 2c: one card per first detector per hour — UX's (OTHER-DETECTOR) and the first of TC-H-SIM; 12 fold
  const cards = w.sent.filter(s => s.kind === 'card').map(s => `${s.m}:${s.key.split(':')[0]}`);
  if (!same(cards, [`${2 * c}:cell-stuck`, `${2 * c}:flood`])) return fail('crown-cards', cards);
  const folded = inc.filter(i => i.meta.foldedInto).length;
  if (folded !== cap) return fail('folded', folded);
  const ux = w.sent.filter(s => s.key === named.key).map(s => `${s.m}:${s.to}`);
  if (!same(ux, ['0:UX', `${c}:OP`, `${2 * c}:CROWN`])) return fail('ux-ladder', ux);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'INCIDENT-MERGE-CLOCK', title: 'two supervisors · one fault → one incident · owner silent → coordinator → eln OP → CEO at the exact clock minutes · resolved inside the clock → no climb', run: mergeClock },
  { id: 'INCIDENT-READBACK', title: 'assign → claim readback: met inside 15 → closed · not met → one retry at 15 → incident at 30 · unknown probe never counts as met', run: readbackScene },
  { id: 'INCIDENT-FLOOD-OWNERLESS', title: '30 owner-less faults → 12 incidents to the coordinator + 1 roll-up · demotion candidate · 10 climbs per tick · one CEO card per detector per hour', run: floodOwnerless },
];
