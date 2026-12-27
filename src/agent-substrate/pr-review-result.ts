import type { ReviewFinding, ReviewProof } from '../kit/review-loop/proof.js';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../kit/review-loop/unparsed-placeholder.js';
import { isSecurityClass, type SecurityClass, type ReviewFollowUp } from './security-hold-policy.js';
import { debug } from '../debug/log.js';
import { safeLogText } from './review-log-text.js';
import {
  evaluateRound1RequirementCheck,
  isRound1RequirementCheckActive,
  isRound1RequirementCheckMustFix,
  mergeRound1RequirementChecks,
  type RequirementCheck,
} from './review-round1-requirement-check.js';
import type { DiffBudgetResult, ReviewerContextBudget, ReviewInput } from './pr-review-prompt.js';

/** 리뷰 판정 어휘(canonical) — 미션·하니스·CLI 단일 출처. pass/warn/fail. */
export type ReviewVerdict = 'pass' | 'warn' | 'fail';

/** verdict 심각도 비교 — 더 나쁜 쪽(fail > warn > pass). 순수. */
export function worseReviewVerdict(a: ReviewVerdict, b: ReviewVerdict): ReviewVerdict {
  const rank = { pass: 0, warn: 1, fail: 2 } as const;
  return rank[a] >= rank[b] ? a : b;
}

/** 리뷰 결과 — critic 계약(Verdict/Must-fix/Should-fix)을 결정론 파싱한 형태. mustFix=블로커(재작업
 *  유발)·shouldFix=비블로커. reviewed=실제 리뷰 완료(fail-soft pass 와 구분·verdict-gated 자동머지). */
/**
 * MUST-FIX가 목표 범위를 이유로 변경을 되돌리거나 별도 변경으로 분리하라고 요구하는지 판별한다.
 * 관측용 문자열 신호 분류일 뿐 verdict나 MUST-FIX 내용을 바꾸지 않는다.
 */
export function isScopeRevertMustFix(mustFix: string): boolean {
  const text = mustFix.toLowerCase();
  const scopeSignal = /무관|범위\s*밖|목표\s*밖|unrelated|out\s+of\s+scope|outside\s+(?:the\s+)?scope/.test(text);
  const revertSignal = /되돌리|분리하|별도\s*(?:pr|변경)|revert|split\s+(?:into|to)|separate\s+(?:pr|change)/.test(text);
  return scopeSignal && revertSignal;
}

/**
 * SCOPE-ESCAPE-AS-REFINE (대표 10-22 «범위 밖 허용도 로직으로») — 범위-되돌림 must-fix 중 강등하지 «않는» 것:
 * 삭제·보호 경로(규칙·자격증명·운영 config)를 되돌리라는 지적. 오케스트레이터 자동 정지 사유(scope-adjacency
 * `ScopeStopReason`)와 같은 선이다 — 상한은 리뷰 문면으로 잴 수 없으니 여기서 다루지 않는다.
 */
// ⚠️ 영어 `remove` 는 «되돌려라» 동사로도 흔하다(«unrelated change, remove it») — 삭제 신호는 `delet` 만 본다.
const SCOPE_REVERT_KEEP_BLOCKER = /삭제|지웠|지운|delet|\.rules\b|credential|secret|auth\.json|\.env\b|config\.json|보호\s*경로|protected/i;

/** 범위-되돌림 must-fix 를 shouldFix 로 강등할 대상인가(결정론 · 문자열만). */
export function isDemotableScopeRevertMustFix(mustFix: string): boolean {
  return isScopeRevertMustFix(mustFix) && !SCOPE_REVERT_KEEP_BLOCKER.test(mustFix);
}

export interface ReauthorClassification {
  class: 'code-defect' | 'authorship-defect';
  finding: string;
  recommendation?: string;
}

function hasReauthorFuRecommendation(classification: ReauthorClassification): boolean {
  const recommendation = classification.recommendation;
  if (recommendation === undefined) return false;
  const cellId = recommendation.split(';', 1)[0]?.trim();
  if (!cellId || !/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-FU$/u.test(cellId)) return false;
  const scopeCut = /(?:^|;)\s*scope-cut\s*=\s*([^;]+)/iu.exec(recommendation)?.[1]?.trim();
  const paths = /(?:^|;)\s*paths\s*=\s*([^;]+)/iu.exec(recommendation)?.[1]?.trim();
  const boundary = /(?:^|;)\s*boundary\s*=\s*([^;]+)/iu.exec(recommendation)?.[1]?.trim();
  const hasCutAction = scopeCut !== undefined && /제외|미포함|분리|빼|후속|exclude|omit|remove|split|defer|out.of.scope/iu.test(scopeCut);
  const hasConcretePaths = paths !== undefined && /[/.\\]/u.test(paths) && paths.length >= 3;
  const hasBoundary = boundary !== undefined && boundary.length >= 8 && !/^(?:tbd|unknown|todo|n\/a)$/iu.test(boundary);
  const hasMockScenario = /(?:^|;)\s*MS-[A-Z0-9][A-Z0-9-]*/iu.test(recommendation);
  return hasCutAction && hasConcretePaths && hasBoundary && hasMockScenario;
}

export interface ReviewResult extends ReviewProof {
  /** Preserve the source line per pass before folding or normalizing the verdict. */
  verdictSources?: Array<{ line: string; texts: string[] }>;
  /** UTF-8 bytes of the largest rendered turn (the transport limit is per turn). */
  inputBytes?: number;
  droppedParts?: string[];
  inputTooLarge?: boolean;
  verdict: ReviewVerdict;
  mustFix: string[];
  securityClass?: SecurityClass;
  securityFindings?: Array<{ text: string; class: 'core'; kind: 'security-only'; securityClass?: SecurityClass }>;
  fu?: ReviewFollowUp[];
  shouldFix: string[];
  /** Diff로 검증할 수 없는 finding. MUST-FIX와 접을 때는 출력 상한 전에 전체를 비교한다. */
  unverified?: string[];
  /** SCOPE-ESCAPE-AS-REFINE — 리뷰어가 must-fix 로 냈지만 «범위 밖이니 되돌려라» 라서 shouldFix 로 내린 원문(관측용). */
  scopeRevertDemoted?: string[];
  /** 리뷰어가 판정에 앞서 더 보아야 한다고 관측한 저장소 맥락. 소비·판정에는 아직 쓰지 않는다. */
  requirements?: string[];
  /** 실제 리뷰가 돌았나(LLM 응답 파싱 성공). 미주입/예외로 verdict='pass' 된 경우와 진짜 PASS 구분. */
  reviewed?: boolean;
  /** 이 리뷰가 실제로 본 diff 양 — 프롬프트를 만든 그 계산에서 나온다(재계산 아님). */
  diffBudget?: Pick<DiffBudgetResult, 'truncated' | 'shownChars' | 'totalChars' | 'omittedFiles'>;
  /** 이 리뷰가 실제로 본 reviewer-provided context 양 — 프롬프트를 만든 그 계산에서 나온다(재계산 아님). */
  contextBudget?: Pick<ReviewerContextBudget, 'itemCount' | 'shownChars' | 'totalChars' | 'truncated' | 'fullyIncludedItems' | 'truncatedItems' | 'omittedItems'>;
  /** 절단된 diff를 보완하려 저장소 파일을 하나 이상 안전하게 열었는가. */
  referencedFilesOpened?: boolean;
  /** 절단된 diff를 보완하려 안전하게 연 저장소 파일 수. */
  referencedFilesRead?: number;
  /** 절단된 diff를 보완하려 안전하게 연 저장소 파일 경로 목록. */
  referencedFilesPaths?: string[];
  /**
   * ⭐ `reviewed:false` 일 때 «왜» 못 했나. ⛔ 종전엔 맨 `catch { }` 라 이 값이 «없었고**,
   * 사용자는 `reviewed=false` 만 보고 원인을 찾을 자리가 없었다(2026-08-07 실측:
   * 레지스트리는 `Unknown ACP backend "…". Known: …` 를 정확히 던지는데 여기서 사라졌다).
   * ⚠️ 미주입(`llmReview` 없음)은 «실패가 아니라 미검토»라 이 칸을 안 채운다 — 둘을 구분한다.
   */
  failureReason?: string;
  /** Subscription reviewer unavailable: the default reviewer produced this verdict. */
  reviewerFallback?: string;
  /** r3+ shadow classification; never triggers checklist mutation or relaunch. */
  reauthorClassifications?: ReauthorClassification[];
  /** REVIEW-ROUND1-REQUIREMENT-CHECK (OPS-RULES §리뷰 1라운드): 1라운드 요구사항 자체 점검 4항. 2라운드부터 생략. */
  requirementCheck?: RequirementCheck;
}

/** Invalid reauthor classifications travel from parsing to chunk folding without entering public review JSON. */
const invalidReauthorFindingsByResult = new WeakMap<ReviewResult, ReadonlySet<string>>();
/** Keep all parsed blockers available to the fold while preserving the public six-item cap. */
const allMustFixByResult = new WeakMap<ReviewResult, readonly string[]>();
const REVIEW_PATH = /(?:[\w.-]+\/)+[\w.-]+\.[a-z0-9_-]+(?::\d+(?::\d+)?)?/i;

function reviewFindingIdentity(value: string): { location?: string; core: string } {
  const raw = value.trim().toLowerCase().replace(/```[\s\S]*?```/g, ' ');
  const location = raw.match(REVIEW_PATH)?.[0];
  const text = raw.replace(/\s+[—–-]\s+(?:omitted|truncated|생략|절단).*/i, ' ');
  const pathPattern = new RegExp(REVIEW_PATH.source, 'gi');
  const pathless = text.replace(pathPattern, ' ');
  const words = pathless
    .split(/[^\p{L}\p{N}_]+/u)
    .filter(Boolean);
  const core = words.join(' ') || pathless.replace(/\s+/g, ' ').trim();
  return { ...(location ? { location } : {}), core };
}

function sameReviewFinding(left: string, right: string): boolean {
  const a = reviewFindingIdentity(left);
  const b = reviewFindingIdentity(right);
  return Boolean(a.location) === Boolean(b.location) && a.location === b.location && a.core === b.core;
}

function dedupeReviewFindings(values: readonly string[]): string[] {
  const unique: string[] = [];
  for (const value of values) if (!unique.some((candidate) => sameReviewFinding(candidate, value))) unique.push(value);
  return unique;
}

/** 모든 리뷰 관측 생산자가 공유하는 diff 예산 필드 계약. 예산 부재는 빈 객체로 보존한다.
 *  ⚠️ 내부 타입 — 소비자는 `...reviewDiffBudgetObservation(r)` 로 스프레드만 하므로 이름을 참조하지
 *  않는다(dead export 금지·review · `pty-control-ipc.ts:7` 선례). 실 소비자가 생기면 그때 export 한다. */
interface ReviewDiffBudgetObservation {
  diffTruncated?: boolean;
  diffShownChars?: number;
  diffTotalChars?: number;
  diffOmittedFiles?: number;
}

/** 리뷰 엔진이 산출한 예산을 관측 필드로 옮긴다. 재계산하지 않으며, 없음은 비절단으로 꾸미지 않는다. */
export function reviewDiffBudgetObservation(
  review: Pick<ReviewResult, 'diffBudget'>,
): ReviewDiffBudgetObservation {
  const budget = review.diffBudget;
  return budget ? {
    diffTruncated: budget.truncated,
    diffShownChars: budget.shownChars,
    diffTotalChars: budget.totalChars,
    diffOmittedFiles: budget.omittedFiles,
  } : {};
}

/**
 * ★ 여러 패스의 리뷰 결과를 «하나»로 접는다. 순수.
 *
 * ⛔⭐ 접는 규칙에 이유가 있다:
 *   verdict  — ***하나라도 fail 이면 fail***. 다수결이 «아니다»: 한 조각에서 찾은 진짜 결함은
 *              다른 조각이 깨끗하다고 사라지지 않는다. warn 도 같은 논리로 전파한다.
 *   reviewed — ***모든 패스가 돌았을 때만 true***. 한 패스라도 못 돌았으면 그 조각을 «안 본» 것이고,
 *              「리뷰했다」고 말하면 병합 게이트가 거짓 위에서 판단한다.
 *   지적     — 순서 보존 ⊕ 정확 중복 제거. 상한 6 은 `parseReviewResult` 와 같은 값으로 맞춘다.
 */
export function foldReviewResults(
  results: readonly ReviewResult[],
): Pick<ReviewResult, 'verdict' | 'mustFix' | 'shouldFix' | 'unverified' | 'scopeRevertDemoted' | 'requirements' | 'reviewed' | 'failureReason' | 'reviewerFallback' | 'reauthorClassifications' | 'securityClass' | 'securityFindings' | 'fu' | 'requirementCheck'> & ReviewProof {
  const dedupe = (values: readonly string[]): string[] => [...new Set(values)];
  const collect = (pick: (r: ReviewResult) => readonly string[] | undefined): string[] =>
    dedupe(results.flatMap((r) => [...(pick(r) ?? [])]));
  const mergedRequirementCheck = mergeRound1RequirementChecks(results.map((r) => r.requirementCheck));
  let verdict: ReviewVerdict = results.some((r) => r.verdict === 'fail') ? 'fail'
    : results.some((r) => r.verdict === 'warn') ? 'warn'
      : 'pass';
  const rawAllMustFix = dedupeReviewFindings(results.flatMap((r) => [...(allMustFixByResult.get(r) ?? r.mustFix)]));
  const nonReqCheckMustFix = mergedRequirementCheck
    ? rawAllMustFix.filter((finding) => !isRound1RequirementCheckMustFix(finding))
    : rawAllMustFix;
  const allMustFix = mergedRequirementCheck
    ? [...mergedRequirementCheck.mustFix, ...nonReqCheckMustFix]
    : nonReqCheckMustFix;
  const unverified = dedupeReviewFindings(results.flatMap((r) => [...(r.unverified ?? [])]));
  const mustFix = allMustFix.filter((finding) => !unverified.some((item) => sameReviewFinding(finding, item)));
  if (mergedRequirementCheck) {
    if (mergedRequirementCheck.missingKeys.length > 0) {
      verdict = 'fail';
    } else if (verdict === 'fail' && mustFix.length === 0) {
      const onlyReqCheckFails = results.every((r) => {
        if (r.verdict !== 'fail') return true;
        const chunkMustFix = allMustFixByResult.get(r) ?? r.mustFix;
        return chunkMustFix.length > 0 && chunkMustFix.every(isRound1RequirementCheckMustFix);
      });
      if (onlyReqCheckFails) {
        verdict = results.some((r) => r.verdict === 'warn') ? 'warn' : 'pass';
      }
    }
  }
  const independentFail = results.some((result) => result.verdict === 'fail'
    && ((allMustFixByResult.get(result) ?? result.mustFix).length === 0)
      || (result.verdict === 'fail'
        && (allMustFixByResult.get(result) ?? result.mustFix)
          .some((finding) => !unverified.some((item) => sameReviewFinding(finding, item)))));
  if (verdict === 'fail' && mustFix.length === 0 && unverified.length > 0 && !independentFail) verdict = 'warn';
  const boundedMustFix = mustFix.slice(0, 6);
  const shouldFix = collect((r) => r.shouldFix).slice(0, 6);
  const requirements = collect((r) => r.requirements);
  const scopeRevertDemoted = collect((r) => r.scopeRevertDemoted);
  const failed = results.find((r) => r.reviewed !== true);
  const reviewerFallback = results.find((r) => r.reviewerFallback)?.reviewerFallback;
  const reauthorCandidates = results.flatMap((r) => r.reauthorClassifications ?? []);
  const invalidReauthorFindings = new Set(results.flatMap((r) => [...(invalidReauthorFindingsByResult.get(r) ?? [])]));
  const candidateCounts = new Map<string, number>();
  for (const candidate of reauthorCandidates) candidateCounts.set(candidate.finding, (candidateCounts.get(candidate.finding) ?? 0) + 1);
  const reauthorClassifications = reauthorCandidates.filter((candidate) =>
    mustFix.includes(candidate.finding)
    && !invalidReauthorFindings.has(candidate.finding)
    && candidateCounts.get(candidate.finding) === 1
    && (candidate.class === 'code-defect' || hasReauthorFuRecommendation(candidate)));
  const securityComplete = results.filter(r => r.verdict === 'fail').every(r => {
    const all = allMustFixByResult.get(r) ?? r.mustFix;
    return all.length > 0 && all.length <= 6 && r.securityFindings?.length === all.length
      && all.every(text => r.securityFindings?.filter(item => item.text === text).length === 1);
  });
  const securityFindings = securityComplete && allMustFix.length <= 6 ? results.flatMap(r => r.securityFindings ?? []) : [];
  const classes = [...new Set(results.flatMap(r => r.securityClass ? [r.securityClass] : []))];
  const fu = results.flatMap(r => r.fu ?? []);
  return {
    verdict,
    ...(classes.length === 1 ? { securityClass: classes[0] } : {}),
    securityFindings,
    ...(fu.length ? { fu } : {}),
    ...(results.some(r => r.findings) ? { findings: results.flatMap(r => r.findings ?? []) } : {}),
    ...(results.length && results.every(r => r.coreClear === true) ? { coreClear: true as const } : {}),
    ...(results.length && results.every(r => r.securityClear === true) ? { securityClear: true as const } : {}),
    mustFix: boundedMustFix,
    shouldFix,
    ...(unverified.length ? { unverified } : {}),
    ...(scopeRevertDemoted.length ? { scopeRevertDemoted } : {}),
    ...(requirements.length ? { requirements } : {}),
    reviewed: results.length > 0 && failed === undefined,
    ...(failed?.failureReason ? { failureReason: failed.failureReason } : {}),
    ...(reviewerFallback ? { reviewerFallback } : {}),
    ...(reauthorClassifications.length ? { reauthorClassifications } : {}),
    ...(mergedRequirementCheck ? { requirementCheck: mergedRequirementCheck.requirementCheck } : {}),
  };
}

/** «지적 없음» 표지 — 일부 모델(GLM-5.3 실측)이 빈 섹션 대신 `- (없음 — …)` / `- none` 을 항목으로 쓴다.
 *  ⭐ 표지 «만»인 항목을 0건으로 접는다. 두 모양뿐이다:
 *   ① 낱말 하나(`none`·`없음`·`N/A`·`해당 없음` · 끝 마침표 허용)
 *   ② 항목 «전체»가 괄호에 싸인 표지 — 설명이 붙으면 그 설명이 «지적이 없다»는 말일 때만
 *      (`(없음 — 블로커 수준의 결함은 발견되지 않음)` · `(none — no blockers)`).
 *  ⛔ 그 밖은 «지적»으로 남긴다 — `없음 — 인증 검사가 없어 …` · `(none: the new export is never called)` ·
 *  `none of the tests …`. 표지 낱말로 시작하는 실제 블로커를 지우면 PASS/WARN 리뷰에서 블로커가 사라진다. */
const NONE_WORD = String.raw`(?:없음|해당\s*없음|n\/a|none|nothing)`;
const BARE_SENTINEL = new RegExp(String.raw`^${NONE_WORD}\s*[.。]?$`, 'i');
// GLM 은 비어 있는 mustFix 항목이나 괄호 안의 한 문장으로 무소견을 적는다.
// 괄호 전체만 검사한다. 중간에 "no blockers" 가 있어도 뒤에 지적이 이어지면 버리지 않는다.
const BRACKETED_PLACEHOLDER = /^[（(]\s*([\s\S]*?)\s*[）)]$/;
const PLACEHOLDER_ONLY = /^(?:없음|해당\s*없음|none|n\/a|no\s+blockers?)$/i;
const PLACEHOLDER_END = /(?:블로커|차단)(?:\s*(?:수준의?\s*)?(?:결함|문제|이슈|지적))?\s*없음$|no\s+blockers?$/i;
function isBracketedPlaceholder(text: string): boolean {
  const bracketed = BRACKETED_PLACEHOLDER.exec(text);
  if (!bracketed) return false;
  const inside = bracketed[1]!.trim().replace(/(?:\s*(?:…|\.{2,}|[.。]))+\s*$/, '').trim();
  return PLACEHOLDER_ONLY.test(inside) || PLACEHOLDER_END.test(inside);
}
const DASH_ONLY_SENTINEL = /^[([（【]\s*[-—–]\s*[)\]）】]$/;
// 목록 항목의 바깥 `- `와 별개로, 리뷰어가 괄호 안에도 장식 대시를 둘 수 있다: `- (- 없음 -)`.
const DASH_WRAPPED_BRACKETED_SENTINEL = new RegExp(String.raw`^[([（【]\s*(?:[-—–]+\s*)?${NONE_WORD}\s*(?:[-—–]+\s*)?[)\]）】]$`, 'i');
const BRACKETED_SENTINEL = new RegExp(String.raw`^[([（【]\s*${NONE_WORD}(?:\s*[—–\-:.,;·]\s*([^)\]）】]*))?\s*[)\]）】]$`, 'i');
// ⭐ 설명 «전체»가 「지적 없음」 한 문장일 때만 — 일부만 맞아도 접으면 `(none: no blockers are checked because …)` 같은 지적이 사라진다.
const NO_FINDING_REMARK = new RegExp([
  String.raw`^(?:(?:블로커|차단)\s*)?(?:수준의?\s*)?(?:결함|문제|이슈|지적|블로커)(?:은|는|이|가)?\s*(?:발견되지\s*않(?:음|았(?:다|습니다)?)|없(?:음|다|습니다))[.。]?$`,
  // REVIEW-MUSTFIX-NONE-PARSE — `(없음 — 이 조각 범위에서는 차단 결함 없음)` 꼬리.
  String.raw`^(?:이\s*)?(?:조각\s*)?범위(?:에서는|에서|엔)?\s*(?:블로커|차단)(?:\s*(?:수준의?\s*)?(?:결함|문제|이슈|지적))?\s*없(?:음|다|습니다)[.。]?$`,
  String.raw`^이\s*조각에서\s*확인된\s*코어\s*결함\s*없음\s*[—–-]\s*명시\s*intent\s*기준\s*mustFix\s*는\s*비움$`,
  String.raw`^이\s*조각에서\s*검증된\s*(?:차단\s*)?결함은\s*발견되지\s*않음(?:\s*\(mustFix\s*\[\]\))?$`,
  String.raw`^코드\s*경로\s*자체는\s*결함\s*없음[.。]?$`,
  String.raw`^(?:no|zero)\s+(?:blocking\s+)?(?:blockers?|defects?|issues?|problems?|findings?|must-?fix(?:es)?)(?:\s+found)?\.?$`,
  String.raw`^nothing\s+(?:blocking|to\s+fix)\.?$`,
  // REVIEW-MUSTFIX-NONE-SENTINEL — `(없음 — 수용기준 충족)` · `(none — acceptance criteria met)` (GLM 실측 6건). «미충족» 은 ^ 앵커로 안 맞는다.
  String.raw`^수용\s*기준(?:을|이)?\s*(?:(?:모두|전부)\s*)?충족(?:함|됨|했다|합니다)?[.。]?$`,
  String.raw`^(?:all\s+)?acceptance\s+criteria\s+(?:are\s+)?(?:all\s+)?met\.?$`,
].join('|'), 'i');
// Whole-item no-finding statements are safe to fold. Any additional clause is kept fail-closed.
const UNBRACKETED_NO_FINDING_REMARK = /^(?:(?:블로커|차단|코어|실제)\s*)?(?:수준의?\s*)?(?:결함|문제|이슈|지적|블로커|findings?|defects?|issues?|problems?|blockers?)(?:은|는|이|가)?\s*(?:발견되지\s*않(?:음|았(?:다|습니다)?)|없(?:음|다|습니다)|not\s+found|none\s+found)[.。]?$/i;
// OP #3173 — 설명은 의미 추정하지 않는다. 실측으로 무소견임을 확인한 문장만 등록한다.
// 문법 밖 `없음 — 설명`은 실제 결함일 수 있으므로 mustFix에 남긴다.
const LONG_BRACKETED_SENTINEL = new RegExp(String.raw`^[([（【]\s*(?:[-—–]+\s*)?${NONE_WORD}\s*[—–\-:·]\s*([\s\S]+?)\s*[)\]）】]$`, 'i');
const KNOWN_NO_FINDING_REMARKS = new Set([
  // #27349 저장 JSON의 실제 무소견 문구.
  '문서 전용 변경이고 의도된 산출물이 실제로 존재하며 배선 누락·죽은 코드·Goodhart 해당 없음',
  // #29974 ACP 실측: 단독 (없음) 뒤에 차단 결함 부재와 통과 근거를 적은 닫힌 문장.
  '막는 결함은 찾지 못했다. ref → 전체 SHA 고정, 이미지 SHA12 태그, Job 쪽 `imageCommit==source.sha`·`image==shelfImage` 가드까지 한 줄로 이어진다.',
]);
// #30028 ACP 저장 리뷰의 긍정 수용 서술. 광범위한 의미 추정보다 원문을 고정한다.
const KNOWN_POSITIVE_FINDINGS = new Set([
  '없음. 수용 기준은 코드와 시험 기준으로 충족한다.',
  '프로토타입 키(`constructor`·`__proto__`)를 Map 으로 바르게 센다.',
  '분모는 `task-agent/entrance-denominator` 별도 이벤트로만 나간다. `task-agent/action` 은 그대로다.',
  'retro 사실과 tasks cover 집계는 분모 줄이 있든 없든 같다. 시험(`retro-cli.test.ts`)이 이를 고정하고, 임시 폴더는 `finally` 의 `rmSync` 로 지운다.',
  // 이 후속 PR 자체의 ACP r2: 닫힌 무소견 문장.
  '없음 — 막는 결함은 찾지 못했다.',
  // REVIEW-MUSTFIX-NONE-NORMALIZE · 2026-10-22 ACP 저장 결과 #30199/#30188/#30183.
  // 설명을 의미 추정으로 삭제하지 않는다. 원문 전체 일치만 무결함으로 접는다.
  '(없음) #30188(UX)과 #30189(MK)는 서로 다른 파일만 고쳐서 글자 단위로 겹치는 곳이 없습니다. 합친 뒤에 새로 생긴 회귀도 찾지 못했습니다.',
  '없음. 네 고침 모두 지금 저장소 계약과 맞는다. 하나씩 대조했다.',
  '`catalog.yaml:24` kinds 끝에 `classify`가 있다.',
  '`research-loop.yaml`은 노드 26개이고 `entry_node: intake`다.',
  '`self-implement.ts:247`이 `cwd-repository`를 돌려준다.',
  '기본 확장 판정(`scope-adjacency.ts:121`)은 삭제를 `deletion` 정지 사유로 본다.',
  "`tier-split.ts`의 `planTierSplit`은 두 경우를 `kind:'blocked'`로 돌려보냅니다.",
  'device-test 조각 없이 feature 조각만 있는 경우: `device-first-stage-missing`',
  'device-test 조각이 2개 이상이거나, 첫 조각이 아니거나, 그 뒤에 feature가 아닌 조각이 섞인 경우: `device-first-order-invalid`',
  '이 반환은 `tier-split.ts:114`에서 `handTask({ ...hand, tierSplitBlocked: plan.reason })` 한 곳으로만 이어집니다. decomposer의 timeout이나 throw도 같은 blocked 경로를 탑니다.',
  '`task-hand.ts`는 다음 세 줄에서 이 경우를 처리합니다.',
  "`:1066`: 카드 status를 `'failed'`로 정하고, history에 `tier-split-failed: <reason>`을 남깁니다.",
]);
function isPositiveNoFinding(text: string): boolean {
  return KNOWN_POSITIVE_FINDINGS.has(text);
}
/** 괄호 안 `없음` 뒤 설명이 닫힌 무소견 문법에 정확히 들어가는가. */
function isLongNoFindingBracket(text: string): boolean {
  const m = LONG_BRACKETED_SENTINEL.exec(text.trim());
  if (!m) return false;
  const remark = m[1]!.trim();
  const bareRemark = remark.replace(/\s*[-—–]+\s*$/, '').trim();
  return NO_FINDING_REMARK.test(bareRemark) || KNOWN_NO_FINDING_REMARKS.has(bareRemark);
}
/** must-fix 항목이 «지적 없음» 표지인가 — must-fix 를 세는 자리는 전부 `parseReviewResult` 를 거친다
 *  (`self review --json` 의 `mustFix` → TA `parseReviewResultOutput` → `pr land --overlap-evidence` 의 `review-must-fix-N`).
 *  ⭐ export — `parseReviewResultOutput` 가 «같은» 판정으로 저장된 결과의 표지 줄을 다시 접는다(PR-LAND-MUSTFIX-NONE · 복제 금지). */
export function isNoneSentinelFinding(finding: string): boolean {
  const text = finding.trim();
  if (!text || text === '[]' || isBracketedPlaceholder(text)) return true;
  if (isPositiveNoFinding(text)) return true;
  if (text === '(없음 — 막는 결함은 찾지 못했다.)') return true;
  if (/^[-—–]+$/.test(text)) return true;
  const markerText = text.replace(/^[—–-]+\s*|\s*[—–-]+$/g, '').trim();
  const unbracketedNone = new RegExp(String.raw`^${NONE_WORD}\s*[—–\-:·]\s*(.+)$`, 'i').exec(markerText);
  if (unbracketedNone && UNBRACKETED_NO_FINDING_REMARK.test(unbracketedNone[1]!.trim())) return true;
  if (UNBRACKETED_NO_FINDING_REMARK.test(markerText)) return true;
  const leadingNone = /^[（(]\s*(?:없음|none)\s*[）)]\s+(.+)$/i.exec(markerText);
  if (leadingNone && KNOWN_NO_FINDING_REMARKS.has(leadingNone[1]!.trim())) return true;
  if (NO_FINDING_REMARK.test(markerText)) return true;
  const bracketedRemark = BRACKETED_PLACEHOLDER.exec(markerText);
  if (bracketedRemark && NO_FINDING_REMARK.test(bracketedRemark[1]!.trim())) return true;
  if (markerText && (BARE_SENTINEL.test(markerText) || DASH_ONLY_SENTINEL.test(markerText) || DASH_WRAPPED_BRACKETED_SENTINEL.test(markerText))) return true;
  const bracketed = BRACKETED_SENTINEL.exec(markerText);
  if (bracketed) {
    const remark = bracketed[1]?.trim();
    if (!remark || NO_FINDING_REMARK.test(remark)) return true;
  }
  return isLongNoFindingBracket(markerText);
}

/** critic 응답 파싱 → ReviewResult. VERDICT + MUST-FIX/SHOULD-FIX/REQUIREMENTS 섹션 분해.
 *  verdict=FAIL 인데 must-fix 미기재면 첫 finding 을 must 로 승격(블로커 근거 보존). */
type MockFirstFindingCategory = 'LIVE-ONLY' | 'GOODHART' | 'CODE-DEFECT' | 'SECURITY-DATA-LOSS';
interface MockFirstFindingClassification { category: MockFirstFindingCategory; finding: string; }
/** ⭐ `VERDICT: PASS|WARN|FAIL` 판정 줄 — `parseReviewResult` 와 `reviewedResultFromRaw` 가 «같은» 정규식을 쓴다(존재 판정이 갈리면 안 된다). */
const VERDICT_LINE = /VERDICT:\s*(PASS|WARN|FAIL)/i;

// REVIEW-DELTA-UNPARSED-CARRYOVER: the parse placeholder lives in one leaf (the land's review admission reads it without this door).
export { REVIEW_UNPARSED_FAIL_PLACEHOLDER, isUnparsedFailPlaceholder } from '../kit/review-loop/unparsed-placeholder.js';

export function parseReviewResult(text: string, round?: number): ReviewResult {
  const vm = VERDICT_LINE.exec(text);
  const verdict = (vm ? vm[1]!.toLowerCase() : 'pass') as ReviewVerdict;
  const lines = text.split('\n').map((l) => l.trim());
  const mustFix: string[] = [];
  const shouldFix: string[] = [];
  const unverified: string[] = [];
  const requirements: string[] = [];
  const reauthorCandidates: ReauthorClassification[] = [];
  const reauthorRawLines: string[] = [];
  const securityLines: string[] = [];
  const labels = new Map<string, ReviewFinding>();
  let securityClear = false;
  let coreClear = false;
  let securityClass: SecurityClass | undefined;
  let securityClassLines = 0;
  let fallbackFinding: string | undefined;
  let droppedNonePlaceholders = 0;
  let section: 'must' | 'should' | 'unverified' | 'requirements' | 'reauthor' | 'mockFirst' | 'security' | 'requirementCheck' | null = null;
  const mockFirstClassifications: MockFirstFindingClassification[] = [];
  let mockFirstSectionSeen = false;
  let mockFirstMalformedClassificationCount = 0;
  for (const l of lines) {
    if (/^securityClear: true$/i.test(l)) { securityClear = true; section = null; continue; }
    if (/^coreClear: true$/i.test(l)) { coreClear = true; section = null; continue; }
    const classMatch = /^securityClass:\s*(\S+)\s*$/i.exec(l);
    if (classMatch) { securityClassLines++; if (isSecurityClass(classMatch[1])) securityClass = classMatch[1]; section = null; continue; }
    if (/^REQUIREMENT-?CHECK:/i.test(l)) { section = 'requirementCheck'; continue; }
    if (/^SECURITY-FINDINGS:\s*$/i.test(l)) { section = 'security'; continue; }
    if (/^MUST-?FIX/i.test(l)) { section = 'must'; continue; }
    if (/^SHOULD-?FIX/i.test(l)) { section = 'should'; continue; }
    if (/^UNVERIFIED:\s*$/i.test(l)) { section = 'unverified'; continue; }
    if (/^REQUIREMENTS:\s*$/i.test(l)) { section = 'requirements'; continue; }
    if (/^REAUTHOR-CLASSIFICATION:/i.test(l)) { section = 'reauthor'; continue; }
    if (/^MOCK-FIRST-CLASSIFICATION:/i.test(l)) { section = 'mockFirst'; mockFirstSectionSeen = true; continue; }
    if (/^(WATCH|VERDICT)/i.test(l)) { section = null; continue; }
    if (section === 'mockFirst' && l !== '' && !l.startsWith('- ')) {
      mockFirstMalformedClassificationCount++;
      continue;
    }
    if (l.startsWith('- ')) {
      let f = l.slice(2).trim();
      const label = section === 'must' || section === 'should' || section === 'unverified'
        ? /^\[(core|edge)(?:\s+scene\s*=\s*([\w.-]+(?:\/[\w.-]+)*))?\]\s+(.+)$/.exec(f) : null;
      if (label) {
        f = label[3]!;
        const prior = labels.get(f);
        const cls = prior?.class === 'core' || label[1] === 'core' ? 'core' : 'edge';
        // JUDGE-LANDED-HEAD-REVIEW-CARRY (b): a reviewer names a scene as «world/SCENE» (`desktop/WIN-DIR-FSYNC-REST`) — before this the
        // `/` failed the label, the tag stayed in the finding text and the scene was lost (12-17: #46915 #46656 #46673 #46441). The
        // scene is kept as its bare id: the judge's scene index (simSceneIndex) and the sim summaries key a scene by its bare id.
        const scene = label[2]?.split('/').pop();
        labels.set(f, { text: f, class: cls, ...(scene ? { scene } : {}) });
      }
      if (!f) continue;
      if (section === 'requirementCheck') { continue; }
      else if (section === 'security') { securityLines.push(f); }
      else if (section === 'must') {
        if (isNoneSentinelFinding(f)) droppedNonePlaceholders++;
        else mustFix.push(f);
      } else if (section === 'should') {
        if (isNoneSentinelFinding(f)) droppedNonePlaceholders++;
        else shouldFix.push(f);
      }
      else if (section === 'unverified') unverified.push(f);
      else if (section === 'requirements') requirements.push(f);
      else if (section === 'mockFirst') {
        const match = /^(LIVE-ONLY|GOODHART|CODE-DEFECT|SECURITY-DATA-LOSS):\s*(.+)$/.exec(f);
        if (match) mockFirstClassifications.push({ category: match[1] as MockFirstFindingCategory, finding: match[2]!.trim() });
        else mockFirstMalformedClassificationCount++;
      }
      else if (section === 'reauthor') {
        reauthorRawLines.push(f);
        const match = /^(CODE-DEFECT|AUTHORSHIP-DEFECT):\s*(.+)$/.exec(f);
        if (match) {
          const [finding, recommendation] = match[2]!.split(/\s+\|\s+SCOPE CUT \+ FU:\s*/i, 2);
          reauthorCandidates.push({
            class: match[1] === 'CODE-DEFECT' ? 'code-defect' : 'authorship-defect',
            finding: finding!.trim(),
            ...(recommendation?.trim() ? { recommendation: recommendation.trim() } : {}),
          });
        }
      }
      else fallbackFinding ??= f;
    }
  }
  const mustFixBeforeUnverified = mustFix.length;
  const verifiedMustFix = mustFix.filter((finding) => !unverified.some((item) => sameReviewFinding(finding, item)));
  const uniqueMustFix = verifiedMustFix.filter((finding, index) =>
    verifiedMustFix.findIndex((candidate) => sameReviewFinding(candidate, finding)) === index);
  mustFix.splice(0, mustFix.length, ...uniqueMustFix);
  const mustFixRemovedAsUnverified = mustFixBeforeUnverified > 0 && verifiedMustFix.length === 0;
  if (droppedNonePlaceholders > 0) {
    try {
      debug.log('review.parse', 'none-placeholder-dropped', { count: droppedNonePlaceholders });
    } catch { /* observation must not change parsed review data */ }
  }
  if (verdict === 'fail' && mustFix.length === 0 && !mustFixRemovedAsUnverified) {
    const first = shouldFix.shift() ?? fallbackFinding;
    mustFix.push(first ?? REVIEW_UNPARSED_FAIL_PLACEHOLDER);
  }
  // SCOPE-ESCAPE-AS-REFINE — 골의 대상 경로는 출발점이다: «범위 밖이니 되돌려라/분리하라» 는 블로커가 아니라 비블로커.
  //   삭제·보호 경로 지적은 블로커로 남긴다. 남은 블로커가 없으면 FAIL → WARN(위 «FAIL 인데 must-fix 없음» 승격을 다시 타지 않는다).
  const scopeRevertDemoted = mustFix.filter(isDemotableScopeRevertMustFix);
  let finalVerdict = verdict;
  if (verdict === 'fail' && mustFixRemovedAsUnverified && mustFix.length === 0) finalVerdict = 'warn';
  if (scopeRevertDemoted.length > 0) {
    const kept = mustFix.filter((finding) => !isDemotableScopeRevertMustFix(finding));
    mustFix.splice(0, mustFix.length, ...kept);
    // 리뷰어가 원래 낸 should-fix 를 앞에 둔다 — 아래 상한(6)이 원래 지적을 밀어내지 않게(강등 원문은 scopeRevertDemoted 에 전부 남는다).
    shouldFix.push(...scopeRevertDemoted);
    if (verdict === 'fail' && kept.length === 0) finalVerdict = 'warn';
    try {
      debug.log('review.parse', 'scope-revert-demoted', { count: scopeRevertDemoted.length, verdictBefore: verdict, verdictAfter: finalVerdict,
        remainingMustFix: kept.length, heads: scopeRevertDemoted.map((finding) => safeLogText(finding, 120)) });
    } catch { /* observation must not change parsed review data */ }
  }

  // REVIEW-POLICY-MOCK-FIRST — only an explicit LIVE-ONLY label can lower a blocker.
  // Conflicting, duplicated, or absent labels fail closed; code/security/Goodhart remain blockers.
  const categoriesFor = (finding: string) => mockFirstClassifications.filter((item) => sameReviewFinding(item.finding, finding));
  const liveOnlyDemoted: string[] = [];
  const keptAfterMockFirst: string[] = [];
  for (const finding of mustFix) {
    const labels = categoriesFor(finding);
    if (mockFirstMalformedClassificationCount === 0 && labels.length === 1 && labels[0]!.category === 'LIVE-ONLY') liveOnlyDemoted.push(finding);
    else keptAfterMockFirst.push(finding);
  }
  if (liveOnlyDemoted.length > 0) {
    mustFix.splice(0, mustFix.length, ...keptAfterMockFirst);
    const liveFollowups = liveOnlyDemoted.map((finding) => '실물 검증은 -LIVE 후속 칸 후보: ' + finding);
    shouldFix.splice(0, shouldFix.length, ...liveFollowups, ...shouldFix.filter((item) => !liveFollowups.includes(item)));
    if (verdict === 'fail' && mustFix.length === 0) finalVerdict = 'warn';
  }
  const mockFirstCounts = {
    classificationMissing: !mockFirstSectionSeen,
    malformedClassificationCount: mockFirstMalformedClassificationCount,
    liveOnly: mockFirstClassifications.filter((item) => item.category === 'LIVE-ONLY').length,
    goodhart: mockFirstClassifications.filter((item) => item.category === 'GOODHART').length,
    codeDefect: mockFirstClassifications.filter((item) => item.category === 'CODE-DEFECT').length,
    securityDataLoss: mockFirstClassifications.filter((item) => item.category === 'SECURITY-DATA-LOSS').length,
    demoted: liveOnlyDemoted.length,
    retainedMustFix: mustFix.length,
    unclassifiedMustFix: mustFix.filter((finding) => categoriesFor(finding).length !== 1).length,
    verdictBefore: verdict,
    verdictAfter: finalVerdict,
  };
  try { debug.log('review.mock-first', 'classified', mockFirstCounts); } catch { /* observation must not change review result */ }

  const candidateCounts = new Map<string, number>();
  for (const candidate of reauthorCandidates) candidateCounts.set(candidate.finding, (candidateCounts.get(candidate.finding) ?? 0) + 1);
  const referencedReauthorFindings = [...new Set(reauthorRawLines.map(rawReauthorFinding).filter(Boolean))];
  const reauthorInvalidFindings = referencedReauthorFindings.filter((finding) => {
    const rawLines = reauthorRawLines.filter((line) => rawReauthorFinding(line) === finding);
    const candidates = reauthorCandidates.filter((candidate) => candidate.finding === finding);
    return rawLines.length !== 1 || candidates.length !== 1
      || (candidates[0]!.class === 'authorship-defect' && !hasReauthorFuRecommendation(candidates[0]!));
  });
  const invalidFindingSet = new Set(reauthorInvalidFindings);
  const reauthorClassifications = round !== undefined && round >= 3 ? reauthorCandidates.filter((candidate) => {
    if (!mustFix.includes(candidate.finding) || invalidFindingSet.has(candidate.finding) || candidateCounts.get(candidate.finding) !== 1) return false;
    if (candidate.class === 'code-defect') return true;
    return hasReauthorFuRecommendation(candidate);
  }) : [];
  const round1Check = isRound1RequirementCheckActive(round)
    ? evaluateRound1RequirementCheck(text)
    : undefined;
  if (round1Check && round1Check.mustFix.length > 0) {
    // OPS-RULES §리뷰 1라운드: 4항 누락은 코드 지적보다 먼저 1라운드 필수 지적(mustFix)으로 올린다.
    mustFix.splice(0, 0, ...round1Check.mustFix);
    finalVerdict = 'fail';
  }
  const fallback = text.match(/\n\[reviewer fallback: ([^\r\n]+)\]$/);
  const securityFindings = (mustFix.length > 6 || (securityClassLines > 0 && (securityClassLines !== 1 || !securityClass)) ? [] : securityLines).flatMap(line => {
    const match = /^(.*?)\s+\|\s+(none|destructive|secret-leak|unauth-remote|cross-user-data)$/.exec(line);
    if (!match || !mustFix.includes(match[1]!) || securityLines.filter(other => other.startsWith(match[1]! + ' | ')).length !== 1) return [];
    return [{ text: match[1]!, kind: 'security-only' as const, class: 'core' as const, ...(isSecurityClass(match[2]) ? { securityClass: match[2] } : {}) }];
  });
  const securityTexts = new Set(securityLines.map(line =>
    /^(.*?)\s+\|\s+(?:none|destructive|secret-leak|unauth-remote|cross-user-data)$/.exec(line)?.[1]));
  const result: ReviewResult = {
    verdict: finalVerdict,
    ...(labels.size || coreClear || securityClear ? {
      findings: [...new Set([...mustFix, ...shouldFix, ...unverified])].map(text => ({
        ...labels.get(text), text,
        class: securityTexts.has(text) || (securityClass && mustFix.includes(text))
          ? 'core' : labels.get(text)?.class ?? (mustFix.includes(text) ? 'core' : 'edge'),
      })),
      ...(coreClear ? { coreClear: true } : {}),
      ...(securityClear && !securityLines.length && !securityClassLines ? { securityClear: true } : {}),
    } : {}),
    ...(securityClassLines === 1 && securityClass ? { securityClass } : {}),
    securityFindings,
    mustFix: mustFix.slice(0, 6),
    shouldFix: shouldFix.slice(0, 6),
    ...(unverified.length ? { unverified } : {}),
    ...(scopeRevertDemoted.length ? { scopeRevertDemoted } : {}),
    ...(fallback ? { reviewerFallback: fallback[1] } : {}),
    ...(requirements.length ? { requirements } : {}),
    ...(reauthorClassifications.length ? { reauthorClassifications } : {}),
    ...(round1Check ? { requirementCheck: round1Check.requirementCheck } : {}),
  };
  if (round !== undefined && round >= 3 && reauthorInvalidFindings.length) {
    invalidReauthorFindingsByResult.set(result, new Set(reauthorInvalidFindings));
  }
  allMustFixByResult.set(result, [...mustFix]);
  return result;
}

/** Extract the exact referenced finding from a raw classification bullet, even if its class label is invalid. */
function rawReauthorFinding(line: string): string {
  const colon = line.indexOf(':');
  const body = colon < 0 ? line : line.slice(colon + 1).trim();
  return body.split(/\s+\|/, 1)[0]!.trim();
}

/** 판정 줄 없는 응답의 사유 값 — 기존 «리뷰 못 함» 경로(`reviewed:false` ⊕ `failureReason`)를 그대로 탄다. */
export const NO_VERDICT_LINE_REASON = 'no-verdict-line';

/**
 * ⛔⭐⭐ REVIEW-NO-VERDICT-FAILCLOSED(2026-10-10) — 리뷰어 응답 «하나»를 결과로 접는다.
 *   `parseReviewResult` 는 `VERDICT:` 줄이 없으면 `pass` 로 기본값을 둔다. 종전 호출부는 거기에
 *   `reviewed: true` 를 붙여서, 자격 없는 리뷰어의 219자 오류 문구가 «지적 0 인 PASS» 로 접혔다
 *   (실물: run-dbe7b7df · PR #25906 · codex-app-server 17초).
 *   ⇒ 판정 줄이 없으면 «리뷰 못 함»(`reviewed:false` · `failureReason=no-verdict-line`)이다 —
 *   catch 경로와 «같은 모양»이라 소비처(orchestrator·seams·renderReview·fold)가 이미 «통과 판정 아님»으로 다룬다.
 *   ⭐ 판정 줄이 «있는» 응답은 `parseReviewResult(raw)` ⊕ `reviewed:true` 그대로 — 바이트 동일.
 *   ⛔ 계약: `reviewed:false` 일 때 `verdict` 는 «의미 없는 자리값»(`pass`)이다 — catch·미주입 경로와 같다.
 *      소비처는 `reviewed` 를 «먼저» 본다(`renderReview`·`self-review-cli`·`review-adapter`·orchestrator).
 */
export function reviewedResultFromRaw(
  raw: string,
  runId: string | undefined,
  round?: number,
  pass?: { index: number; of: number },
  fullyDeliveredPaths: readonly string[] = [],
  allDiffPaths: readonly string[] = fullyDeliveredPaths,
  fullyDeliveredSources: readonly string[] = [],
): ReviewResult {
  const missingClaim = /\b(?:not|never)\s+(?:been\s+)?(?:provided|supplied|included|shown|available)\b|제공되지\s*않|제공되지\s*않아|제공되지\s*않았|제공되지\s*않은/i;
  const contradicted = fullyDeliveredPaths.find(path => raw.split(/[\r\n;,]+/).some(clause => {
    if (!missingClaim.test(clause)) return false;
    const cited: readonly string[] = clause.match(/(?:[\w.-]+\/)+[\w.-]+/g) ?? [];
    const name = path.split('/').pop()!;
    const hasPath = cited.includes(path);
    if (!hasPath && allDiffPaths.filter(candidate => candidate.split('/').pop() === name).length !== 1) return false;
    const token = hasPath ? path : name;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|[^\\w./-])(${escaped})(?![\\w./-])`).exec(clause);
    if (!match) return false;
    const end = match.index + match[0].length;
    const after = clause.slice(end).replace(/^[`'"\s]+/, '');
    if (/^(?:(?:full\s+)?(?:source|code)\b|(?:의\s*)?(?:전체\s*)?(?:소스|코드)(?:이|가|은|는)?(?:\s|$))/i.test(after) && !fullyDeliveredSources.includes(path)) return false;
    const before = clause.slice(0, end - token.length);
    return /^(?:(?:file|source|implementation)\s+)?(?:(?:is|was|were|has|had)\s+)?(?:not|never)\s+(?:been\s+)?(?:provided|supplied|included|shown|available)\b/i.test(after)
      || /^(?:의\s*)?(?:(?:파일|구현|소스|코드)(?:이|가|은|는)?\s*)?(?:(?:이|가|은|는)\s*)?제공되지\s*않/.test(after)
      || /\b(?:not|never)\s+(?:been\s+)?(?:provided|supplied|included|shown|available)\s*[:\-]\s*[`'"]?$/i.test(before);
  }));
  if (contradicted && VERDICT_LINE.test(raw)) {
    const failureReason = `review claims fully delivered diff file not provided: ${contradicted}; retry review with the diff`;
    try { debug.log('review.verdict', 'contradicted-missing-file', { path: contradicted, ...(runId !== undefined ? { runId } : {}) }); } catch { /* Observation must not prevent the review. */ }
    return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: false, failureReason };
  }
  if (VERDICT_LINE.test(raw)) {
    const parsed = parseReviewResult(raw, round);
    const line = raw.split(/\r?\n/).find(l => VERDICT_LINE.test(l));
    const result = { ...parsed, reviewed: true, ...(line ? { verdictSources: [{ line, texts: [...parsed.mustFix, ...parsed.shouldFix] }] } : {}) };
    const invalid = invalidReauthorFindingsByResult.get(parsed);
    if (invalid) invalidReauthorFindingsByResult.set(result, invalid);
    const allMustFix = allMustFixByResult.get(parsed);
    if (allMustFix) allMustFixByResult.set(result, allMustFix);
    return result;
  }
  try {
    debug.log('review.verdict', NO_VERDICT_LINE_REASON, {
      chars: raw.length,
      head: safeLogText(raw, 80),
      ...(pass ? { pass: pass.index + 1, passes: pass.of } : {}),
      // ⛔ backend 는 안 남긴다 — 이 함수는 어느 백엔드로 불렸는지 «모른다»(catch 주석 `#7495` 와 같은 이유).
      ...(runId !== undefined ? { runId } : {}),
    });
  } catch { /* Observation must not prevent the review. */ }
  return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: false, failureReason: NO_VERDICT_LINE_REASON };
}

export function observeReauthorClassification(input: ReviewInput, result: ReviewResult): void {
  const round = input.reviewContext?.round;
  if (round === undefined || round < 3) return;
  try {
    const invalidFindings = invalidReauthorFindingsByResult.get(result) ?? new Set<string>();
    const classifications = (result.reauthorClassifications ?? []).filter((entry) => !invalidFindings.has(entry.finding));
    debug.log('review.reauthor', 'shadow-classification', {
      round,
      mode: 'shadow-only',
      status: result.reviewed === false ? 'unavailable' : result.mustFix.length === 0 ? 'no-blockers' : 'observed',
      classifications,
      unclassified: (result.mustFix ?? []).filter((finding) =>
        !classifications.some((entry) => entry.finding === finding)),
      ...(input.reviewContext?.runId !== undefined ? { runId: input.reviewContext.runId } : {}),
    });
  } catch { /* Observation must not prevent the review. */ }
}
