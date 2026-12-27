// JUDGE-NOT-OVERSTRICT (11-28) — the sign decision of the requirement-judge kit: doneCriterion ⊕ evidence → sign ⊕ same-cell notes / refuse.
//
// S: #40661 (13:04) put doneCriterion decomposition + an LLM judgment in front of every butler sign. Any doubt refused:
//    «doneCriterion 누락» · «분해 불확실» · «판단 불확실» · «필수 미충족» (the LLM, given only PR facts JSON, says a behavioural
//    clause is «not supported» — it can never be, those facts hold receipts and files, not behaviour). 53 of 137 yellow cells of
//    0.3.39 have no doneCriterion at all; the classify role that ran it is the budget tier (codex gpt-6-luna · reasoning off).
// C: 대표 OPS-RULES §판정·증거 (11-22) «같은 head 영수 + focused exit 0 충분 · 미재현 추론 = FU» ⊕ §33·§35 (11-21) «필수/엣지 분리 ·
//    필수 0 이면 PASS + 엣지 FU». A judgment the LLM layer cannot make is not evidence that a must is unmet.
// Q: how does the LLM keep its one legitimate power — refuse when a real must is unmet — without refusing on doubt?
// A: the baseline (done-when.ts judgeCell: same-head receipt ⊕ focused exit 0 ⊕ no security-4) already counts as «must met».
//    The LLM refuses only with a cited contradiction (verbatim clause ⊕ the evidence ids that show it is not met). Every
//    other doubt — empty criterion · decomposition uncertain · LLM unavailable/forbidden · untrusted judgment · uncited
//    «unmet» — signs on the baseline with one line on the same cell naming the part nobody verified (NO-AUTO-PAPER-CELLS ·
//    대표 11-29: no «-FU» / «-E4» / edge FU cell). The policy is YAML (graphs/policies/judging.yaml `baseline` ·
//    `refuse_must_unmet_when` · `fallback`); this file only applies it.
import { settledFromContract, type GoalContract, type SettlementEvidence } from '../goal-contract/index.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  classifyBoardRequirements, decomposeDoneCriterion, JUDGE_UNMEASURED, judgeLlmRoute, readJudgeLlmPolicy,
  type BoardEvidence, type BoardJudgmentInput, type BoardRequirement, type CriterionDecomposition, type RequirementJudgment, type SplitJudgment,
} from './index.js';
import { citedPrClasses, DEFAULT_SAME_PR_FIX, type SamePrFixClass, type SamePrFixPolicy } from './same-pr-fix.js';

export type FallbackKind = 'empty_criterion' | 'judge_unavailable' | 'judge_unmeasured' | 'decomposition_uncertain' | 'judgment_untrusted' | 'must_unmet_uncited';
export type FallbackAction = 'sign-with-note' | 'refuse';
export interface JudgingSignPolicy {
  readonly version: string;
  readonly baseline: readonly string[];
  readonly refuse: { readonly gap: 'contradicted'; readonly requires: readonly string[] };
  readonly fallback: Readonly<Record<FallbackKind, FallbackAction>>;
  /** NO-AUTO-PAPER-CELLS ①: the data-loss / money path classes a cited gap must touch to block (judging.yaml `same_pr_fix`). */
  readonly samePrFix: SamePrFixPolicy;
}
/** The 대표 rule as a value — used when judging.yaml is unreadable (a broken policy file must not stop every green). */
export const DEFAULT_SIGN_POLICY: JudgingSignPolicy = {
  version: '1', baseline: ['same-head receipt', 'focused exit 0'],
  refuse: { gap: 'contradicted', requires: ['clause', 'evidence_ids'] },
  fallback: { empty_criterion: 'sign-with-note', judge_unavailable: 'sign-with-note', judge_unmeasured: 'sign-with-note', decomposition_uncertain: 'sign-with-note', judgment_untrusted: 'sign-with-note', must_unmet_uncited: 'sign-with-note' },
  samePrFix: DEFAULT_SAME_PR_FIX,
};
const KINDS: readonly FallbackKind[] = ['empty_criterion', 'judge_unavailable', 'judge_unmeasured', 'decomposition_uncertain', 'judgment_untrusted', 'must_unmet_uncited'];
const policyFile = fileURLToPath(new URL('../../../graphs/policies/judging.yaml', import.meta.url));
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, d: string): string => (typeof v === 'string' && v.trim() ? v : d);

/** Read the sign policy from judging.yaml (missing sections → the 대표 default for that section). */
export function loadJudgingSignPolicy(path: string = policyFile): JudgingSignPolicy {
  let y: Record<string, unknown>;
  try { const parsed: unknown = parse(readFileSync(path, 'utf8')); if (!isRecord(parsed)) return DEFAULT_SIGN_POLICY; y = parsed; } catch { return DEFAULT_SIGN_POLICY; }
  const fb = isRecord(y.fallback) ? y.fallback : {};
  const fix = isRecord(y.same_pr_fix) ? y.same_pr_fix : {};
  const regexes = (v: unknown, d: readonly string[]): readonly string[] => (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')
    ? (v as string[]).filter(r => { try { new RegExp(r, 'u'); return true; } catch { return false; } }) : d);
  return {
    version: String(y.version ?? DEFAULT_SIGN_POLICY.version),
    baseline: Array.isArray(y.baseline) && y.baseline.every(x => typeof x === 'string') ? y.baseline as string[] : DEFAULT_SIGN_POLICY.baseline,
    refuse: DEFAULT_SIGN_POLICY.refuse, // the refusal bar is not loosenable/tightenable by data: contradicted ⊕ clause ⊕ evidence ids
    // «sign-with-fu» (before NO-AUTO-PAPER-CELLS) reads as «sign-with-note»: the sign is the same, only no cell is made
    fallback: Object.fromEntries(KINDS.map(k => [k, fb[k] === 'refuse' ? 'refuse' : 'sign-with-note'])) as Record<FallbackKind, FallbackAction>,
    samePrFix: { dataLoss: regexes(fix.data_loss_paths, DEFAULT_SAME_PR_FIX.dataLoss), money: regexes(fix.money_paths, DEFAULT_SAME_PR_FIX.money) },
  };
}

export interface GoalFloor {
  readonly newFiles?: readonly string[];
  readonly files?: readonly string[];
  readonly requiredOptions?: readonly string[];
  readonly scenes?: readonly string[];
}

export interface PrDiffFloorInput {
  readonly files: readonly string[];
  readonly addedFiles?: readonly string[];
  readonly diffText?: string;
  readonly fileContents?: Readonly<Record<string, string>>;
}

export function hasGoalFloor(floor: GoalFloor | undefined): floor is GoalFloor {
  return !!floor && (
    (floor.newFiles?.length ?? 0) > 0 ||
    (floor.files?.length ?? 0) > 0 ||
    (floor.requiredOptions?.length ?? 0) > 0 ||
    (floor.scenes?.length ?? 0) > 0
  );
}

export function formatGoalFloor(floor: GoalFloor): string {
  const lines = ['## 골 하한 (Goal Floor)'];
  if (floor.newFiles?.length) lines.push(`신설: ${floor.newFiles.join(' · ')}`);
  if (floor.files?.length) lines.push(`하한 파일: ${floor.files.join(' · ')}`);
  if (floor.requiredOptions?.length) lines.push(`필수 옵션: ${floor.requiredOptions.join(' · ')}`);
  if (floor.scenes?.length) lines.push(`필수 장면: ${floor.scenes.join(' · ')}`);
  return lines.join('\n');
}

const normFloorPath = (p: string): string => p.trim().replace(/\\/gu, '/').replace(/^\.\//u, '');

function addedDiffText(diff: PrDiffFloorInput | undefined): string {
  if (!diff) return '';
  const chunks: string[] = [];
  if (diff.diffText) {
    const isUnified = /^(?:diff --git |@@ |\+\+\+ )/mu.test(diff.diffText);
    if (isUnified) {
      chunks.push(
        diff.diffText
          .split(/\r?\n/u)
          .filter(line => line.startsWith('+') && !line.startsWith('+++ '))
          .map(line => line.slice(1))
          .join('\n'),
      );
    } else {
      chunks.push(diff.diffText);
    }
  }
  if (diff.fileContents) chunks.push(...Object.values(diff.fileContents));
  return chunks.join('\n');
}

/** Extract the first string-literal flags argument from .option/.requiredOption/new Option calls, ignoring comments and other strings. */
function collectRegisteredOptionFlags(source: string): string[] {
  const flags: string[] = [];
  const len = source.length;
  let i = 0;

  const skipQuoted = (start: number): { value: string; end: number } => {
    const quote = source[start]!;
    let out = '';
    let j = start + 1;
    while (j < len) {
      const ch = source[j]!;
      if (ch === '\\') {
        if (j + 1 < len) out += source[j + 1];
        j += 2;
        continue;
      }
      if (ch === quote) return { value: out, end: j + 1 };
      out += ch;
      j++;
    }
    return { value: out, end: j };
  };

  while (i < len) {
    const ch = source[i]!;
    if (ch === '/' && source[i + 1] === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      i = close === -1 ? len : close + 2;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      i = skipQuoted(i).end;
      continue;
    }
    if (ch === '.' || (ch === 'n' && (i === 0 || !/[\w$]/u.test(source[i - 1]!)))) {
      const call = /^(?:\.(?:option|requiredOption)|new\s+Option)\s*\(\s*/u.exec(source.slice(i, i + 64));
      if (call) {
        const argStart = i + call[0].length;
        const argQuote = source[argStart];
        if (argQuote === '\'' || argQuote === '"' || argQuote === '`') {
          const parsed = skipQuoted(argStart);
          flags.push(parsed.value);
          i = parsed.end;
          continue;
        }
        i = argStart;
        continue;
      }
    }
    i++;
  }
  return flags;
}

/** Check declared goal floor items (newFiles, files, scenes, requiredOptions) against PR diff. */
export function checkGoalFloorAgainstDiff(floor: GoalFloor, diff: PrDiffFloorInput | undefined): string[] {
  const missing: string[] = [];
  const fileSet = new Set((diff?.files ?? []).map(normFloorPath).filter(Boolean));
  const addedSet = diff?.addedFiles !== undefined ? new Set(diff.addedFiles.map(normFloorPath).filter(Boolean)) : fileSet;

  for (const nf of floor.newFiles ?? []) {
    const p = normFloorPath(nf);
    if (p && !addedSet.has(p)) missing.push(`newFiles:${p}`);
  }
  for (const f of floor.files ?? []) {
    const p = normFloorPath(f);
    if (p && !fileSet.has(p)) missing.push(`file:${p}`);
  }
  for (const s of floor.scenes ?? []) {
    const scene = s.trim();
    if (!scene) continue;
    const [world, id] = scene.split('/');
    const candidates = [`src/ux-sim/sim-world/${scene}.ts`, ...(world && id ? [`src/ux-sim/sim-world/${world}/${id.toLowerCase()}.ts`] : [])];
    if (!candidates.some(c => fileSet.has(c))) missing.push(`scene:${scene}`);
  }
  const registeredFlags = collectRegisteredOptionFlags(addedDiffText(diff));
  for (const opt of floor.requiredOptions ?? []) {
    const trimmed = opt.trim();
    if (!trimmed) continue;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const re = new RegExp(`(^|[^\\w-])${escaped}(?=$|[^\\w-])`, 'u');
    if (!registeredFlags.some(flag => re.test(flag))) missing.push(`option:${trimmed}`);
  }
  return missing;
}

/** NO-AUTO-PAPER-CELLS (대표 11-29 17:0x «엣지 FU 는 만들지 않는다»): what the sign did not verify is ONE line on the signed
 *  cell's own sign line — never a new cell («<cell>-FU» · «<cell>-E4» · «<cell>-FU-<sha8>» were 140 of 216 cells of 0.4.1). */
export interface SignNote { readonly reason: FallbackKind | 'edge' | 'rejected'; readonly line: string }
export type SignDecision =
  | { sign: true; basis: 'criterion' | 'baseline'; note: string; semantic: string; notes: SignNote[]; policyVersion: string; model?: string }
  /** `classes` = why the cited gap blocks (same-pr-fix.ts) — a cited gap off every class never refuses (it is a rejected finding). */
  | { sign: false; why: string; cited: Array<{ clause: string; evidenceIds: string[]; reason: string }>; classes?: SamePrFixClass[]; model?: string; refusalCode?: 'goal-floor-miss'; missingFloor?: readonly string[] };

/** A «must unmet» row that meets the refusal bar: gap contradicted ⊕ a verbatim clause of the requirement ⊕ ≥1 real evidence id. */
export function citedMustGap(row: RequirementJudgment, req: BoardRequirement, evidence: readonly BoardEvidence[]): boolean {
  if (row.classification !== 'must' || row.fulfilled || row.gap !== 'contradicted') return false;
  const clause = (row.clause ?? '').trim();
  if (clause.length < 2 || !req.text.includes(clause)) return false;
  return row.evidenceIds.length > 0 && row.evidenceIds.every(id => evidence.some(e => e.id === id));
}

/** JUDGE-MAIN-RED-NOT-BLOCKING ① (11-30 10:40 · CHECKLIST-DOOR-LINT refused «focused exit 0 · the same-head receipt reports
 *  focusedExit 1» on a FOCUSED_PREEXISTING_ONLY receipt): a requirement that only restates the baseline (`baseline` items ·
 *  «same-head receipt» · «focused exit 0» ⊕ PR refs / «merged to main» / «판정 집사») was decided by done-when.ts judgeCell
 *  before the LLM ran — incl. a focused stage red only on main-also failures. The LLM never re-judges it. */
export function isBaselineClause(text: string, baseline: readonly string[]): boolean {
  const norm = (t: string) => t.toLowerCase().replace(/#\d+/gu, ' ').replace(/[^a-z0-9가-힣]+/gu, '');
  let rest = norm(text);
  const items = baseline.map(norm).filter(Boolean);
  if (!items.some(b => rest.includes(b))) return false;
  for (const w of [...items, 'mergedtomain', 'merged', 'main', '판정집사', 'and', 'pr']) rest = rest.replaceAll(w, '');
  return rest.length <= 2;
}

/** A line written onto another cell's evidence must not cite a PR or a receipt (it would bind / judge that cell). */
export const evidenceSafe = (line: string): string => line.replace(/\s+/gu, ' ').replace(/#(\d)/gu, 'PR $1').replace(/pull\//giu, 'pull ').replace(/PREGATE-GREEN\//gu, 'PREGATE-GREEN ').replace(/\.json\b/giu, ' json');
/** JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL: the judge answered, but its JSON never parsed (index.ts parseJudgeJson) — no measurement. */
const unmeasured = (reason: string): boolean => reason.includes(JUDGE_UNMEASURED);
const clip = (s: string, n = 140): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const reasonLine: Record<FallbackKind, string> = {
  empty_criterion: 'doneCriterion 비어 있음', judge_unavailable: '판정 LLM 불가', judge_unmeasured: '판정 미측정(judge-unmeasured · JSON 수리 1회 뒤에도 해석 불가)', decomposition_uncertain: 'doneCriterion 분해 불확실',
  judgment_untrusted: '판정 불확실', must_unmet_uncited: '필수 미충족 주장에 기준 구절·반대 근거 인용 없음',
};

export interface AssessInput {
  readonly cellId: string;
  readonly criterion: string | undefined;
  readonly evidence: readonly BoardEvidence[];
  readonly settlement?: { contract: GoalContract; evidence: SettlementEvidence };
  readonly goalFloor?: GoalFloor;
  readonly prDiff?: PrDiffFloorInput;
}
export interface AssessDeps {
  /** Present-and-undefined = unavailable (→ fallback); absent = the kit's own LLM. */
  decompose?: ((cellId: string, criterion: string) => Promise<CriterionDecomposition>) | undefined;
  judge?: ((input: BoardJudgmentInput) => Promise<SplitJudgment>) | undefined;
  policy?: JudgingSignPolicy;
  /** Observation only: «provider/model» of the judge the caller's ports call (live: judgeLlmRoute at wake). */
  model?: string;
}

/** doneCriterion ⊕ evidence → the sign decision. Precondition: the baseline holds (judgeCell said «sign»). Never throws. */
export async function assessCriterionForSign(input: AssessInput, deps: AssessDeps = {}): Promise<SignDecision> {
  if (hasGoalFloor(input.goalFloor)) {
    const missingFloor = checkGoalFloorAgainstDiff(input.goalFloor, input.prDiff);
    if (missingFloor.length > 0) {
      return {
        sign: false,
        why: `goal-floor-miss: ${missingFloor.join(' · ')}`,
        cited: [],
        refusalCode: 'goal-floor-miss',
        missingFloor,
      };
    }
  }
  if (input.settlement) {
    const { contract, evidence } = input.settlement;
    const result = settledFromContract(contract, evidence);
    // Only declared scenes are required. Keep proof, review and security checks on every declared row.
    const green = [...evidence.passedProofs].some(key => /^(sim|synthetic):/.test(key));
    const remaining = result.missing.filter(slot => !green || !(slot === 'universe' && !contract.universe?.length ||
      slot === 'edges' && !contract.edges.length || slot === 'sim' && !contract.sim));
    if (green && !remaining.length) return { sign: true, basis: 'criterion', note: '', semantic: contract.red_test ? 'The red test record passed on the landed head' : 'Required scenes passed',
      notes: [], policyVersion: (deps.policy ?? loadJudgingSignPolicy()).version };
    if (!result.settled) return { sign: false, why: remaining[0] === result.missing[0] ? result.next! : 'Complete ' + remaining[0], cited: [] };
  }
  const policy = deps.policy ?? loadJudgingSignPolicy();
  const decompose = 'decompose' in deps ? deps.decompose : (id: string, c: string) => decomposeDoneCriterion(id, c);
  const judge = 'judge' in deps ? deps.judge : (i: BoardJudgmentInput) => classifyBoardRequirements(i);
  const own = !('decompose' in deps) || !('judge' in deps);
  let route: ReturnType<typeof judgeLlmRoute> | null = null;
  if (own) { try { route = judgeLlmRoute(readJudgeLlmPolicy()); } catch { route = null; } }
  const model = deps.model ?? (route?.ok ? `${route.provider}/${route.model}` : undefined);
  const cell = input.cellId;
  const baselineNote = policy.baseline.join(' + ');
  const fallback = (kind: FallbackKind, detail: string, edgeNotes: SignNote[] = []): SignDecision => {
    const why = `${reasonLine[kind]}${detail ? ` (${clip(detail, 160)})` : ''}`;
    if (policy.fallback[kind] === 'refuse') return { sign: false, why, cited: [], ...(model ? { model } : {}) };
    // the unverified part rides on this cell's own sign line — no «-FU» / «-E4» cell
    const line = evidenceSafe(`판정 미확인 — ${why} (서명 근거 = ${baselineNote} · 미재현 추론 = 근거 줄 · 새 칸 없음)`);
    return { sign: true, basis: 'baseline', note: `${why} → 기준 증거(${baselineNote})로 서명 · 근거 줄`, semantic: `doneCriterion policy ${policy.version}: baseline (${baselineNote}) · ${why} → 근거 줄`,
      notes: [...edgeNotes, { reason: kind, line }], policyVersion: policy.version, ...(model ? { model } : {}) };
  };
  const criterion = input.criterion?.trim() ?? '';
  if (!criterion) return fallback('empty_criterion', '');
  if (route && !route.ok) return fallback('judge_unavailable', route.why);
  if (!decompose || !judge) return fallback('judge_unavailable', !decompose ? 'no decomposition port' : 'no judgment port');
  let decomposition: CriterionDecomposition;
  try { decomposition = await decompose(cell, criterion); } catch (e) { return fallback('judge_unavailable', e instanceof Error ? e.message : String(e)); }
  if (!decomposition.trusted) return fallback(unmeasured(decomposition.card.reason) ? 'judge_unmeasured' : /unavailable/u.test(decomposition.card.reason) ? 'judge_unavailable' : 'decomposition_uncertain', decomposition.card.reason);
  if (!decomposition.requirements.some(r => r.classification === 'must')) return fallback('decomposition_uncertain', 'no must segment');
  const requirements = decomposition.requirements;
  let judgment: SplitJudgment;
  try { judgment = await judge({ cellId: cell, requirements, evidence: input.evidence }); } catch (e) { return fallback('judge_unavailable', e instanceof Error ? e.message : String(e)); }
  if (!judgment?.trusted) return fallback(judgment && unmeasured(judgment.card.reason) ? 'judge_unmeasured' : judgment && /unavailable/u.test(judgment.card.reason) ? 'judge_unavailable' : 'judgment_untrusted', judgment ? judgment.card.reason : 'no judgment');
  if (!Array.isArray(judgment.requirements) || judgment.requirements.length !== requirements.length) return fallback('judgment_untrusted', 'row count differs');
  const seen = new Set<string>();
  for (const row of judgment.requirements) {
    const req = requirements.find(x => x.id === row.id);
    if (!req || seen.has(row.id) || row.classification !== req.classification || typeof row.fulfilled !== 'boolean' || !Array.isArray(row.evidenceIds) ||
      !row.evidenceIds.every(id => input.evidence.some(e => e.id === id)) || (row.fulfilled && !row.evidenceIds.length)) return fallback('judgment_untrusted', 'row missing or evidence not linked');
    seen.add(row.id);
  }
  const textOf = (id: string) => requirements.find(r => r.id === id)!.text;
  // JUDGE-MAIN-RED-NOT-BLOCKING ①: a «must unmet» on the baseline itself is done-when's call (already «sign») — a line, never a refusal
  const onBaseline = (x: RequirementJudgment) => isBaselineClause(textOf(x.id), policy.baseline) || (!!x.clause?.trim() && isBaselineClause(x.clause, policy.baseline));
  const baselineNotes: SignNote[] = judgment.requirements.filter(x => x.classification === 'must' && !x.fulfilled && onBaseline(x)).map(x => ({ reason: 'rejected' as const,
    line: evidenceSafe(`리젝된 지적(기준선): «${clip((x.clause ?? '').trim() || textOf(x.id), 120)}» — ${clip(x.reason, 120)} · 기준선 = done-when 결정 판정(같은 head 영수 ⊕ focused · main 기존 빨강만이면 통과)`) }));
  const unmetMust = judgment.requirements.filter(x => x.classification === 'must' && !x.fulfilled && !onBaseline(x));
  const cited = unmetMust.filter(x => citedMustGap(x, requirements.find(r => r.id === x.id)!, input.evidence));
  // NO-AUTO-PAPER-CELLS ① — a cited gap refuses only on a security-4 / data-loss / money PR (the one judgment both callers share)
  const classes = cited.length ? citedPrClasses(input.evidence, [...new Set(cited.flatMap(x => x.evidenceIds))], policy.samePrFix) : [];
  if (cited.length && classes.length) {
    return { sign: false, classes, cited: cited.map(x => ({ clause: x.clause!.trim(), evidenceIds: x.evidenceIds, reason: x.reason })), ...(model ? { model } : {}),
      why: `필수 미충족 — ${cited.map(x => `«${clip(x.clause!.trim(), 120)}» · 반대 근거 ${x.evidenceIds.join(',')}: ${clip(x.reason, 160)}`).join(' / ')}` };
  }
  const rejectedNotes: SignNote[] = [...baselineNotes, ...cited.map(x => ({ reason: 'rejected' as const,
    line: evidenceSafe(`리젝된 지적: «${clip(x.clause!.trim(), 120)}» — ${clip(x.reason, 160)} (보안 4종·데이터 손실·돈 실결함 아님)`) }))];
  // a trusted split: every independent edge left unmet → one line on this cell (대표 11-29: no edge FU cell)
  const edgeNotes: SignNote[] = [...rejectedNotes, ...judgment.requirements.filter(x => x.classification === 'edge' && !x.fulfilled)
    .map(x => ({ reason: 'edge' as const, line: evidenceSafe(`엣지 미확인(칸 없음): ${clip(textOf(x.id), 160)}`) }))];
  const uncitedMust = unmetMust.filter(x => !cited.includes(x));
  if (uncitedMust.length) return fallback('must_unmet_uncited', uncitedMust.map(x => `«${clip(textOf(x.id), 80)}»: ${clip(x.reason, 80)}`).join(' · '), edgeNotes);
  return { sign: true, basis: 'criterion', notes: edgeNotes, policyVersion: judgment.policyVersion, ...(model ? { model } : {}),
    note: `doneCriterion 필수 ${requirements.filter(r => r.classification === 'must').length - rejectedNotes.length} 충족${rejectedNotes.length ? ` · 리젝된 지적 ${rejectedNotes.length}` : ''}${edgeNotes.length > rejectedNotes.length ? ` · 엣지 미확인 ${edgeNotes.length - rejectedNotes.length} (근거 줄 · 칸 없음)` : ''}`,
    semantic: `doneCriterion policy ${judgment.policyVersion}: ${[...judgment.requirements.filter(x => x.fulfilled).map(x => `${x.id}=${x.evidenceIds.join(',')}`), ...(rejectedNotes.length ? [`리젝된 지적 ${rejectedNotes.length}`] : [])].join(' · ')}` };
}
