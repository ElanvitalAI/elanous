// LOOP-AGENT v3 executor kind `coord-homeostasis.observe` — COORD-PROBE-30M · the diagnosis elan (fed-auditor) body
// (내부 문서 `FEDERATION-HOMEOSTASIS` §2 «진단 ≠ 행위» · 대표 12-05 08:50 «행동 = 수호자 · 진단 = 감독의 감독 → 엘란»).
//
// A whole body as ONE shared kind (no per-agent TS): observe = the light incremental dump ⊕ the seven vital signs ⊕ §1b infra classes →
// KPI `coord_unhealthy` (coordinators not healthy) · subjects = the worst-first list · plan = one `prescribe` per cycle (the commit:
// desired-state rows for GUARDIAN · verify last cycle's rows · owner cards · one COS digest · rollup). The body never touches a host or an
// agent — the restorer (GUARDIAN · deputy RUN-DOCTOR) acts on the rows; the next cycle verifies them.
// 세 얼굴: 관측 = <home>/homeostasis/{latest.md · facts.jsonl · state.json} / 판단 근거 = graphs/policies/coord-homeostasis.yaml (named by the
//   agent.yaml `diagnosis.table`) / 수복과 인계 = prescriptions.jsonl ⊕ desired.json (GUARDIAN) · escalation card (OP) · a breach lasting
//   escalate_after_min = the runtime's KPI card to the L0.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction } from '../runtime.js';
import type { PendingCycle } from '../../kit/coord-homeostasis/live.js';

export const COORD_HOMEOSTASIS_KIND = 'coord-homeostasis.observe';

/** The table this agent.yaml names (`diagnosis.table`) — the default table when the key is absent or unreadable. */
function tablePath(id: string): string | undefined {
  try {
    const { cardsRoot } = require('../card.js') as typeof import('../card.js');
    const doc = parse(readFileSync(join(cardsRoot(), id, 'agent.yaml'), 'utf8')) as { diagnosis?: { table?: unknown } } | null;
    const t = doc?.diagnosis?.table;
    return typeof t === 'string' && /^[a-z0-9-]+$/u.test(t) ? join(cardsRoot(), '..', 'policies', `${t}.yaml`) : undefined;
  } catch { return undefined; }
}

export function createCoordHomeostasisBody(env: BodyEnv, deps: { observe?: (now: Date) => Promise<PendingCycle> } = {}): AgentBody {
  let pending: PendingCycle | null = null;
  const observe = async (ctx: { now: Date }): Promise<Observation> => {
    const live = await import('../../kit/coord-homeostasis/live.js');
    const path = tablePath(env.card.id);
    pending = deps.observe ? await deps.observe(ctx.now) : await live.observeCycle({ stateRoot: env.stateRoot, now: ctx.now, ...(path ? { policy: live.loadHomeostasisPolicy(path) } : {}) });
    const dx = pending.dx;
    const unhealthy = dx.federation.graded - dx.federation.healthy;
    return {
      kpi: dx.federation.graded ? unhealthy : null,
      subjects: dx.federation.worst.slice(0, 12).map(w => ({ id: w.name, kind: w.grade, summary: `${w.name} ${w.grade}` })),
      facts: [`${(await import('../../kit/coord-homeostasis/index.js')).homeostasisLine(dx)}`,
        `새 징후 ${dx.newFindings.length} · 나빠짐 ${dx.worsened.length} · 회복 ${dx.cleared.length} · 처방 전이 ${dx.prescriptions.length} · 읽음 ${pending.run.read.bytes}B · ${pending.run.read.ms}ms`],
    };
  };
  const plan: AgentBody['plan'] = (_obs, ctx): PlannedAction[] => (pending ? [{ action: 'prescribe', target: ctx.now.toISOString().slice(0, 16), why: '처방 행(수호자) ⊕ 지난 처방 검증 ⊕ 주인 카드 ⊕ COS 요약 1' }] : []);
  const actions: AgentBody['actions'] = {
    prescribe: {
      describe: '진단 한 주기를 쓴다 — 수호자 desired-state 처방 행(prescriptions.jsonl · desired.json) · 지난 처방 검증(종결·기한 넘김 → OP 카드) · 새 징후 주인 카드(쿨다운·폭풍 묶음) · COS 요약 1 · 매시 연방 스냅숏 한 줄 — 호스트·에이전트에 손대지 않음(되돌릴 것 없음: 행·카드)',
      async run(): Promise<ActionResult> {
        if (!pending) return { ok: false, line: '이번 틱 관측 없음' };
        const { commitCycle } = await import('../../kit/coord-homeostasis/live.js');
        const r = await commitCycle(pending); pending = null;
        return { ok: true, line: `${r.line} · Prescription rows ${r.view.prescriptionRows.length} · 카드 ${r.mail.cards} · 폭풍 ${r.mail.storms} · 상향 ${r.mail.escalations} · 요약 ${r.mail.digest}`, ref: `file:${r.page}`,
          undo: '없음 — 원장 행·카드(상태 변화는 수호자가 행을 소비할 때)' };
      },
    },
  };
  // the act step did not run (rights gate · level) → free the cycle lock
  const onTickEnd = (): void => { if (pending) { void import('../../kit/coord-homeostasis/live.js').then(l => { if (pending) { l.abandonCycle(pending); pending = null; } }); } };
  return { observe, plan, actions, onTickEnd };
}
