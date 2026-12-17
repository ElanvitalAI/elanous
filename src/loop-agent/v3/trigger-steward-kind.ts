// LOOP-AGENT v3 executor kind `trigger-steward.observe` — TRIGGER-STEWARD-MULTILANE (0.4.18 P0 · 대표 12-17 09:4x «트리거를 멀티 감독자/
// 매니저가 감독해야 · 멀티레인 관리 없으면 수많은 트리거 관리 안 됨»). The trigger steward elan body as ONE shared kind (no per-agent TS).
// 세 얼굴: 관측 = 레지스트리 ⊕ 드리프트 묶음 ⊕ liaison-map → 레인(주인)별 KPI 5 (kit/trigger-steward) / 판단 근거 =
//   graphs/policies/trigger-steward.yaml / 수복과 인계 = 처방 행(<home>/steward/prescriptions.jsonl) — 1차는 행만 · 발송·재등록 손잡이 = 2차.
// The observe step runs the whole cycle (its writes are only the steward's own home) · plan = one `record` line per cycle.
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction } from '../runtime.js';
import type { StewardRun } from '../../kit/trigger-steward/live.js';

export const TRIGGER_STEWARD_KIND = 'trigger-steward.observe';

export function createTriggerStewardBody(env: BodyEnv, deps: { run?: (now: Date) => Promise<StewardRun> } = {}): AgentBody {
  let last: StewardRun | null = null;
  const observe = async (ctx: { now: Date }): Promise<Observation> => {
    last = deps.run ? await deps.run(ctx.now) : await (await import('../../kit/trigger-steward/live.js')).runStewardCycle({ stateRoot: env.stateRoot, now: ctx.now });
    const c = last.cycle;
    return {
      kpi: last.unmeasured ? null : c.kpi,   // 미측정 = unknown, never 0
      subjects: c.lanes.filter(l => l.breaches.length).slice(0, 12).map(l => ({ id: l.owner, kind: l.breaches[0]!, summary: `${l.owner} ${l.breaches.join(' · ')}` })),
      facts: [last.line, `새 처방 행 ${last.written}`],
      summary: last.line,
    };
  };
  const plan: AgentBody['plan'] = (_obs, ctx): PlannedAction[] => (last && last.written ? [{ action: 'record', target: ctx.now.toISOString().slice(0, 16), why: `처방 행 ${last.written} — 주인 기관 몫(발송은 2차)` }] : []);
  const actions: AgentBody['actions'] = {
    record: {
      describe: '이번 주기 처방 행이 원장(prescriptions.jsonl)에 쓰였음을 저널에 남긴다 — 트리거·호스트·우편에 손대지 않음',
      async run(): Promise<ActionResult> {
        if (!last) return { ok: false, line: '이번 틱 관측 없음' };
        return { ok: true, line: `처방 행 ${last.written} · ${last.line}`, ref: `file:${last.page}`, undo: '없음 — 원장 행뿐' };
      },
    },
  };
  return { observe, plan, actions };
}
