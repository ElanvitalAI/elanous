// SIM-WORLD supervisors · HAND-MODEL-ENFORCE (대표 12-01 P0 accelerator) — 정책 국면 전환 뒤 «돌고 있는» 손 탭의 모델
// 준수 스윕(seat/hand-model-enforce enforceHandModelPolicy). 정책(llm/hands.yaml · #41273·#41426 — OpenRouter 손
// 1급)은 새 배정의 pick 만 정하고 이미 돌고 있는 탭은 배정 때 모델 그대로 — 집행자가 없었다(실측 12-01 17:4x:
// eln 손 terra · claude 손 sol). 이 장면이 그 집행자를 증명한다: 스윕이 세션 관측(옛 정책 pick — terra·luna·
// glm-plan)을 지금 공급 계획(라이브 walk)과 대조해 지시문을 다시 쓰고, 각 손의 «다음 턴» 적용(applySeatModelDirective
// — 같은 세션 · 재시작 없음)이 5분 안 전 탭을 수렴시킨다(전환 영수 원장 seat-model/enforce-receipts.jsonl).
// 30분+ 장기 턴은 경계가 틱 창 밖이라 OP 카드(눈먼 전환 금지) · claude 탭(--model 기동 값)도 OP 카드 ·
// OP 좌석(terra = OP 전용)은 exempt. Only the outside is faked: clock · the usage snapshot · the cells · the sessions.
// The pick walk is the REAL one (pickHandModel under the hermetic pack — the current policy); the fixture
// directives are the measured pre-transition state. Literal expectations (OPS-RULES 11) · placeholder seats only ·
// LLM 0 · no ssh · no mail.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml, llmPackView } from '../../../kit/resource-facts/llm-pack.js';
import { applySeatModelDirective, pickHandModel, readSeatModelDirective, usedShareFromSnapshot, writeSeatModelDirective } from '../../../seat/model-by-difficulty.js';
import { enforceHandModelPolicy, handPickSeed, readHandModelEnforceReceipts } from '../../../seat/hand-model-enforce.js';
import type { BoardCell } from '../../../steward/space/work-next.js';
import { clearSessionProvider, getSessionProvider, setSessionProvider } from '../../../tui-client/session-provider.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const MIN = 60_000; // one minute in ms (scenario clock unit)
const T0 = Date.parse('2026-12-01T10:00:00.000Z');

const HANDS = ['HAND-41', 'HAND-42', 'HAND-43'] as const;
/** The three cells of the claim phase: docs-only (easy) · a security-4 path (medium) · a hot file (hard). */
const cellsOf = (): BoardCell[] => [
  { id: 'DOCS-HME-N', title: '대상 경로: docs/handbook/OPERATIONS.md', status: 'yellow', priority: 'P1', updatedAt: '2026-12-01T09:00:00.000Z' },
  { id: 'AUTH-HME-N', title: '대상 경로: src/oauth/codex-account-store.ts', status: 'yellow', priority: 'P1', updatedAt: '2026-12-01T09:00:00.000Z' },
  { id: 'ELS-HME-N', title: '대상 경로: src/els/server.ts', status: 'yellow', priority: 'P0', updatedAt: '2026-12-01T09:00:00.000Z' },
];
type Snap = { accounts: { provider: string; account: string; usedPercent: number | null; leftUsd?: number; status: string }[] };
const snapOf = (codex: [number, number, number], zaiWeek: number, orLeft: number): Snap => ({ accounts: [
  { provider: 'codex', account: 'acct-1', usedPercent: codex[0], status: 'ok' }, { provider: 'codex', account: 'acct-2', usedPercent: codex[1], status: 'ok' },
  { provider: 'codex', account: 'acct-3', usedPercent: codex[2], status: 'ok' },
  { provider: 'zai', account: '5h', usedPercent: 0, status: 'ok' }, { provider: 'zai', account: 'week', usedPercent: zaiWeek, status: 'ok' },
  { provider: 'openrouter', account: 'credits', usedPercent: null, leftUsd: orLeft, status: 'ok' },
] });

/** Hermetic pack: the shipped llm-accounts.yaml, no live overlay, an empty ledger, a scratch state dir. */
function packEnv(dir: string): () => void {
  const keys = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]] as const));
  mkdirSync(join(dir, 'policy'), { recursive: true });
  writeFileSync(join(dir, 'policy', 'pack.yaml'), llmAccountsViewYaml());
  writeFileSync(join(dir, 'policy', 'overlay.yaml'), '');
  process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'policy', 'pack.yaml'); process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'policy', 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(dir, 'policy', 'events.jsonl'); process.env.ELANOUS_STATE_DIR = join(dir, 'elanous-state');
  resetLlmAccountPackCache(); resetLlmDecisionCache();
  return () => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } resetLlmAccountPackCache(); resetLlmDecisionCache(); };
}

/** What each hand tab runs now — the session provider (the tab's live model). */
const sessionModel = (sessionId: string): string => {
  const s = getSessionProvider(sessionId);
  return s ? `${s.provider}/${s.model}` : '';
};

async function enforce(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), 'sim-hand-model-enforce-'));
  const restore = packEnv(dir);
  const root = join(dir, 'instance');
  const sessions = HANDS.map((h) => `sess-hme-${h}-${ctx.seed}-${ctx.engine}`);
  const claudeHands = llmPackView('claude-hands') as { claude_code?: { launch?: { model?: string } } };
  const claudeLaunchModel = claudeHands?.claude_code?.launch?.model ?? 'opus';
  const sel = (id: string, x: { provider: string; model: string }) => setSessionProvider(id, x as Parameters<typeof setSessionProvider>[1]);
  try {
    // ① 고정 상태(실측 12-01 17:4x · 옛 정책 배정): 세 eln 손이 terra·luna·glm-plan 으로 돌고 있다 —
    //    지시문(옛 배정) ⊕ 세션이 그 모델. 정책 국면(#41273·#41426 — OpenRouter 손 1급)은 아직 반영 안 됐다.
    const cells = cellsOf();
    const oldModels = ['xai/terra', 'moon/luna', 'glm/glm-plan'] as const;
    const lastAt: (string | null)[] = [null, null, null];
    for (const [i, seat] of HANDS.entries()) {
      const [provider, model] = oldModels[i]!.split('/');
      writeSeatModelDirective(root, { seat, cell: cells[i]!.id, tier: (['easy', 'medium', 'hard'] as const)[i], provider, model, score: 1, reasons: ['fixture(옛 정책 배정)'], by: 'model-by-difficulty', at: new Date(T0 - 30 * MIN).toISOString() });
      const applied = applySeatModelDirective({ root, seat, sessionId: sessions[i]!, lastAppliedAt: null, select: sel, clear: clearSessionProvider });
      if (!applied) return fail('fixture-apply', { seat, directive: readSeatModelDirective(root, seat) });
      lastAt[i] = applied.at;
      if (sessionModel(sessions[i]!) !== oldModels[i]) return fail('fixture-session', { seat, got: sessionModel(sessions[i]!), want: oldModels[i] });
    }
    const ranOld = HANDS.map((_, i) => sessionModel(sessions[i]!));
    ctx.recorder.event('hand-model-enforce:fixture', { models: ranOld });

    // ② 정책 국면 전환: 지금 공급 계획(라이브 walk — 현재 팩)은 다른 pick 을 낸다(실측 상태와 불일치).
    const snap = snapOf([20, 40, 60], 30, 300);
    const shareNow = (provider: string) => usedShareFromSnapshot(snap, provider);
    const pickNow = (['easy', 'medium', 'hard'] as const).map((t, i) => pickHandModel(t, shareNow, { use: 'implementation', seed: handPickSeed(HANDS[i]!, cells[i]!.id) })); // the sweep draws the mix with the seat's cell since #47994
    if (pickNow.some((p) => p.none)) return fail('policy-no-pick', pickNow.map((p) => (p.none ? p.note : `${p.provider}/${p.model}`)));
    const wantNow = pickNow.map((p) => `${p.provider}/${p.model}`);
    if (wantNow.join('|') === ranOld.join('|')) return fail('policy-unchanged', { ranOld, wantNow }); // 전환 전제: 국면이 pick 을 바꿨다

    // ③ 수호자 틱 — 준수 스윕: 세션 관측(옛 pick) ≠ 지금 공급 계획 → eln 탭 전환(지시문 재기록 ⊕ 영수),
    //    40분+ 장기 턴은 OP 카드(경계가 틱 창 밖) · claude 탭(--model 기동 값)도 카드 · OP 좌석은 exempt.
    const TSWEEP = T0 + 10 * MIN;
    const sweep1 = enforceHandModelPolicy(
      [
        ...HANDS.map((seat, i) => ({ seat, runtime: 'eln' as const, model: sessionModel(sessions[i]!) })),
        { seat: 'HAND-44', runtime: 'eln' as const, model: ranOld[2] ?? 'xai/terra', busyMs: 40 * MIN },
        { seat: 'HAND-CC-45', runtime: 'claude', model: 'sol' },
        { seat: 'OP', runtime: 'eln' as const, model: 'xai/terra' },
      ],
      { root, usedShare: shareNow, claudeLaunchModel, opSeat: 'OP', now: new Date(TSWEEP) },
    );
    ctx.recorder.event('hand-model-enforce:sweep', { outOfPolicy: sweep1.outOfPolicy, lines: sweep1.lines });
    if (sweep1.outOfPolicy !== 5) return fail('sweep-out-of-policy', { got: sweep1.outOfPolicy, verdicts: sweep1.verdicts }); // 3 전환 + 장기턴 카드 + claude 카드
    const switches = sweep1.verdicts.filter((v) => v.kind === 'switch');
    const cards = sweep1.verdicts.filter((v) => v.kind === 'card');
    if (switches.length !== 3) return fail('sweep-switches', sweep1.verdicts);
    if (cards.length !== 2 || !cards.some((c) => c.kind === 'card' && c.why === 'long-turn') || !cards.some((c) => c.kind === 'card' && c.why === 'claude-spawn')) {
      return fail('sweep-cards', cards);
    }
    if (!sweep1.verdicts.some((v) => v.kind === 'exempt' && v.seat === 'OP')) return fail('sweep-op-exempt', sweep1.verdicts);
    for (const [i, seat] of HANDS.entries()) {
      const sw = switches.find((v) => v.kind === 'switch' && v.seat === seat) as (typeof switches)[number] | undefined;
      if (!sw) return fail('sweep-missing', { seat, verdicts: sweep1.verdicts });
      if (sw.to !== wantNow[i]) return fail('sweep-pick', { seat, got: sw.to, want: wantNow[i] });
      if (sw.from !== ranOld[i]) return fail('sweep-from', { seat, got: sw.from, want: ranOld[i] });
      const d = readSeatModelDirective(root, seat);
      if (!d || `${d.provider}/${d.model}` !== wantNow[i]) return fail('sweep-directive', { seat, got: d && `${d.provider}/${d.model}`, want: wantNow[i] });
      if (d.by !== 'hand-model-enforce') return fail('sweep-by', { seat, got: d.by });
      if (d.cell !== cells[i]!.id) return fail('sweep-cell', { seat, got: d?.cell, want: cells[i]!.id }); // 같은 칸 그대로
      if (d.tier !== (['easy', 'medium', 'hard'] as const)[i]) return fail('sweep-tier', { seat, got: d?.tier }); // 같은 티어 그대로
    }
    // 전환 영수 원장: 세 줄, from = 옛 pick · to = 지금 pick
    const ledger1 = readHandModelEnforceReceipts(root);
    if (ledger1.length !== 3) return fail('ledger-count', ledger1);
    for (const [i, seat] of HANDS.entries()) {
      const rc = ledger1.find((r) => r.seat === seat);
      if (!rc) return fail('ledger-missing', { seat, ledger1 });
      if (rc.from !== ranOld[i]) return fail('ledger-from', { seat, got: rc.from, want: ranOld[i] });
      if (rc.to !== wantNow[i]) return fail('ledger-to', { seat, got: rc.to, want: wantNow[i] });
      if (rc.cell !== cells[i]!.id) return fail('ledger-cell', { seat, got: rc.cell, want: cells[i]!.id });
    }

    // ④ 5분 안 턴 경계 수렴: 각 손의 «다음 턴» 시작이 다시 쓰인 지시문을 적용(같은 세션 · 재시작 없음) —
    //    스윕 1분·3분·5분 뒤(모두 ≤ 5분 창) 세션은 지금 공급 계획으로 바뀐다.
    const boundaries = [1, 3, 5].map((m) => TSWEEP + m * MIN);
    for (const [i, seat] of HANDS.entries()) {
      if (boundaries[i]! - TSWEEP > 5 * MIN) return fail('boundary-window', { seat, ms: boundaries[i]! - TSWEEP });
      const applied2 = applySeatModelDirective({ root, seat, sessionId: sessions[i]!, lastAppliedAt: lastAt[i], select: sel, clear: clearSessionProvider });
      if (!applied2) return fail('boundary-not-applied', { seat, last: lastAt[i] });
      lastAt[i] = applied2.at;
      if (sessionModel(sessions[i]!) !== wantNow[i]) return fail('boundary-session', { seat, got: sessionModel(sessions[i]!), want: wantNow[i] });
    }

    // ⑤ 운영 readback: 다시 스윕하면 «정책 밖 모델 탭» 0 — 수렴 완료(영수는 늘지 않는다 · 멱등).
    const sweep2 = enforceHandModelPolicy(
      [
        ...HANDS.map((seat, i) => ({ seat, runtime: 'eln' as const, model: sessionModel(sessions[i]!) })),
        { seat: 'OP', runtime: 'eln' as const, model: 'xai/terra' },
      ],
      { root, usedShare: shareNow, claudeLaunchModel, opSeat: 'OP', now: new Date(TSWEEP + 6 * MIN) },
    );
    if (sweep2.outOfPolicy !== 0) return fail('converged-out-of-policy', { lines: sweep2.lines, verdicts: sweep2.verdicts });
    if (sweep2.verdicts.some((v) => v.kind !== 'ok' && v.kind !== 'exempt')) return fail('converged-verdicts', sweep2.verdicts);
    if (readHandModelEnforceReceipts(root).length !== 3) return fail('converged-ledger', readHandModelEnforceReceipts(root));
    ctx.recorder.event('hand-model-enforce:converged', { models: HANDS.map((_, i) => sessionModel(sessions[i]!)), kpi: sweep2.lines[0] });
    return { ok: true };
  } finally {
    for (const sid of sessions) clearSessionProvider(sid);
    restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-MODEL-ENFORCE',
    title:
      'model-compliance sweep over the shipped hand_models: after a policy phase transition (llm/hands.yaml · #41273/#41426) the measured pre-transition state (eln hands on terra·luna·glm-plan, a claude hand on sol, a 40min+ long turn) is swept — each running eln hand tab\'s directive is re-written to the current supply plan, the same session switches at its next turn (≤5min) with receipts in seat-model/enforce-receipts.jsonl, a long turn cards to OP (no blind switch), a claude tab (--model spawn) cards, the OP seat stays exempt, and the ops readback converges to «정책 밖 모델 탭 0»',
    run: enforce,
  },
];