// kit/judge-standards — JUD-LOOP-STANDARDS (0.4.1 P0 · CEO 11-30 18:4x). The JUD coordinator tab's judgments as one pure table
// lookup: criteria change · HOLD (veto) · objections (findings) · must-unmet returns · out-of-policy → ONE L0 (OP) card.
// Vocabulary and routing = graphs/policies/judge-standards.yaml (S·C·Q·A there). The judge butler body executes the decisions
// (src/judge-butler/body.ts) — this file reads no state and writes nothing.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const JUDGE_STANDARDS_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/judge-standards.yaml');

export type VetoClass = 'security-4' | 'data-loss' | 'money' | 'main-path';
export const VETO_CLASSES: readonly VetoClass[] = ['security-4', 'data-loss', 'money', 'main-path'];
export type CrownClass = 'security-4-dispute' | 'irreversible-external';
const CROWN_CLASSES: readonly CrownClass[] = ['security-4-dispute', 'irreversible-external'];

export interface JudgeStandardsPolicy {
  readonly version: number;
  readonly criteriaTables: readonly string[];
  readonly vetoClasses: readonly VetoClass[];
  readonly vetoHold: { readonly owner: string; readonly ttlMs: number; readonly unlock: string };
  readonly security4: { readonly reviewCommand: string; readonly clearVerdicts: readonly string[] };
  readonly l0: string;
  readonly crownVia: string;
  readonly crown: readonly CrownClass[];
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
  return {
    version: d.version as number,
    criteriaTables: words(c.tables, 'criteria.tables'),
    vetoClasses: classes as VetoClass[],
    vetoHold: { owner: word(h.owner, 'veto.hold.owner').toUpperCase(), ttlMs: ttl(word(h.ttl, 'veto.hold.ttl'), 'veto.hold.ttl'), unlock: word(h.unlock, 'veto.hold.unlock') },
    security4: { reviewCommand: word(s.review_command, 'security4.review_command'), clearVerdicts: words(s.clear_verdicts, 'security4.clear_verdicts').map(x => x.toLowerCase()) },
    l0: word(l.l0, 'ladder.l0').toUpperCase(),
    crownVia: word(l.crown_via, 'ladder.crown_via').toUpperCase(),
    crown: crown as CrownClass[],
  };
}

/** The ONE policy file, read once per tick — unreadable = a thrown error (the butler keeps its built-in L0 and says why). */
export function loadJudgeStandards(file = JUDGE_STANDARDS_POLICY_FILE): JudgeStandardsPolicy {
  if (!existsSync(file)) fail(`no ${file}`);
  return parseJudgeStandards(parse(readFileSync(file, 'utf8')) as unknown);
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
  | { readonly act: 'review'; readonly to: string; readonly command: string; readonly line: string }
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
      return { act: 'review', to: c.owner ?? p.l0, command: p.security4.reviewCommand.replace('{pr}', String(c.pr)),
        line: `보안 4종 경로 · 리뷰 없음 → 작성자 리뷰 (judge-standards security4.unreviewed)` };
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

/** The ladder's L0 (ladder.l0) — every judge «올림» goes here · unreadable file = the federation HQ (OP), never a judge tab. */
export const standardsL0 = (): string => { try { return loadJudgeStandards().l0; } catch { return 'OP'; } };

/** One mail body for a card (title · facts · recommendation). */
export const cardBody = (c: Card): string => `${c.title}\n사실: ${c.facts}\n추천: ${c.recommendation}`;
