// BRD-BREACH-COOLDOWN-NEXT-LEVER (0.4.18 P0 · OP 12-17 전수 organ-breach-no-act.md): BRD 위반 12틱 중 10틱 행동 0 — «행동 0/0» (plan []
// inside turn_every_min) 4 · «대기 1(쿨다운 — rights-turn 30분 쿨다운 안)» (the card's cooldown 30 over the ACCEL cadence 15) 6. Live
// 12-17 04:20Z~05:06Z: ready_to_claim_per_hour 18–21 < 30 · one act in 8 ticks.
// After: the turn paces on turn_every_min alone, and a breached tick whose turn cools runs the NEXT lever (rights_turn.breach candidates
// in order · rotating away from the last lever · no LLM): ask-dsp for one ready cell of the working board · cell-move = the policy pull.
// The REAL path: the shipped brd card ⊕ rights_turn spec ⊕ rights table (graphs/policies/brd.yaml#rights) on the shared kind, ticked
// through the runtime (tickAgent) with the shipped phase binding (ACCEL --land 30). Fakes: the situation numbers · the boards · the LLM ·
// the ports (recorded). No shadow mode.
//   T+0  turn (LLM · ask-dsp CUR-A) · the pull moves N1 (0.4.11 → 0.4.10)
//   T+6  turn cools → next lever ask-dsp CUR-B (ask-dsp is the first breach candidate)
//   T+12 turn cools → next lever cell-move (rotation) — the pull moves N2 · N3 without stamping the turn
//   T+18 turn again (15 min ACCEL cadence · was deferred by the card's 30)
//   breach ∧ act 0 = 0/4 (≤ 30%) · then nothing applicable (no ready cell · no deficit) → no act, honestly (plan []).
// r1 m1 ⊕ s① ⊕ s② (review 18):
//   T+12 the lever pull's `then` ask-dsp is skipped inside the lever ask gate (T+6 asked) — no duplicate DSP mail
//   T+120..T+180 stock enough (no pull) · 5 ready cells · 5-min ticks · lever_ask_dsp_every_min 10 → lever asks ≤ lever_ask_dsp_max_per_hour 2
//     (rotating cells never re-opens the gate) · the gated ticks plan nothing
//   T+190 situation.json 45 min old (> situation_stale_min 30) → flow unknown · no turn · no lever · unreadable (subject-lost ladder)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { phaseCard } from '../../../loop-agent/v3/supervisor.js';
import { createRightsTurnBody, flowPolicyCard, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { overlayPolicies } from '../../../kit/op-phase/index.js';
import { liveAgentDefs, livePhasePolicy } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-17T04:20:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);
const ASK = JSON.stringify({ summary: '배정 쪽을 움직인다', commands: [{ cmd: 'ask-dsp', cell: 'CUR-A', why: '흐름 미달 — 배정을 늘려 주세요' }] });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'brd'); mkdirSync(root, { recursive: true });
  const base = flowPolicyCard(loadCard('brd'));
  const sub = liveAgentDefs(livePhasePolicy()).subs.find(s => s.actor === 'BRD')!;
  const policies = overlayPolicies(base.policies ?? {}, sub, { phase: 'ACCEL', knobs: {}, targets: { landsPerHour: 30, greensPerHour: 10 } });
  const card = phaseCard(base, policies, 'ready_to_claim_per_hour_min');
  if (card.kpi.target !== 30 || policies.turn_every_min !== 15) return fail('ACCEL: KPI target 30 · turn_every_min 15', { target: card.kpi.target, turn: policies.turn_every_min });
  if (base.rights.cooldownMin !== 30) return fail('the card cooldown is 30 (the one that deferred the 15-min turn)', base.rights);

  const boards = new Map<string, Array<{ id: string; priority: string }>>([
    ['0.4.10', [{ id: 'CUR-A', priority: 'P1' }, { id: 'CUR-B', priority: 'P1' }]],
    ['0.4.11', [{ id: 'N1', priority: 'P0' }]], ['0.4.12', []]]);
  let stock = 10; let flow = 18; let sitAt: string | null = null;
  const calls: string[] = []; let llmCalls = 0;
  const llmN = (): number => llmCalls; // read through a call — the LLM fake bumps it inside tickAgent (no TS literal narrowing)
  const llm: VoiceLlm = { async complete() { llmCalls += 1; return { text: ASK, model: 'fake/sim' }; } };
  const deps: RightsTurnDeps = {
    spec: () => rightsTurnSpecOf('brd'),
    table: ref => loadRights(ref),
    measure: key => (key === 'readyToClaimPerH' ? flow : key === 'readyCells' ? stock : null),
    situation: () => '', situationAt: () => sitAt, tabLive: () => false, context: () => null, llm: () => llm,
    ports: {
      record: (kind, subject) => { calls.push(`record ${kind} ${subject}`); return 'case:rights:sim'; },
      receipt: () => true,
      mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body.slice(0, 40)}`); return 501; },
      eln: argv => {
        if (argv[0] === 'release' && argv[2] === 'move') {
          const id = argv[3]!; const from = argv[argv.indexOf('--from') + 1]!; const to = argv[argv.indexOf('--to') + 1]!;
          const c = boards.get(from)!.find(x => x.id === id)!;
          boards.set(from, boards.get(from)!.filter(x => x.id !== id)); boards.get(to)!.push(c); stock += 1;
          calls.push(`moved ${id} ${from}→${to}`); return { ok: true, out: '' };
        }
        calls.push(`eln ${argv.join(' ')}`); return { ok: true, out: '' };
      },
    },
    post: () => 700,
    boards: () => ({ current: '0.4.10', next: '0.4.11', later: ['0.4.12'] }),
    readyOn: v => (boards.get(v) ?? []).map(c => ({ id: c.id, priority: c.priority })),
  };
  const body = createRightsTurnBody({ stateRoot: root, card: base }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 900, beat: () => {}, llm: null };
  const ticks: Array<{ min: number; r: TickReport; calls: string[] }> = [];
  const tick = async (min: number, pol: Record<string, number> = policies) => {
    const before = calls.length;
    const r = await tickAgent(card, body, ports, at(min), { policies: pol });
    ticks.push({ min, r, calls: calls.slice(before) });
    ctx.recorder.event(`brd-tick-${min}`, { kpiOk: r.kpiOk, planned: r.planned, acted: r.acted, deferred: r.deferred ?? [], failed: r.failed, calls: calls.slice(before) });
    return r;
  };

  const t0 = await tick(0);
  if (t0.acted.length !== 1 || !t0.acted[0]!.startsWith('rights-turn:') || llmN() !== 1) return fail('T+0: the turn acts (one LLM call)', { acted: t0.acted, llmCalls });
  if (!ticks[0]!.calls.includes('moved N1 0.4.11→0.4.10')) return fail('T+0: the turn pull moves N1', ticks[0]!.calls);
  // a new ready cell shows on the next boards after the turn (cells keep arriving) — the deficit (30 − 11) stays
  boards.get('0.4.11')!.push({ id: 'N2', priority: 'P1' }); boards.get('0.4.12')!.push({ id: 'N3', priority: 'P1' });

  const t6 = await tick(6);
  if (t6.kpiOk !== false || t6.planned !== 1 || t6.acted.length !== 1 || !t6.acted[0]!.startsWith('next-lever:lever:ask-dsp:')) return fail('T+6: breach and turn cooldown → one planned and executed ask-dsp lever', { kpiOk: t6.kpiOk, acted: t6.acted, deferred: t6.deferred, planned: t6.planned });
  if (!ticks[1]!.calls.some(c => c.startsWith('mail DSP request [BRD · 배정 요청]'))) return fail('T+6: the lever mails DSP one ask', ticks[1]!.calls);
  if (llmN() !== 1) return fail('T+6: a lever uses no LLM', { llmCalls });

  const t12 = await tick(12);
  if (t12.acted.length !== 1 || t12.acted[0] !== 'next-lever:lever:cell-move') return fail('T+12: rotation → next lever cell-move (the policy pull)', { acted: t12.acted, deferred: t12.deferred, failed: t12.failed });
  const moved12 = ticks[2]!.calls.filter(c => c.startsWith('moved '));
  if (JSON.stringify(moved12) !== JSON.stringify(['moved N2 0.4.11→0.4.10', 'moved N3 0.4.12→0.4.10'])) return fail('T+12: the lever pull moves N2 · N3', ticks[2]!.calls);
  if (ticks[2]!.calls.some(c => c.startsWith('mail DSP'))) return fail('T+12 (r1 s①): the lever pull does not re-mail DSP inside the lever ask gate (T+6 asked)', ticks[2]!.calls);

  const t18 = await tick(18);
  if (t18.acted.length !== 1 || !t18.acted[0]!.startsWith('rights-turn:') || llmN() !== 2) return fail('T+18: the turn again on the 15-min ACCEL cadence (the lever pull did not stamp the turn · no card cooldown 30)', { acted: t18.acted, deferred: t18.deferred, llmCalls });

  const breachedTicks = ticks.filter(t => t.r.kpiOk === false);
  const breachNoAct = breachedTicks.filter(t => t.r.acted.length === 0).length;
  // source: 내부 문서 `SIMKIT` (cell done-when: breach-with-zero-actions ≤ 30%)
  if (!breachedTicks.length || breachNoAct / breachedTicks.length > 0.3) return fail('synthetic breach ∧ act 0 ratio must be ≤ 30%', { breachNoAct, breaches: breachedTicks.length });

  // nothing applicable (working board has no ready cell · stock meets the target) → no lever, no fake act
  boards.set('0.4.10', []); stock = 40;
  const t24 = await tick(24);
  if (t24.planned !== 0 || t24.acted.length !== 0) return fail('T+24: no deterministic lever applies → plan [] (honest 0)', { planned: t24.planned, acted: t24.acted });

  // r1 m1: stock enough (no pull) · many ready cells · consecutive cooling ticks → lever ask-dsp stays inside the policy cap
  if (policies.lever_ask_dsp_max_per_hour !== 2 || policies.lever_ask_dsp_every_min !== 30) return fail('policy keys lever_ask_dsp_* shipped (30 min · 2/h)', policies);
  const fast = { ...policies, lever_ask_dsp_every_min: 10 };   // a looser spacing so the hourly cap is the bound that bites
  boards.set('0.4.10', ['C1', 'C2', 'C3', 'C4', 'C5'].map(id => ({ id, priority: 'P1' }))); stock = 40;
  const leverTicks: Array<{ min: number; asked: boolean; planned: number; dsp: boolean }> = [];
  for (let m = 120; m <= 180; m += 5) {
    const r = await tick(m, fast);
    if (r.acted.some(a => a.startsWith('rights-turn:'))) continue;
    leverTicks.push({ min: m, asked: r.acted.some(a => a.startsWith('next-lever:lever:ask-dsp:')), planned: r.planned, dsp: ticks.at(-1)!.calls.some(c => c.startsWith('mail DSP')) });
  }
  const asks = leverTicks.filter(t => t.asked);
  if (leverTicks.length < 8) return fail('m1: the turn cools on most ticks (consecutive cooling ticks)', leverTicks);
  if (asks.length < 1 || asks.length > 2) return fail('m1: lever ask-dsp ≤ lever_ask_dsp_max_per_hour (2) across 60 min of cooling ticks', leverTicks);
  if (asks.some((a, i) => i > 0 && a.min - asks[i - 1]!.min < 10)) return fail('m1: lever asks are spaced ≥ lever_ask_dsp_every_min', asks);
  if (leverTicks.some(t => !t.asked && (t.planned !== 0 || t.dsp))) return fail('m1: a gated tick plans nothing and mails no DSP', leverTicks);

  // r1 s②: a stale situation snapshot is not the flow now — no turn, no lever, said as unreadable
  sitAt = at(190 - 45).toISOString();
  const tStale = await tick(190);
  if (tStale.planned !== 0 || tStale.acted.length !== 0 || tStale.kpi !== null) return fail('s②: stale situation (45 min > 30) → kpi unknown · plan []', { planned: tStale.planned, acted: tStale.acted, kpi: tStale.kpi });
  // The repeated unchanged actions above park the turn for a day (src/loop-agent/runtime.ts PARK_RETRY_H).
  // A fresh read must not bypass that safety gate; after it expires the turn can retry.
  flow = 19;
  sitAt = at(200 - 5).toISOString();
  const tFresh = await tick(200);
  if (tFresh.kpi !== 19 || tFresh.acted.length !== 0) return fail('s②: fresh flow is read without bypassing the parked turn', { kpi: tFresh.kpi, acted: tFresh.acted });
  sitAt = at(1600 - 5).toISOString(); // source: src/loop-agent/runtime.ts PARK_RETRY_H
  const tRetry = await tick(1600);
  if (tRetry.kpi !== 19 || tRetry.acted.length !== 1) return fail('s②: the parked turn retries after expiry', { kpi: tRetry.kpi, acted: tRetry.acted });

  ctx.recorder.event('brd-next-lever', { leverAsks: asks.map(a => a.min), breachNoAct: `${breachNoAct}/${ticks.length - 1}`, levers: [t6.acted[0], t12.acted[0]] });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRD-BREACH-COOLDOWN-NEXT-LEVER',
    title: 'BRD 위반 중 턴 쿨다운이면 다음 지렛대 — ask-dsp · 정책 당김 회전 · 턴은 국면 박자(15분) · 위반∧행동0 ≤ 30% · ask-dsp 지렛대 단위 쿨다운·시간당 상한 · 낡은 상황판 = 지렛대 없음',
    run: scene,
  },
];
