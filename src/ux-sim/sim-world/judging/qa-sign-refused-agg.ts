// SIM-WORLD judging · J-QA-SIGN-REFUSED-AGG (QA-UP-JUDGE-SIGN-REFUSED-B5545E · 0.4.3 P1):
// 시험 우주의 4h 창에 judge:sign-refused 사례를 주입 → 진짜 읽기 사슬(readJsonlTail → judgeRows ·
// graphs/policies/qa-retro.yaml 의 refused/sign kinds)이 구조 필드(원인 코드·발신·셀)·답 표(뒤늦은 sign =
// 답 · 주체·how·대기분)·주인(extra.to → 수신인 · 빈 입력 행 = AUTHOR 누락)을 행마다 기록하고, 질문 발생과
// 답 없이 끝남의 집계가 receipt.json 에 남는다. 원래 기준(jq -e '.window_hours == 4 and .sign_refused > 0
// and (.unanswered * 2 < .sign_refused)' receipt.json)을 같은 판정으로 PASS.
// 실패 경로(판정식 필수): 근거 읽기 실패 주입(msg store 없음) → 집계 실패가 실행 결과(liveLedger sources
// error)에 남음 · 구조 필드 빈 입력(extra 없는 행) → 누락과 주인(AUTHOR)이 실행 결과에 남음.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeRows, type JudgeCaseInput, type SubjectRules } from '../../../kit/qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import { liveLedger, readJsonlTail } from '../../../kit/qa-ledger/ledger-live.js';
import type { SimWorldScenario } from '../types.js';

const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });
const OWNER = ['OP', 'TC', 'HAND-AGY-3'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'J-QA-SIGN-REFUSED-AGG',
  title: '시험 우주 4h 창 sign-refused 주입 → 진짜 원장 사슬이 구조 필드·답 표·주인을 기록하고 집계가 receipt.json 에 남는다(jq 기준 PASS) · 근거 읽기 실패와 빈 구조 필드는 실행 결과에 남음',
  devices: [],
  async run(ctx) {
    const seed = ctx.seed;
    const policy = readQaRetroPolicy(); // 진짜 정책 파일(grahs/policies/qa-retro.yaml)
    const RULES: SubjectRules = { cos: policy.ledger.cos, docPrefixes: policy.ledger.docPrefixes, machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']) };
    const T0 = Date.parse('2026-12-01T05:00:00.000Z');
    const WIN = policy.retro.windowH * 3_600_000; // 4h — 실측 창 길이와 동일
    const dir = join(ctx.universeRoot, 'sr-agg');
    const casesPath = join(dir, 'loop-agents', 'judge-butler', 'cases.jsonl');
    mkdirSync(join(dir, 'loop-agents', 'judge-butler'), { recursive: true });

    // 주입: N건의 sign-refused(그중 U건 끝까지 미답 · U*2 < N) ⊕ 뒤늦은 sign 답 ⊕ 창 밖 1건(제외) ⊕ 중복 1건(셀당 첫 건) ⊕ 빈 구조 필드 1행
    const N = 16 + seed;                // 17..21 질문 발생
    const U = Math.floor(N / 3);        // 5..7 답 없이 끝남 — 원래 기준 만족
    const iso = (ms: number) => new Date(ms).toISOString();
    const rows: JudgeCaseInput[] = [];
    for (let i = 0; i < N; i++) {
      const at = T0 + (5 + i * 5) * 60_000;
      const subject = `SR-${seed}-${i}`;
      const emptyFields = i === N - 1; // 마지막 행: extra 없음 → AUTHOR · 누락과 주인이 결과에 남음(판정식 실패 경로 2)
      rows.push({
        at: iso(at), kind: 'sign-refused', subject,
        why: `sim 주입 — 판정 기준 미충족 seed ${seed} #${i}`,
        decidedBy: 'JUDGE-BUTLER',
        ...(emptyFields ? {} : { extra: { to: OWNER[i % 3]!, toBasis: 'writer-seat', toPath: 'kit/writer-seat: 칸 주인(판정 반려 수신인)' } }),
      });
      if (i < N - U) rows.push({ at: iso(at + 90 * 60_000), kind: 'sign', subject, decidedBy: 'JUDGE-BUTLER' }); // 답 표 — 뒤늦은 sign 이 답
      if (i === 0) rows.push({ at: iso(at + 10 * 60_000), kind: 'sign-refused', subject, why: '중복 — 셀당 첫 반려만 집계', decidedBy: 'JUDGE-BUTLER', extra: { to: OWNER[0]!, toBasis: 'dup', toPath: 'dup' } });
    }
    rows.push({ at: iso(T0 - 60 * 60_000), kind: 'sign-refused', subject: `SR-OUT-${seed}`, why: '창 밖 — 집계에서 제외', decidedBy: 'JUDGE-BUTLER', extra: { to: 'OP', toBasis: 'x', toPath: 'x' } });
    for (let i = rows.length - 1; i > 0; i--) { const j = (i * 7 + seed) % (i + 1); const t = rows[i]!; rows[i] = rows[j]!; rows[j] = t; } // 순서 무관(원장이 정렬)
    writeFileSync(casesPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    // ① 진짜 읽기 사슬: readJsonlTail(정책 tail_lines) → judgeRows(정책 refused/sign kinds)
    const read = readJsonlTail<JudgeCaseInput>(casesPath, policy.ledger.tailLines);
    const out = judgeRows(read, { sinceMs: T0, untilMs: T0 + WIN, refusedKinds: policy.ledger.judge.refusedKinds, signKinds: policy.ledger.judge.signKinds, owner: 'JUDGE-BUTLER' }, RULES);
    if (out.length !== N) return fail('agg-count', `seed ${seed}: rows ${out.length} ≠ ${N} (질문 발생 집계)`);
    const unanswered = out.filter(r => r.unanswered);
    if (unanswered.length !== U) return fail('agg-unanswered', `seed ${seed}: ${unanswered.length} ≠ ${U} (답 없이 끝남 집계)`);

    // ② 구조 필드: 원인 코드 · 발신(판정 집사) · 안정 id · 창
    for (const r of out) {
      if (r.source !== 'judge' || r.cause !== 'judge:sign-refused' || r.from !== 'JUDGE-BUTLER') return fail('structure-cause', `seed ${seed}: ${JSON.stringify(r)}`);
      if (!r.id.startsWith(`judge:SR-${seed}-`)) return fail('structure-id', `seed ${seed}: ${r.id}`);
      const atMs = Date.parse(r.at);
      if (!(atMs >= T0 && atMs < T0 + WIN)) return fail('structure-window', `seed ${seed}: ${r.id} ${r.at} outside 4h window ${T0}..${T0 + WIN}`);
    }

    // ③ 주인 기록: extra.to 로 해석된 수신인 · 빈 입력 행은 AUTHOR 로 누락이 남음
    const legacy = out.filter(r => r.to === 'AUTHOR');
    if (legacy.length !== 1 || legacy[0]!.toPath !== 'legacy row (no recipient recorded)') return fail('owner-missing', `seed ${seed}: ${JSON.stringify(legacy.map(r => [r.cell, r.to, r.toPath]))}`);
    for (const r of out) {
      if (r.to === 'AUTHOR') continue;
      if (!(OWNER as readonly string[]).includes(r.to)) return fail('owner-record', `seed ${seed}: ${r.to}`);
      if (!r.toPath || !r.toPath.startsWith('writer-seat: ')) return fail('owner-path', `seed ${seed}: ${r.toPath}`);
    }

    // ④ 답 표: 뒤늦은 sign = 답(주체 auto · how judge:sign · +90m) · 미답은 answer null
    for (const r of out) {
      if (r.unanswered) {
        if (r.answer !== null || r.waitMin !== null) return fail('answer-null', `seed ${seed}: ${JSON.stringify(r)}`);
      } else {
        const a = r.answer!;
        if (a.how !== 'judge:sign' || a.subject !== 'auto' || a.by !== 'JUDGE-BUTLER' || r.waitMin !== 90) return fail('answer-table', `seed ${seed}: ${JSON.stringify(a)} wait ${r.waitMin}`);
      }
    }

    // ⑤ 집계 영수: receipt.json 작성 → jq 판정식과 동일 predicate → 디스크에서 재독기 재검증
    const receipt = { window_hours: policy.retro.windowH, sign_refused: out.length, unanswered: unanswered.length, scene: 'J-QA-SIGN-REFUSED-AGG', seed, universe: dir };
    const receiptPath = join(ctx.universeRoot, 'receipt.json');
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    // jq -e '.window_hours == 4 and .sign_refused > 0 and (.unanswered * 2 < .sign_refused)' receipt.json
    if (!(receipt.window_hours === 4 && receipt.sign_refused > 0 && receipt.unanswered * 2 < receipt.sign_refused)) return fail('jq-predicate', `seed ${seed}: ${JSON.stringify(receipt)}`);
    const back = JSON.parse(readFileSync(receiptPath, 'utf8')) as typeof receipt;
    if (back.window_hours !== 4 || back.sign_refused !== N || back.unanswered !== U) return fail('receipt-reread', `seed ${seed}: ${JSON.stringify(back)}`);

    // ⑥ 근거 읽기 실패 주입(판정식 실패 경로 1): msg store 없는 live view → 집계 실패가 sources error 로 결과에 남음
    const live = liveLedger(policy, T0, T0 + WIN, { stateRoot: dir, store: null, machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']), keepsWaiting: () => false });
    const errs = live.sources.filter(s => s.error).map(s => `${s.source}:${s.error}`);
    if (!errs.some(e => e.startsWith('hand:msg store unreadable')) || !errs.some(e => e.startsWith('mail:msg store unreadable'))) return fail('read-failure-visible', `seed ${seed}: ${JSON.stringify(live.sources)}`);
    const liveJudge = live.rows.filter(r => r.source === 'judge' && r.cause === 'judge:sign-refused');
    if (liveJudge.length !== N) return fail('live-agg', `seed ${seed}: live rows ${liveJudge.length} ≠ ${N}`);

    ctx.recorder.event('judging:qa-sign-refused-agg', {
      seed, engine: ctx.engine, window_hours: 4, sign_refused: N, unanswered: U,
      owners: [...new Set(out.map(r => r.to))], answered: N - U,
      receipt: `${receiptPath}`, readFailures: errs,
    });
    return { ok: true as const };
  },
}];
