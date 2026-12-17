// BRD-SUPPLY-PULL-ACTS — BRD 공급 당김이 실제로 움직인다(판 주인 당김 문 · 다음·다다음 판 · 당김 거절이 턴을 막지 않음 · 목표 = 국면 착지)
// Live 12-16 00:00Z~09:30Z KST 18:30: `eln loop agent brd status` = ready_to_claim_per_hour 14 칸/h (목표 ≥ 50) · every tick «대상 1 ·
// 행동 0/0». The chain: the policy pull's cell-move hit the seat door (placement.ts seatMove «남의 칸 당기기 거부 — COO 에 요청» — a
// ready cell has no owner and the move goes backward) → the rights turn returned failed BEFORE the brain → three refusals parked BRD
// 24h. The REAL path: the shipped brd card ⊕ its shipped rights_turn spec (pull.boards 2) ⊕ the shipped rights table
// (graphs/policies/brd.yaml#rights) on the shared kind rights-turn.observe, ticked through the runtime with the card policies overlaid
// by the shipped phase binding (agent.yaml phase.targets). The eln port is the sim board, and its move door is the shipped
// boardPullDecision (graphs/policies/board-pull.yaml) or — OLD — the seat rule that refused every pull. Fakes: situation numbers · the
// LLM · the ports (recorded). Literal expectations (OPS-RULES 11) · no ssh · no live LLM · No shadow mode.
//   OLD door ⊕ brain: the pull is refused («남의 칸 당기기 거부») but the turn goes on — the brain's ask-dsp runs (≥ 1 action), the
//          refusal rides the turn as a fact, no pull completion row.
//   NEW door: working 0.4.10 ready 0 · next 0.4.11 one P0 · next-next 0.4.12 three P1 ⊕ one P2 · claims 3 < target 30 (ACCEL --land 30
//          through phase.targets — not the YAML 50) → 4 moved (P2 never) · DSP asked · turn acts.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { phaseCard } from '../../../loop-agent/v3/supervisor.js';
import { createRightsTurnBody, flowPolicyCard, rightsTurnSpecOf, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { overlayPolicies } from '../../../kit/op-phase/index.js';
import { liveAgentDefs, livePhasePolicy } from '../../../kit/op-phase/live.js';
import { boardPullDecision } from '../../../release-loop/board-pull.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { ReleaseSchedule } from '../../../release-loop/release-schedule.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-16T09:30:00Z'); // 18:30 KST — the AUD escalation
const ASK = JSON.stringify({ summary: '당김이 막혀 배정 쪽을 움직인다', commands: [{ cmd: 'ask-dsp', cell: 'CUR-P1-A', why: '준비 칸 claim 이 흐름 목표 아래 — 배정을 늘려 주세요' }] });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const order = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let k = 0; k < 3; k++) if (x[k] !== y[k]) return x[k]! - y[k]!; return 0; };
const schedules = ['0.4.9', '0.4.10', '0.4.11', '0.4.12'].map((version, k) => ({ version, cutAt: `2026-12-${15 + k}T19:00:00Z`, landBy: `2026-12-${15 + k}T19:00:00Z` }) as unknown as ReleaseSchedule);
const cell = (id: string, priority: string): ChecklistItem => ({ id, title: id, status: 'yellow', priority } as unknown as ChecklistItem);

async function run1(ctx: SimWorldScenarioContext, name: string, door: 'old' | 'new') {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const base = flowPolicyCard(loadCard('brd'));
  // the shipped phase binding: ACCEL with the decider's land target 30 (대표 12-15 `eln phase set ACCEL --land 30`)
  const sub = liveAgentDefs(livePhasePolicy()).subs.find(s => s.actor === 'BRD')!;
  const policies = overlayPolicies(base.policies ?? {}, sub, { phase: 'ACCEL', knobs: {}, targets: { landsPerHour: 30, greensPerHour: 10 } });
  const card = phaseCard(base, policies, 'ready_to_claim_per_hour_min');
  const boards = new Map<string, ChecklistItem[]>([['0.4.10', []], ['0.4.11', [cell('NEXT-P0-A', 'P0')]], ['0.4.12', [cell('NN-P1-A', 'P1'), cell('NN-P1-B', 'P1'), cell('NN-P1-C', 'P1'), cell('NN-P2-X', 'P2')]]]);
  let ready = 0;
  const calls: string[] = []; const log: Array<{ system: string; user: string }> = [];
  const llm: VoiceLlm = { async complete(system, user) { log.push({ system, user }); return { text: ASK, model: 'fake/sim' }; } };
  const deps: RightsTurnDeps = {
    spec: () => rightsTurnSpecOf('brd'),
    table: ref => loadRights(ref),
    measure: key => (key === 'readyToClaimPerH' ? 3 : key === 'readyCells' ? ready : null),
    situation: () => '', tabLive: () => false, context: () => null, llm: () => llm,
    ports: {
      record: (kind, subject, why) => { calls.push(`record ${kind} ${subject} | ${why}`); return 'case:rights:sim'; },
      receipt: () => true,
      mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
      eln: argv => {
        if (argv[0] === 'release' && argv[2] === 'move') {
          const id = argv[3]!; const from = argv[argv.indexOf('--from') + 1]!; const to = argv[argv.indexOf('--to') + 1]!;
          const d = door === 'new' ? boardPullDecision({ id, from, to, seat: 'BRD', rows: schedules, snapshots: boards, backlog: ['0.9.0'], released: '0.4.9', now: NOW.getTime(), order }) : { ok: false as const, why: '' };
          if (!d?.ok) { calls.push(`refused ${id}`); return { ok: false, out: door === 'old' ? '❌ 남의 칸 당기기 거부 — COO 에 요청' : `❌ 당김 거부 — ${d ? d.why : '?'}` }; }
          const c = boards.get(from)!.find(x => x.id === id)!;
          boards.set(from, boards.get(from)!.filter(x => x.id !== id)); boards.get(to)!.push(c); ready += 1;
          calls.push(`moved ${id} ${from}→${to}`); return { ok: true, out: '' };
        }
        calls.push(`eln ${JSON.stringify(argv)}`); return { ok: true, out: '' };
      },
    },
    post: () => 700,
    boards: () => ({ current: '0.4.10', next: '0.4.11', later: ['0.4.12'] }),
    readyOn: v => (boards.get(v) ?? []).map(c => ({ id: c.id, priority: c.priority ?? null })),
  };
  const body = createRightsTurnBody({ stateRoot: root, card: base }, deps);   // r1 m1: the body gets the BASE card (target 50) like live · the tick card (30) rides ctx
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 900, beat: () => {}, llm: null };
  const r = await tickAgent(card, body, ports, NOW, { policies });
  ctx.recorder.event(`brd-${name}`, { target: card.kpi.target, kpi: r.kpi, kpiOk: r.kpiOk, acted: r.acted, failed: r.failed, llmCalls: log.length, calls });
  return { r, calls, log, card, boards };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  if (rightsTurnSpecOf('brd').pull?.boards !== 2) return fail('shipped brd pull must read next ⊕ next-next (boards 2)', rightsTurnSpecOf('brd').pull);

  const old = await run1(ctx, 'old-door', 'old');
  if (old.card.kpi.target !== 30) return fail('KPI target must follow the phase land target 30 (not the YAML 50)', old.card.kpi);
  if (flowPolicyCard(loadCard('brd')).kpi.target !== 50) return fail('base card target should be the YAML 50 (the body is built with it)', flowPolicyCard(loadCard('brd')).kpi);
  if (!old.log[0]?.user.includes('= 3 칸/h · 목표 ≥ 30 칸/h · 위반')) return fail('the turn must read the tick target 30, not the base 50', old.log[0]?.user.slice(0, 600));
  if (!old.calls.includes('refused NEXT-P0-A')) return fail('OLD door: the first pull should be refused', old.calls);
  if (old.r.acted.length !== 1 || old.r.failed.length !== 0) return fail('OLD door: the turn must go on and act (was failed → parked)', { acted: old.r.acted, failed: old.r.failed });
  if (old.log.length !== 1 || !old.log[0]!.user.includes('정책 당김 막힘') || !old.log[0]!.user.includes('남의 칸 당기기 거부')) return fail('OLD door: the refusal must ride the turn as a fact', old.log[0]?.user.slice(0, 600));
  if (!old.calls.some(c => c.startsWith('mail DSP request [BRD · 배정 요청] CUR-P1-A'))) return fail('OLD door: the brain\'s ask-dsp must run', old.calls);
  if (old.calls.some(c => c.startsWith('record rights supply-pull '))) return fail('OLD door: no pull completion row on a refused pull', old.calls);

  const neu = await run1(ctx, 'new-door', 'new');
  const moved = neu.calls.filter(c => c.startsWith('moved '));
  const want = ['moved NEXT-P0-A 0.4.11→0.4.10', 'moved NN-P1-A 0.4.12→0.4.10', 'moved NN-P1-B 0.4.12→0.4.10', 'moved NN-P1-C 0.4.12→0.4.10'];
  if (JSON.stringify(moved) !== JSON.stringify(want)) return fail('NEW door: next ⊕ next-next P0/P1 pulled (P2 never)', moved);
  if (neu.boards.get('0.4.12')!.map(c => c.id).join(',') !== 'NN-P2-X') return fail('NEW door: P2 stays', neu.boards.get('0.4.12'));
  if (!neu.calls.includes('record rights supply-pull 0.4.10 | ready_to_claim_per_hour 3 < 30 · readyCells 0 · 모자람 30 · 당김 4 0.4.11+0.4.12→0.4.10 · NEXT-P0-A, NN-P1-A, NN-P1-B, NN-P1-C'))
    return fail('NEW door: supply-pull row', neu.calls.filter(c => c.startsWith('record')));
  if (!neu.calls.some(c => c.startsWith('mail DSP request [BRD · 배정 요청] NEXT-P0-A 준비됨'))) return fail('NEW door: DSP asked after the pull', neu.calls);
  if (neu.r.acted.length !== 1 || neu.r.failed.length !== 0) return fail('NEW door: the turn acts', { acted: neu.r.acted, failed: neu.r.failed });

  ctx.recorder.event('brd-supply-pull-acts', { old: 'refused pull · turn acts (ask-dsp)', new: `${moved.length} pulled 0.4.11+0.4.12→0.4.10 · target 30` });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRD-SUPPLY-PULL-ACTS',
    title: 'BRD 공급 당김이 실제로 움직인다 — 판 주인 당김 문 · 다음·다다음 판 · 당김 거절이 턴을 막지 않음 · 목표 = 국면 착지 30',
    run: scene,
  },
];
