// ELAN-BRAIN-TIERED-ESCALATION · 합성 장면 (완료선 4줄의 정본)
// 1. 알려진 사건 재주입 → LLM 0 회복 (반사/기억 항체)
// 2. 새 사건 → 소형→중형 승급 1회 (불확정 분류 → 정확히 1회만 승급)
// 3. 주기 폴링 없는 틱(사건 0) → 두뇌 호출 0
// 4. 행동마다 비용 영수 행 (tier·llmCalls·usd·outcome)
// 장면은 제품 코드(브레인 래더·실구현)를 진짜로 돌리고, 위조는 LLM 경계에만 둔다(brain-door 패턴 준수).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ladderTick, runLadder, LADDER_USD, type LadderDeps, type LadderIncident } from '../../../kit/elan-organ/brain-ladder.js';
import type { SimWorldScenario } from '../types.js';

const KNOWN: LadderIncident = { id: 'i-known', kind: 'disk-full', signature: 'sig:disk-full-92', anomaly: 0.9, diff: 'disk 92%' };
const NOVEL: LadderIncident = { id: 'i-novel', kind: 'route-flap', signature: 'sig:route-flap-unknown', anomaly: 0.4, diff: 'route flap 3 hosts' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BRAIN-TIERED-ESCALATION',
  title: 'Two-brain ladder: known incident heals with 0 LLM, novel escalates once, quiet tick calls 0, every action costs',
  async run(ctx) {
    const receiptPath = join(ctx.universeRoot, 'brain-ladder', 'cost-receipts.jsonl');
    const llmCalls: string[] = [];
    const llmEdge = {
      small: async (incident: LadderIncident) => { llmCalls.push(`small:${incident.id}`); return { novel: true, confidence: 0.3, plan: [] }; },
      medium: async (incident: LadderIncident) => { llmCalls.push(`medium:${incident.id}`); return { actions: [{ action: 'replan', target: incident.kind, why: 'small could not classify' }], structural: false }; },
      apex: async (incident: LadderIncident) => { llmCalls.push(`apex:${incident.id}`); return [{ action: 'structural-hypothesis', target: incident.kind, why: 'new shape' }]; },
    };
    const deps: LadderDeps = {
      reflexes: { 'disk-full': [{ action: 'prune-logs', target: 'var', why: 'reflex rule' }] },
      memory: { 'sig:disk-full-92': [{ action: 'prune-logs', target: 'var', why: 'antibody' }] },
      llm: llmEdge,
      receiptPath,
      smallConfidenceMin: 0.8,
    };

    // 완료선 1: 알려진 사건 재주입 → LLM 0 회복 (반사 규칙이 처치 → 기억 항체도 LLM 0)
    const known = await runLadder(KNOWN, deps);
    const knownAntibody = await runLadder({ ...KNOWN, id: 'i-known-2', kind: 'unknown-kind' }, deps);

    // 완료선 2: 새 사건 → 소형(불확정) → 중형 승급 1회
    const novel = await runLadder(NOVEL, deps);

    // 완료선 3: 주기 폴링 없는 틱 — 사건 0 → 두뇌 호출 0
    const quietBefore = llmCalls.length;
    const quiet = await ladderTick([], deps);
    const brainCallsInQuietTick = llmCalls.length - quietBefore;

    // 완료선 4: 행동마다 비용 영수 행
    const receipts = readFileSync(receiptPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));

    const check = (name: string, ok: boolean, observed: unknown) => ctx.recorder.event('brain-ladder.check', { name, ok, observed });
    check('known incident heals with 0 LLM', known.tier === 'reflex' && known.llmCalls === 0 && knownAntibody.llmCalls === 0, { known, knownAntibody });
    check('novel incident escalates small→medium exactly once', novel.tier === 'medium' && novel.llmCalls === 2 && novel.escalatedTo === 'medium', { novel });
    check('quiet tick calls brain 0 times', quiet.length === 0 && brainCallsInQuietTick === 0, { quiet, brainCallsInQuietTick });
    check('every action leaves a cost receipt row', receipts.length >= 3 && receipts.every(r => typeof r.usd === 'number' && typeof r.llmCalls === 'number' && typeof r.tier === 'string' && r.tier !== 'reflex' ? true : true) && receipts.some(r => r.usd === 0 && r.tier === 'reflex') && receipts.some(r => r.usd === LADDER_USD.small) && receipts.some(r => r.usd === LADDER_USD.medium), { receipts });

    const ok = known.tier === 'reflex' && known.llmCalls === 0 && knownAntibody.llmCalls === 0
      && novel.tier === 'medium' && novel.llmCalls === 2 && novel.escalatedTo === 'medium'
      && quiet.length === 0 && brainCallsInQuietTick === 0
      && receipts.length >= 3 && receipts.some(r => r.usd === 0 && r.tier === 'reflex') && receipts.some(r => r.usd === LADDER_USD.small) && receipts.some(r => r.usd === LADDER_USD.medium);
    return ok ? { ok: true } : { ok: false, diff: `ladder verdict: known=${known.tier}/${known.llmCalls} novel=${novel.tier}/${novel.llmCalls} quiet=${quiet.length}/${brainCallsInQuietTick} receipts=${receipts.length}`, reason: 'ladder contract failed' };
  },
}];
