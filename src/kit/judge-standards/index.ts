// kit/judge-standards — JUD-LOOP-STANDARDS (0.4.1 P0 · CEO 11-30 18:4x). The JUD coordinator tab's judgments as one pure table
// lookup: criteria change · HOLD (veto) · objections (findings) · must-unmet returns · out-of-policy → ONE L0 (OP) card.
// Vocabulary and routing = graphs/policies/judge-standards.yaml (S·C·Q·A there). The judge butler body executes the decisions
// (src/judge-butler/body.ts) — this file reads no state and writes nothing.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPolicy } from '../pr-facts/rule-reads.js';

export const JUDGE_STANDARDS_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/judge-standards.yaml');

export type VetoClass = 'security-4' | 'data-loss' | 'money' | 'main-path';
export const VETO_CLASSES: readonly VetoClass[] = ['security-4', 'data-loss', 'money', 'main-path'];
export type CrownClass = 'security-4-dispute' | 'irreversible-external';
const CROWN_CLASSES: readonly CrownClass[] = ['security-4-dispute', 'irreversible-external'];

export interface JudgeStandardsPolicy {
  readonly signRefusal?: { threshold: number; windowMs: number; codes: [string, RegExp][] };
  readonly version: number;
  readonly criteriaTables: readonly string[];
  readonly vetoClasses: readonly VetoClass[];
  readonly vetoHold: { readonly owner: string; readonly ttlMs: number; readonly unlock: string };
  readonly security4: { readonly reviewCommand: string; readonly clearVerdicts: readonly string[];
    /** JUD-KINGDOM-LOOP-TAKEOVER: an unreviewed security-4 path → a security-only judgment requested from the review loop (absent =
     *  the author's review command, the old path). */
    readonly reviewRequest?: { readonly to: string; readonly scope: string; readonly context: string } };
  readonly l0: string;
  readonly crownVia: string;
  readonly crown: readonly CrownClass[];
  /** JUDGE-STANDARD-ONE-YAML: what counts as enough evidence · what never refuses · keys a stricter refusal must carry. */
  readonly evidence: EvidenceStandard;
  /** RECEIPT-VALIDITY (대표 12-01 06:3x): a receipt of another head stands by the PR-own delta, not by head equality. */
  readonly receipt: ReceiptValidityPolicy;
}

export interface ReceiptValidityPolicy {
  readonly lightChecks: readonly string[];
  readonly fullRegate: false;
}

export interface EvidenceStandard {
  readonly sufficient: readonly string[];
  readonly notRequired: readonly string[];
  readonly holdOnly: readonly string[];
  readonly keyMarker: string;
  readonly keys: readonly string[];
  readonly unkeyed: 'dispute';
  readonly fuTo: 'owner';
}

const fail = (m: string): never => { throw new Error(`judge-standards policy: ${m}`); };
const sec = (d: Record<string, unknown>, k: string): Record<string, unknown> => {
  const s = d[k];
  return s && typeof s === 'object' && !Array.isArray(s) ? s as Record<string, unknown> : fail(`${k} is required`);
};
const word = (v: unknown, n: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(`${n} is required`));
const words = (v: unknown, n: string): string[] => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : fail(`${n} must be a list of words`));
const ttl = (raw: string, n: string): number => {
  const m = /^(\d+)\s*(m|h|d)$/u.exec(raw);
  return m ? Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as 'm' | 'h' | 'd'] : fail(`${n} must look like 30m · 24h · 1d`);
};

/** Every word from the file — a missing one is refused (no defaults in code). */
export function parseJudgeStandards(doc: unknown): JudgeStandardsPolicy {
  const d = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  const c = sec(d, 'criteria');
  if (word(c.change, 'criteria.change') !== 'yaml-pr') fail('criteria.change must be yaml-pr');
  const v = sec(d, 'veto'); const h = sec(v, 'hold'); const s = sec(d, 'security4'); const l = sec(d, 'ladder');
  const classes = words(v.classes, 'veto.classes');
  const bad = classes.filter(x => !(VETO_CLASSES as readonly string[]).includes(x));
  if (bad.length || !classes.length) fail(`veto.classes must be a non-empty subset of ${VETO_CLASSES.join('|')} (got ${bad.join(',') || 'none'})`);
  const crown = words(l.crown, 'ladder.crown');
  if (crown.some(x => !(CROWN_CLASSES as readonly string[]).includes(x))) fail(`ladder.crown must be a subset of ${CROWN_CLASSES.join('|')}`);
  if (typeof d.version !== 'number') fail('version is required');
  const e = sec(d, 'evidence_standard'); const sr = sec(e, 'strict_refusal'); const fu = sec(e, 'fu_request');
  if (word(sr.unkeyed, 'evidence_standard.strict_refusal.unkeyed') !== 'dispute') fail('evidence_standard.strict_refusal.unkeyed must be dispute');
  if (word(fu.to, 'evidence_standard.fu_request.to') !== 'owner') fail('evidence_standard.fu_request.to must be owner');
  const keys = words(sr.keys, 'evidence_standard.strict_refusal.keys');
  const notRequired = words(e.not_required, 'evidence_standard.not_required');
  if (!keys.length) fail('evidence_standard.strict_refusal.keys must not be empty');
  const both = keys.filter(k => notRequired.includes(k));
  if (both.length) fail(`evidence_standard: ${both.join(',')} is both a refusal key and not_required`);
  const evidence: EvidenceStandard = {
    sufficient: words(e.sufficient, 'evidence_standard.sufficient'), notRequired, holdOnly: words(e.hold_only, 'evidence_standard.hold_only'),
    keyMarker: word(sr.key_marker, 'evidence_standard.strict_refusal.key_marker'), keys, unkeyed: 'dispute', fuTo: 'owner',
  };
  const rv = sec(d, 'receipt_validity'); const mo = sec(rv, 'main_merges_only'); const of = sec(rv, 'own_files_changed');
  if (word(rv.own_diff_equal, 'receipt_validity.own_diff_equal') !== 'valid') fail('receipt_validity.own_diff_equal must be valid');
  if (word(mo.verdict, 'receipt_validity.main_merges_only.verdict') !== 'valid') fail('receipt_validity.main_merges_only.verdict must be valid');
  if (word(of.verdict, 'receipt_validity.own_files_changed.verdict') !== 'delta-focused') fail('receipt_validity.own_files_changed.verdict must be delta-focused');
  if (of.full_regate !== false) fail('receipt_validity.own_files_changed.full_regate must be false (no full re-gate)');
  if (word(rv.merged_cell, 'receipt_validity.merged_cell') !== 'merge-commit-diff-equal') fail('receipt_validity.merged_cell must be merge-commit-diff-equal');
  if (word(rv.unknown, 'receipt_validity.unknown') !== 'delta-focused') fail('receipt_validity.unknown must be delta-focused');
  const receipt: ReceiptValidityPolicy = { lightChecks: words(mo.light_checks, 'receipt_validity.main_merges_only.light_checks'), fullRegate: false };
  const refusal = sec(d, 'sign_refusal');
  const threshold = Number(refusal.threshold);
  const windowMs = ttl(word(refusal.window, 'sign_refusal.window'), 'sign_refusal.window');
  const codes = Object.entries(sec(refusal, 'codes')).map(([code, pattern]): [string, RegExp] => {
    if (!/^[a-z][a-z0-9-]*$/u.test(code)) fail('invalid sign refusal code');
    return [code, new RegExp(word(pattern, code), 'iu')];
  });
  if (!Number.isSafeInteger(threshold) || threshold < 1 || !windowMs || codes.at(-1)?.[0] !== 'other') fail('invalid sign_refusal policy');
  return {
    signRefusal: { threshold, windowMs, codes },
    version: d.version as number,
    criteriaTables: words(c.tables, 'criteria.tables'),
    vetoClasses: classes as VetoClass[],
    vetoHold: { owner: word(h.owner, 'veto.hold.owner').toUpperCase(), ttlMs: ttl(word(h.ttl, 'veto.hold.ttl'), 'veto.hold.ttl'), unlock: word(h.unlock, 'veto.hold.unlock') },
    security4: { reviewCommand: word(s.review_command, 'security4.review_command'), clearVerdicts: words(s.clear_verdicts, 'security4.clear_verdicts').map(x => x.toLowerCase()),
      ...(s.review_request === undefined ? {} : { reviewRequest: (() => { const r = sec(s, 'review_request');
        return { to: word(r.to, 'security4.review_request.to').toUpperCase(), scope: word(r.scope, 'security4.review_request.scope'), context: word(r.context, 'security4.review_request.context') }; })() }) },
    l0: word(l.l0, 'ladder.l0').toUpperCase(),
    crownVia: word(l.crown_via, 'ladder.crown_via').toUpperCase(),
    crown: crown as CrownClass[],
    evidence,
    receipt,
  };
}

/** The ONE policy file, read once per tick — unreadable = a thrown error (the butler keeps its built-in L0 and says why). */
export function loadJudgeStandards(file = JUDGE_STANDARDS_POLICY_FILE): JudgeStandardsPolicy {
  if (!existsSync(file)) fail(`no ${file}`);
  return parseJudgeStandards(readPolicy('judge-standards.yaml', file));
}

// ── cases → decisions ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface Finding { readonly cls: string; readonly text: string; /** a reproduced defect (Terra security finding · a failing test) — not an inference */ readonly real: boolean }
export type StandardCase =
  /** a cell whose PR touches a security-4 path / carries a Terra security finding */
  | { readonly kind: 'security'; readonly cell: string; readonly pr: number; readonly owner: string | null; readonly findings: readonly string[]; readonly terraVerdict: string | null }
  /** a reviewer / hand / leader objection on a cell's PR */
  | { readonly kind: 'finding'; readonly cell: string; readonly pr: number; readonly finding: Finding }
  /** the criterion refused the sign with cited musts (judging.yaml refuse_must_unmet_when) */
  | { readonly kind: 'must-unmet'; readonly cell: string; readonly owner: string | null; readonly musts: readonly string[]; readonly edges: readonly string[] }
  /** a request to change what counts as green / a HOLD rule / the veto scope */
  | { readonly kind: 'criteria-change'; readonly from: string; readonly subject: string }
  /** a contest of a veto / a decision with an irreversible outside effect */
  | { readonly kind: 'dispute'; readonly cell: string; readonly cls: string; readonly from: string; readonly text: string }
  /** anything the table has no row for (the butler's sign failed to verify · a judgment ✋ the voice could not settle · …) */
  | { readonly kind: 'unknown'; readonly subject: string; readonly facts: string };

export interface Card { readonly to: string; readonly key: string; readonly title: string; readonly facts: string; readonly recommendation: string; readonly crown: boolean }
export type StandardDecision =
  | { readonly act: 'sign'; readonly line: string }
  /** `loop` (JUD-KINGDOM-LOOP-TAKEOVER) = request the security-only judgment from the review loop; `to`/`command` = the fallback
   *  author mail when the request door is not there. */
  | { readonly act: 'review'; readonly to: string; readonly command: string; readonly line: string; readonly loop?: { readonly to: string; readonly scope: string } }
  | { readonly act: 'veto'; readonly hold: { readonly owner: string; readonly cells: readonly string[]; readonly reason: string; readonly unlock: string; readonly ttlMs: number }; readonly card: Card }
  | { readonly act: 'reject'; readonly line: string }
  | { readonly act: 'return-must'; readonly to: string; readonly musts: readonly string[]; readonly line: string }
  | { readonly act: 'yaml-pr'; readonly to: string; readonly key: string; readonly line: string }
  | { readonly act: 'card'; readonly card: Card };

/** Security-4 classes in a Terra finding id (secret · auth · injection · sandbox) or the table's own word. */
const isVetoClass = (p: JudgeStandardsPolicy, cls: string): VetoClass | null => {
  const c = cls.toLowerCase();
  const sec4 = ['security-4', 'secret', 'auth', 'injection', 'sandbox', 'remote-exec', 'destructive'];
  const v: VetoClass | null = sec4.includes(c) ? 'security-4' : (VETO_CLASSES as readonly string[]).includes(c) ? c as VetoClass : null;
  return v && p.vetoClasses.includes(v) ? v : null;
};

const vetoOf = (p: JudgeStandardsPolicy, cell: string, pr: number, cls: VetoClass, what: string): StandardDecision => ({
  act: 'veto',
  hold: { owner: p.vetoHold.owner, cells: [cell], reason: `거부권 ${cls} 실결함 #${pr}: ${what}`.slice(0, 240), unlock: p.vetoHold.unlock, ttlMs: p.vetoHold.ttlMs },
  card: { to: p.l0, key: `std-veto:${cell}:${pr}`, crown: false, title: `[판정 집사 · 거부권] ${cell} #${pr} — ${cls}`,
    facts: `실결함: ${what}`.slice(0, 300),
    recommendation: `HOLD 유지(서명 0) — 작성자가 같은 PR 에서 고치면 다음 리뷰에서 실결함 0 → 판정 집사가 HOLD 를 스스로 풀고 서명한다. 결함이 아니라고 보면 eln hold lift <H> --by ${p.l0} --reason '…'` },
});

/** Pure: one case → one decision, by the table. Anything the table has no row for → ONE L0 card with a recommendation. */
export function decideStanding(c: StandardCase, p: JudgeStandardsPolicy): StandardDecision {
  switch (c.kind) {
    case 'security': {
      if (c.findings.length) return vetoOf(p, c.cell, c.pr, 'security-4', c.findings.slice(0, 3).join(', '));
      if (c.terraVerdict && p.security4.clearVerdicts.includes(c.terraVerdict.toLowerCase()))
        return { act: 'sign', line: `보안 4종 경로 · Terra ${c.terraVerdict.toLowerCase()} 보안 지적 0 (judge-standards security4.reviewed_clear)` };
      const rq = p.security4.reviewRequest;
      return { act: 'review', to: c.owner ?? p.l0, command: p.security4.reviewCommand.replace('{pr}', String(c.pr)),
        line: rq ? `보안 4종 경로 · 리뷰 없음 → ${rq.to} 보안 판정 요청(${rq.scope} · 작성 손과 다른 모델) (judge-standards security4.review_request)`
          : `보안 4종 경로 · 리뷰 없음 → 작성자 리뷰 (judge-standards security4.unreviewed)`,
        ...(rq ? { loop: { to: rq.to, scope: rq.scope } } : {}) };
    }
    case 'finding': {
      const v = isVetoClass(p, c.finding.cls);
      if (v && c.finding.real) return vetoOf(p, c.cell, c.pr, v, c.finding.text);
      return { act: 'reject', line: `리젝된 지적 1 — ${c.finding.cls}${v ? ' (재현 안 된 추론)' : ' (거부권 꼴 아님)'}: ${c.finding.text}`.slice(0, 200) };
    }
    case 'must-unmet':
      return { act: 'return-must', to: c.owner ?? p.l0, musts: c.musts,
        line: `필수 ${c.musts.length} 반송${c.edges.length ? ` · 엣지 ${c.edges.length} 버림(FU 칸 0)` : ''}: ${c.musts.join(' · ')}`.slice(0, 300) };
    case 'criteria-change':
      return { act: 'yaml-pr', to: c.from, key: `std-criteria:${c.from.toUpperCase()}:${c.subject}`,
        line: `기준 변경은 PR 하나로만 — ${p.criteriaTables.join(' · ')} 중 해당 줄을 고친 PR(칸 근거에 PR 번호). 자리 결정·우편 합의로는 바뀌지 않는다.` };
    case 'dispute': {
      const crownCls: CrownClass | null = isVetoClass(p, c.cls) === 'security-4' ? 'security-4-dispute' : c.cls === 'irreversible-external' ? 'irreversible-external' : null;
      if (crownCls && p.crown.includes(crownCls))
        return { act: 'card', card: { to: p.crownVia, key: `std-crown:${c.cell}:${crownCls}`, crown: true, title: `[판정 집사 → OP · CEO 결정 필요] ${c.cell} — ${crownCls}`,
          facts: `${c.from}: ${c.text}`.slice(0, 300), recommendation: `OP 가 CEO 결정 카드로 올린다(eln decisions raise · category security) — 추천: HOLD 유지, 작성자 수정 뒤 재리뷰` } };
      return { act: 'card', card: { to: p.l0, key: `std-dispute:${c.cell}:${c.cls}`, crown: false, title: `[판정 집사 → OP · 이의] ${c.cell} — ${c.cls}`,
        facts: `${c.from}: ${c.text}`.slice(0, 300), recommendation: isVetoClass(p, c.cls) ? 'HOLD 유지 — 실결함 재현 여부를 리뷰 영수로 확인' : '리젝 기록 후 진행(거부권 꼴 아님)' } };
    }
    case 'unknown':
      return { act: 'card', card: { to: p.l0, key: `std-l0:${c.subject}`, crown: false, title: `[판정 집사 → OP · 정책 밖] ${c.subject}`,
        facts: c.facts.slice(0, 300), recommendation: '증거가 채워지면 판정 집사가 다음 틱에 다시 판정한다 — 그 전엔 칸 주인에게 빠진 증거 한 줄' } };
  }
}

/** JUD-KINGDOM-LOOP-TAKEOVER (대표 12-01 07:1x «JUD 탭 0»): the judge tabs are retired — an «올림» to one of them, or to the judge
 *  butler itself (their old addresses forward to it), goes to the ladder's L0 (ladder.l0 · OP) instead. */
export const RETIRED_JUDGE_TAB = /^(JUD(-[A-Z0-9]+)?|REVIEW-\d+)$/u;
export function escalationTarget(to: string, l0: () => string = standardsL0, butler = 'JUDGE-BUTLER'): string {
  const t = to.trim().toUpperCase();
  return t === butler || RETIRED_JUDGE_TAB.test(t) ? l0() : t;
}

/** The ladder's L0 (ladder.l0) — every judge «올림» goes here · unreadable file = the federation HQ (OP), never a judge tab. */
export const standardsL0 = (): string => { try { return loadJudgeStandards().l0; } catch { return 'OP'; } };

/** One mail body for a card (title · facts · recommendation). */
export const cardBody = (c: Card): string => `${c.title}\n사실: ${c.facts}\n추천: ${c.recommendation}`;

// ── JUDGE-STANDARD-ONE-YAML: a refusal stricter than the evidence standard needs a policy key ────────────────────────────

/** The refusal key on a cell's evidence (the LAST «근거키: <key>» line wins) — null when there is none. */
export function refusalKeyOf(evidence: string, std: EvidenceStandard): string | null {
  let key: string | null = null;
  for (const line of evidence.split('\n')) {
    const at = line.indexOf(std.keyMarker);
    if (at < 0) continue;
    const k = line.slice(at + std.keyMarker.length).trim().split(/[\s·,;)]/u)[0]?.toLowerCase() ?? '';
    if (k) key = k;
  }
  return key;
}

export type StrictRefusal =
  /** the refusal carries a key inside the standard — it stands (veto) */
  | { readonly stands: true; readonly key: string }
  /** no key · a not_required key · an unknown key — a dispute case; the standard decides (sign when it is met) */
  | { readonly stands: false; readonly key: string | null; readonly why: 'no-key' | 'not-required' | 'unknown-key' };

/** Pure: does a JUD* refusal (a yellow write · NOT_SIGNED) stand under the evidence standard? */
export function strictRefusal(evidence: string, std: EvidenceStandard): StrictRefusal {
  const key = refusalKeyOf(evidence, std);
  if (key === null) return { stands: false, key: null, why: 'no-key' };
  if (std.keys.includes(key)) return { stands: true, key };
  return { stands: false, key, why: std.notRequired.includes(key) ? 'not-required' : 'unknown-key' };
}

/** The last lines of a refusal for the FU request (the items the standard does not require). */
export const refusalExcerpt = (evidence: string, max = 400): string =>
  evidence.split('\n').map(l => l.trim()).filter(Boolean).slice(-3).join(' / ').slice(0, max);

/** The dispute card (ONE per JUD write) ⊕ the owner's FU request line — the butler posts both and signs on the standard. */
export function disputeOf(cell: string, from: string, r: Extract<StrictRefusal, { stands: false }>, evidence: string, p: JudgeStandardsPolicy): { card: Card; fu: string } {
  const why = r.why === 'no-key' ? `근거키 없음(${p.evidence.keyMarker} <key> 필요)` : r.why === 'not-required' ? `근거키 ${r.key} = not_required` : `근거키 ${r.key} = 기준 밖`;
  const d = decideStanding({ kind: 'dispute', cell, cls: 'strict-refusal-unkeyed', from, text: `${why} — ${refusalExcerpt(evidence, 200)}` }, p);
  const card: Card = d.act === 'card' ? { ...d.card, title: `[판정 집사 → ${p.l0} · 이의] ${cell} — ${from} 의 기준보다 엄격한 거절(${why})`,
    recommendation: `기준(${p.evidence.sufficient.join(' ⊕ ')}) 충족 → 판정 집사가 서명했다. 거절을 유지하려면 ${from} 이 «${p.evidence.keyMarker} <${p.evidence.keys.join('|')}>» 한 줄로 다시 쓴다(같은 근거 재되돌림 = 거부권).` }
    : fail('dispute must decide a card');
  const fu = `[판정 집사 · FU 요청] ${cell}: 기준 충족으로 서명 — ${from} 거절의 남은 항목(${p.evidence.notRequired.join(' · ')})은 필요하면 FU 칸으로: ${refusalExcerpt(evidence)}`;
  return { card, fu };
}

// ── RECEIPT-VALIDITY: «head 가 달라도 델타를 확인해 유효» (judge-standards.yaml receipt_validity) ─────────────────────────────

/** The facts about one receipt vs the head being judged — gathered by git (src/kit/smart-merge/delta.ts), never guessed here. */
export interface ReceiptDeltaFacts {
  readonly receiptHead: string;
  readonly head: string;
  /** ① PR-own diff (merge-base · ownChangeLines / patch-id) of the receipt head == the head's — null = not read */
  readonly ownDiffEqual: boolean | null;
  /** ② the delta receipt head..head: only two-parent merges of main (carryProof ②) — null = not read */
  readonly mainMergesOnly: boolean | null;
  /** ② the PR's own files the delta changed (empty = none) — null = not read */
  readonly ownFilesChanged: readonly string[] | null;
  /** ③ a merged cell: the merge (squash) commit's PR diff == the receipt head's own diff — null = not a merged cell / not read */
  readonly mergeCommitDiffEqual?: boolean | null;
}

export type ReceiptValidity =
  | { readonly valid: true; readonly via: 'same-head' | 'own-diff-equal' | 'merge-commit-diff' | 'main-merges-only'; readonly lightChecks: readonly string[]; readonly line: string }
  /** delta gate: re-run ONLY the focused tests that reach these own files on the head (never a full re-gate) */
  | { readonly valid: false; readonly via: 'own-delta' | 'unknown'; readonly rerunFocusedFor: readonly string[]; readonly fullRegate: false; readonly line: string };

/** Pure: does a receipt measured on `receiptHead` stand for `head`? ① own diff equal · ③ merged commit diff equal · ② delta. */
export function receiptValidity(f: ReceiptDeltaFacts, p: JudgeStandardsPolicy): ReceiptValidity {
  const r12 = f.receiptHead.slice(0, 12); const h12 = f.head.slice(0, 12);
  if (f.receiptHead === f.head) return { valid: true, via: 'same-head', lightChecks: [], line: `영수 ${h12} = head` };
  if (f.ownDiffEqual === true) return { valid: true, via: 'own-diff-equal', lightChecks: p.receipt.lightChecks, line: `영수 ${r12} ≠ head ${h12} · PR 자기 diff 같음 → 유효 (receipt_validity.own_diff_equal · 가벼운 확인 ${p.receipt.lightChecks.join('·')})` };
  if (f.mergeCommitDiffEqual === true) return { valid: true, via: 'merge-commit-diff', lightChecks: [], line: `병합 커밋의 PR diff == 영수 ${r12} diff → 유효 (receipt_validity.merged_cell)` };
  if (f.mainMergesOnly === true && (f.ownFilesChanged?.length ?? 0) === 0)
    return { valid: true, via: 'main-merges-only', lightChecks: p.receipt.lightChecks, line: `영수 ${r12} → head ${h12} 델타 = main 병합분뿐 → 유효 (receipt_validity.main_merges_only · 지금 head 가벼운 확인 ${p.receipt.lightChecks.join('·')})` };
  if (f.ownFilesChanged && f.ownFilesChanged.length)
    return { valid: false, via: 'own-delta', rerunFocusedFor: f.ownFilesChanged, fullRegate: false,
      line: `영수 ${r12} → head ${h12} 델타가 PR 자기 파일 ${f.ownFilesChanged.length}개를 바꿈(${f.ownFilesChanged.slice(0, 4).join(' · ')}) → 그 파일의 focused 만 재실행(델타 게이트 · 전체 재게이트 금지)` };
  return { valid: false, via: 'unknown', rerunFocusedFor: [], fullRegate: false, line: `영수 ${r12} → head ${h12} 델타 판독 불가 → 자기 파일 focused 만(못 고르면 pregate --light) · 전체 재게이트 금지` };
}
