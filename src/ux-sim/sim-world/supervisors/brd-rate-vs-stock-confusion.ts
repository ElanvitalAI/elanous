// BRD-RATE-VS-STOCK-CONFUSION — BRD 흐름 11/h·재고 52 → 옛 조치 없음 · 새 행동 1+ · 흐름 충족이면 조치 없음 허용
// Live 12-11 20:50 KST: ready_to_claim_per_hour 11/h < 50 (위반 42h) · readyCells 52 — the brain answered «준비 칸 52개는 목표 50을
// 넘고 병목은 DSP 배정이며 … 추가 조치는 없다». The REAL path: the shipped brd card ⊕ its shipped rights_turn spec (agent.yaml frame ⊕
// breach) ⊕ the shipped rights table (graphs/policies/brd.yaml#rights) on the shared kind rights-turn.observe, ticked through the
// runtime with the card policies (breach_commands_min from YAML). Fakes: the situation numbers · the LLM (it answers «no action») ·
// the ports (recorded). Literal expectations (OPS-RULES 11) · no ssh · no live LLM.
//   OLD  = the spec without frame/breach (the shape before this cell): 0 commands run · the turn never names the stock as «not flow».
//   NEW  = the shipped spec: the turn carries «흐름 KPI … = 11 칸/h … 위반» and «재고 readyCells … = 52 · 흐름 아님» · «no action» is
//          refused · one retry · the fallback row ask-dsp runs (DSP supply-refill 사다리 위임) · a no-action-refused record row.
//   MET  = flow 55 ≥ 50 · stock 52: an empty answer is allowed — one LLM call · nothing runs.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, flowPolicyCard, rightsTurnSpecOf, type RightsTurnDeps, type RightsTurnSpec } from '../../../loop-agent/v3/rights-turn-kind.js';
import { loadRights } from '../../../kit/agent-rights/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-11T11:50:00Z'); // 20:50 KST — the live turn
const NO_ACTION = JSON.stringify({ summary: '준비 칸 52개는 목표 50을 넘고 병목은 DSP 배정이며 추가 조치는 없다.', commands: [] });
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

async function run1(ctx: SimWorldScenarioContext, name: string, spec: RightsTurnSpec, claims: number, stock: number) {
  const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true });
  const card = flowPolicyCard(loadCard('brd'));
  const calls: string[] = []; const log: Array<{ system: string; user: string }> = [];
  const answers = [NO_ACTION, NO_ACTION];
  const llm: VoiceLlm = { async complete(system, user) { log.push({ system, user }); return { text: answers.shift() ?? NO_ACTION, model: 'fake/sim' }; } };
  const deps: RightsTurnDeps = {
    spec: () => spec,
    table: ref => loadRights(ref),
    measure: key => (key === 'readyToClaimPerH' ? claims : key === 'readyCells' ? stock : null),
    situation: () => '', tabLive: () => false, context: () => null, llm: () => llm,
    ports: {
      record: (kind, subject, why) => { calls.push(`record ${kind} ${subject} | ${why}`); return 'case:rights:sim'; },
      receipt: () => true,
      mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
      eln: argv => { calls.push(`eln ${JSON.stringify(argv)}`); return { ok: true, out: '' }; },
    },
    post: () => 700,
    boards: () => ({ current: '0.4.12', next: '0.4.13' }),
    readyOn: v => (v === '0.4.12' ? [{ id: 'GRAPH-NODE-A', priority: 'P0' }] : []),
  };
  const body = createRightsTurnBody({ stateRoot: root, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 900, beat: () => {}, llm: null };
  const r = await tickAgent(card, body, ports, NOW, card.policies ? { policies: card.policies } : {});
  ctx.recorder.event(`brd-${name}`, { kpi: r.kpi, kpiOk: r.kpiOk, acted: r.acted, llmCalls: log.length, calls });
  return { r, calls, log, body };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const shipped = rightsTurnSpecOf('brd');
  const { pull: _pull, ...noPull } = shipped; void _pull; // the pull is BRD-SUPPLY-PULL-HONEST-KPI's scene — here only the turn
  if (!shipped.frame || !shipped.breach) return fail('shipped brd spec has no frame/breach', shipped);
  const oldSpec: RightsTurnSpec = { rights: shipped.rights, measure: shipped.measure, context: [], tab: shipped.tab };

  const old = await run1(ctx, 'old', oldSpec, 11, 52);
  if (old.r.kpiOk !== false || old.log.length !== 1 || old.calls.length !== 0) return fail('OLD: expected one LLM call and nothing run', { kpiOk: old.r.kpiOk, llm: old.log.length, calls: old.calls });
  if (old.log[0]!.user.includes('흐름 아님')) return fail('OLD: the old turn should not label the stock', old.log[0]!.user);

  const neu = await run1(ctx, 'new', noPull, 11, 52);
  const u = neu.log[0]?.user ?? ''; const sys = neu.log[0]?.system ?? '';
  const want = [
    '흐름 KPI ready_to_claim_per_hour (흐름 — 지난 1h 동안 준비 칸이 claim 된 수 · 시간당) = 11 칸/h · 목표 ≥ 50 칸/h · 위반',
    '재고 readyCells (재고 — 지금 판에 쌓인 준비 칸 수 · 지금 이 순간 · 흐름 아님) = 52 · 흐름 아님 — 목표 50 와 비교하지 않는다',
  ];
  for (const w of want) if (!u.includes(w)) return fail(`NEW: turn input lacks «${w}»`, u.slice(0, 600));
  if (!sys.includes('«조치 없음» 금지')) return fail('NEW: system lacks the breach contract', sys.slice(-600));
  if (neu.log.length !== 2) return fail('NEW: expected one corrective retry (2 LLM calls)', neu.log.length);
  const mails = neu.calls.filter(c => c.startsWith('mail DSP request'));
  if (mails.length !== 1 || !mails[0]!.includes('[BRD · 배정 요청] GRAPH-NODE-A 준비됨 — DSP supply-refill 사다리 위임')) return fail('NEW: fallback ask-dsp not run', neu.calls);
  if (!neu.calls.some(c => c.startsWith('record rights no-action-refused ready_to_claim_per_hour'))) return fail('NEW: no-action-refused not recorded', neu.calls);

  const met = await run1(ctx, 'met', noPull, 55, 52);
  if (met.r.kpiOk !== true || met.r.acted.length !== 0) return fail('MET: flow met → no turn', { kpiOk: met.r.kpiOk, acted: met.r.acted });
  const obs = await met.body.observe({ now: NOW } as never);
  const res = await met.body.actions['rights-turn']!.run('kpi:ready_to_claim_per_hour', { now: NOW, obs, by: 'sim' } as never);
  if (!res.ok || met.log.length !== 1 || met.calls.length !== 0) return fail('MET: an empty answer must be allowed (1 call · nothing run)', { ok: res.ok, llm: met.log.length, calls: met.calls });
  if ((met.log[0]?.system ?? '').includes('«조치 없음» 금지')) return fail('MET: breach contract must not apply', met.log[0]!.system.slice(-400));

  ctx.recorder.event('brd-rate-vs-stock', { old: 'no action (0 run)', new: `${neu.calls.length} calls · fallback ask-dsp`, met: 'no action allowed' });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRD-RATE-VS-STOCK-CONFUSION',
    title: "BRD 흐름 11/h·재고 52 → 옛 조치 없음 · 새 행동 1+ · 흐름 충족이면 조치 없음 허용",
    run: scene,
  },
];
