import { functionExcerpt, partialSourceNotice } from './review-changed-functions.js';
import { UNFINISHED_MARK, WEAK_PROOF_MARK } from '../kit/review-loop/proof.js';
import { isAbsolute, resolve } from 'node:path';
import promptPolicy from '../../graphs/policies/pr-review-prompt.yaml';
import type { ReferencedFileReader } from '../self-implement/goal-file-reader.js';
import { capIntent, reviewIntentTruncationObservation } from './review-intent.js';
import { buildRound1RequirementCheckPromptSection, isRound1RequirementCheckActive } from './review-round1-requirement-check.js';

export function promptLimit(key: string): number {
  const policy = promptPolicy as Record<string, unknown>;
  const value = policy?.[key];
  if (policy?.version !== 1 || typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid pr-review-prompt.yaml policy: expected version 1 and a positive integer for ${key}`);
  }
  return value;
}

/** 리뷰 입력 — 실제 PR diff + 페이즈/PR 의도 + (선택) 수용기준·워킹메모리 선행결정. */
/** 리뷰어에게 이미지로 실려 가는 참조 — 텍스트 예산에 «안» 들어간다(`P4b`). */
export interface ReviewImage {
  label: string;
  mimeType: string;
  /** base64 — ACP `ContentBlock` 의 이미지 표현과 같은 모양. */
  data: string;
}

/** 한 리뷰가 실어 보낼 수 있는 이미지 «개수»와 «총량». ⛔ 없으면 `--context` 를 반복해
 *  전송량을 무제한 늘릴 수 있다(`#7486` 재리뷰 must-fix). 파일 «하나»의 상한(10MB)만으로는 못 막는다. */
const MAX_REVIEW_IMAGES = promptLimit('max_review_images');
const MAX_REVIEW_IMAGE_TOTAL_BYTES = promptLimit('max_review_image_total_bytes');

/**
 * 개수·총량 안에 드는 앞쪽만 남기고, ***잘라 낸 수를 «같이 돌려준다»***.
 *
 * ⛔ 종전엔 이 주석이 *"잘라 낸 사실은 관측으로 남긴다"* 라 «말만» 하고 구현이 없었다
 * (`#7486` 재리뷰 must-fix — 오늘 이 창이 반복해 만난 그 형태를 «내가» 또 만들었다).
 * 조용히 줄이면 「이미지를 보냈는데 왜 못 봤나」가 영영 안 풀린다.
 */
export function capReviewImages(images: readonly ReviewImage[]): { kept: ReviewImage[]; dropped: number } {
  const kept: ReviewImage[] = [];
  let total = 0;
  for (const image of images) {
    if (kept.length >= MAX_REVIEW_IMAGES) break;
    const bytes = Math.floor(image.data.length * 3 / 4);
    if (total + bytes > MAX_REVIEW_IMAGE_TOTAL_BYTES) break;
    total += bytes;
    kept.push(image);
  }
  return { kept, dropped: images.length - kept.length };
}

export interface ReviewerContextItem {
  optionalContextPack?: boolean;
  intentExcerpt?: boolean;
  intentTargetOnly?: string;
  /** Head-bound widened excerpt requested via REQUIREMENTS; protected from 12k context-budget truncation/omission. */
  widenedExcerpt?: boolean;
  label: string;
  body: string;
  /**
   * ⭐ 이 항목이 이미지면 여기 실린다. `body` 는 그때 «짧은 표지»만 담는다 —
   * ⛔ base64 를 `body` 에 넣으면 텍스트 예산(12,000자)을 통째로 먹고, 그러고도
   * 모델은 그것을 «이미지로 못 본다**. 실제 픽셀은 `ContentBlock` 으로 따로 간다.
   */
  image?: { mimeType: string; data: string };
}

/** Human-supplied material to assess alongside, but never merged into, review intent or evidence. */
/** Reviewer-context 관측은 원장에 shown/total·절단·항목 구성을 함께 남겨, 절단 없음(false)과 미제공(undefined)을 구분한다. */
export interface ReviewerContextBudget {
  text: string;
  itemCount: number;
  shownChars: number;
  totalChars: number;
  truncated: boolean;
  fullyIncludedItems: number;
  truncatedItems: number;
  omittedItems: number;
}

export interface ReviewInput {
  /** Delta rounds may split within a file. Full single-file reviews retain lane escalation. */
  deltaReview?: boolean;
  requireFullDiff?: boolean;
  intentExcerptTargets?: string;
  inputCapBytes?: number;
  prDiff: string;
  phaseIntent: string;
  /** Explicit PR scope boundary and evidence-closed findings, kept separate from intent and evidence provenance. */
  reviewScopeContract?: string;
  acceptance?: string;
  workingMemory?: string;
  /** Separate human-provided review context; preserve caller order and do not append to phaseIntent. */
  reviewerContext?: ReviewerContextItem[];
  /** Files the caller already opened at the pinned PR head while building reviewer context. */
  referencedFilesAlreadyOpened?: number;
  /** Optional observation join keys for the reviewer-context budget; runId alone is shared by child spaces. */
  reviewContext?: { runId?: string; round?: number };
  /** ⭐ diff 가 **무엇인지** 리뷰어에게 알린다(S2·2026-07-30). 규칙 (7) SCOPE CREEP 은
   *  *"의도를 넘어선 변경"* 을 보는데, 증거에 **이미 base 에 머지된 남의 작업**이 섞여 있으면
   *  그 판정이 통째로 틀린다(#5914 실사례: 표시 49 files vs 저작 6 files).
   *  ⛔ `phaseIntent` 에 섞지 마라 — 의도 채널과 증거 채널은 다른 것이다. */
  evidenceNote?: string;
  /** REVIEW-SEES-CHECK-RECEIPT: what the landing gate already ran on this head. */
  checkReceipt?: string;
  /** REVIEW-ASKS-AGAIN-WITH-WHOLE-FILES: context files outside the diff that no budget may cut. */
  wholeFiles?: readonly string[];
  /** REVIEW-GETS-NEW-TESTS: context files that are tests or scenes this PR brings. */
  newTests?: readonly string[];
  /** Repository-bounded reader injected by the caller. It rejects lexical and symlink escapes. */
  readReferencedFile?: ReferencedFileReader;
}

/**
 * 리뷰 프롬프트 diff 예산(기본 64000·ELANOUS_PR_REVIEW_DIFF_CHARS override·최소 2000).
 * 모델 한계가 아닌 리뷰 예산이다. 기본 리뷰 모델 gpt-5.6-sol의 1,000,000 토큰 contextWindow를 기준으로
 * 64,000자(약 16K 토큰)는 분할 리뷰 도입을 전제로 한 조각별 고정 예산이다.
 */
export function reviewDiffCharLimit(): number {
  const n = Number(process.env.ELANOUS_PR_REVIEW_DIFF_CHARS);
  return Number.isFinite(n) && n >= 2000 ? n : 64_000;
}

/** ★ diff 를 파일 단위(`diff --git` 경계)로 분할. 각 청크=그 파일 전체 diff(헤더 포함). 첫 파일 전
 *  프리앰블(있으면)은 자체 청크. 순수. `git diff`/`gh pr diff` 표준 형식 가정(없으면 통째 1청크). */
export function splitDiffByFile(prDiff: string): string[] {
  return prDiff.split(/(?=^diff --git )/m).filter((p) => p.length > 0);
}

/** 실제 변경 파일 수(diff --git 헤더 청크만·프리앰블 제외). 순수. */
function countDiffFiles(chunks: readonly string[]): number {
  return chunks.filter((c) => /^diff --git /.test(c)).length;
}

const OMIT_MARKER_RESERVE = 44; // "\n... [N chars omitted mid-file] ...\n" 여유

/** ★ 한 파일 diff 를 예산 내로 — 초과 시 head + tail(중간 생략). ★출력 길이 ≤ budget 보장(marker 예약).
 *  후반 hunk 도 tail 로 보여 correctness/미배선 검증 가능(head-only 절단의 맹점 해소). 순수. */
export function budgetFileDiff(fileDiff: string, budget: number): string {
  if (fileDiff.length <= budget) return fileDiff;
  const half = Math.floor((budget - OMIT_MARKER_RESERVE) / 2);
  if (half < 20) return fileDiff.slice(0, Math.max(0, budget - 12)) + '\n...[cut]'; // 과소예산 — head 만.
  let head = fileDiff.slice(0, half);
  const hnl = head.lastIndexOf('\n');
  if (hnl > half * 0.5) head = head.slice(0, hnl);           // head 는 줄 끝까지
  let tail = fileDiff.slice(-half);
  const tnl = tail.indexOf('\n');
  if (tnl >= 0 && tnl < half * 0.5) tail = tail.slice(tnl + 1); // tail 은 줄 처음부터
  const omitted = fileDiff.length - head.length - tail.length;
  return `${head}\n... [${omitted} chars omitted mid-file] ...\n${tail}`;
}

/**
 * ★ 분할 리뷰 «패스 상한». 기본 6 · `ELANOUS_PR_REVIEW_MAX_PASSES` override · 최소 1.
 *
 * ⛔ 왜 상한이 있나 — 한 패스 = LLM 호출 «한 번»이다. 상한이 없으면 초대형 PR 하나가
 *   리뷰 비용을 무제한으로 끌어올린다. ⛔ 그러나 상한에 걸리면 «조용히 덜 보지» 않는다 —
 *   `ReviewChunkPlan.droppedByCap` 으로 «값»이 되고, `coversAll=false` 가 되어
 *   병합 게이트(`review-diff-truncated`)가 여전히 «옳게» 막는다.
 * ⚠️ 이웃 `reviewDiffCharLimit()` 과 같은 관용구(env)로 둔다 — 이 모듈은 user-config 에
 *   결합하지 않는 substrate 다(파일 머리말의 「LLM 무결합」과 같은 이유).
 */
export function reviewMaxPasses(): number {
  const n = Number(process.env.ELANOUS_PR_REVIEW_MAX_PASSES);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 6;
}

/** 분할 리뷰 계획 — 「몇 번에 나눠 보나」와 「그래도 못 본 것이 있나」를 «둘 다» 값으로 낸다. */
export interface ReviewChunkPlan {
  /** 각 패스에 실릴 diff 텍스트. 각각 길이 ≤ limit. */
  passes: string[];
  /** ⭐ 모든 변경 파일의 diff 를 «온전히» 실었나. 이것이 `diffTruncated` 의 반대말이다. */
  coversAll: boolean;
  totalChars: number;
  /** 실제로 리뷰어에게 실린 총 문자 수(패스 합). */
  coveredChars: number;
  files: number;
  /** 어느 패스에도 «전혀» 안 실린 파일 수. */
  omittedFiles: number;
  /** 한 파일이 예산보다 커서 그 파일만 head/tail 절단된 수. */
  oversizedFiles: number;
  /** ⛔ 패스 상한 때문에 «버린» 패스 수. 침묵 금지 — 0 이 아니면 coversAll=false 다. */
  droppedByCap: number;
}

/**
 * ★ diff 를 «파일 경계»로 갈라 각 패스가 예산 안에 들어가도록 묶는다. 순수.
 *
 * ⭐ `budgetedDiff` 와 «다른 물음»에 답한다:
 *    `budgetedDiff`   — "한 번에 보낼 건데 뭘 «버릴까»"   ⇒ 반드시 절단이 생긴다
 *    `planReviewChunks` — "몇 번에 나눠 보내면 «다 볼까»" ⇒ 대개 절단이 «안» 생긴다
 * ⛔ 그래서 이 함수는 상한을 «회피»하지 않는다 — 조각마다 상한을 «지킨다».
 */
export function planReviewChunks(
  prDiff: string,
  limit = reviewDiffCharLimit(),
  maxPasses = reviewMaxPasses(),
): ReviewChunkPlan {
  const chunks = splitDiffByFile(prDiff);
  const fileCount = countDiffFiles(chunks);
  const base = {
    totalChars: prDiff.length,
    files: fileCount,
  };
  if (prDiff.length === 0) {
    return { ...base, passes: [], coversAll: true, coveredChars: 0, omittedFiles: 0, oversizedFiles: 0, droppedByCap: 0 };
  }
  // 파일 하나가 예산보다 크면 그 파일만 head/tail 절단한다 — 그래도 「전부 봤다」는 아니다.
  let oversizedFiles = 0;
  const sized = chunks.map((chunk) => {
    if (chunk.length <= limit) return chunk;
    if (/^diff --git /.test(chunk)) oversizedFiles += 1;
    return budgetFileDiff(chunk, limit);
  });
  // 그리디 패킹 — 순서를 보존한다(리뷰어가 파일 순서로 맥락을 잡는다).
  const passes: string[] = [];
  let current = '';
  for (const chunk of sized) {
    if (current.length > 0 && current.length + chunk.length > limit) {
      passes.push(current);
      current = '';
    }
    current += chunk;
  }
  if (current.length > 0) passes.push(current);

  const droppedPasses = Math.max(0, passes.length - maxPasses);
  const kept = droppedPasses > 0 ? passes.slice(0, maxPasses) : passes;
  const coveredChars = kept.reduce((sum, pass) => sum + pass.length, 0);
  const shownFiles = countDiffFiles(splitDiffByFile(kept.join('')));
  return {
    ...base,
    passes: kept,
    coversAll: droppedPasses === 0 && oversizedFiles === 0 && shownFiles === fileCount,
    coveredChars,
    omittedFiles: fileCount - shownFiles,
    oversizedFiles,
    droppedByCap: droppedPasses,
  };
}

/** Shared diff-budget accounting. `shownChars` is exactly the text passed to the reviewer. */
export interface DiffBudgetResult {
  text: string;
  truncated: boolean;
  files: number;
  shownChars: number;
  totalChars: number;
  omittedFiles: number;
}

/** ★ 파일별 예산 head/tail 절단 — 초대형 PR 도 변경 파일들의 앞/뒤가 보이게. ★출력 길이 ≤ limit 하드 보장.
 *  파일이 너무 많아 파일당 최소예산도 못 주면 앞쪽 N개만 보이고 나머지 수를 고지. 순수. files=실제 변경 파일 수. */
export function budgetedDiff(prDiff: string, limit = reviewDiffCharLimit()): DiffBudgetResult {
  const chunks = splitDiffByFile(prDiff);
  const fileCount = countDiffFiles(chunks);
  // ⭐ omittedFiles 는 **최종 렌더 결과** 기준이다 — 선택 여부가 아니라 실제로 출력에 남은 파일을 센다.
  //   limit<=0(또는 하드 캡)로 최종 텍스트가 비면 그 파일은 헤더도 안 남아 완전 누락으로 집계된다.
  //   이게 없으면 text='' 인데 omittedFiles=0 이 되어 프롬프트가 "EVERY changed file"이라 거짓말한다.
  const countOmitted = (text: string): number => fileCount - countDiffFiles(splitDiffByFile(text));
  const result = (text: string): DiffBudgetResult => ({
    text,
    truncated: text.length < prDiff.length,
    files: fileCount,
    shownChars: text.length,
    totalChars: prDiff.length,
    omittedFiles: countOmitted(text),
  });
  if (prDiff.length <= limit) return result(prDiff);
  if (chunks.length <= 1) return result(budgetFileDiff(prDiff, limit).slice(0, Math.max(0, limit)));
  const MIN_PER_FILE = promptLimit('min_per_file');
  let shown = chunks;
  if (chunks.length * MIN_PER_FILE > limit) {
    const maxFiles = Math.max(1, Math.floor(limit / MIN_PER_FILE));
    shown = chunks.slice(0, maxFiles);
  }
  const droppedByCount = fileCount - countDiffFiles(shown);
  const noteReserve = droppedByCount > 0 ? 90 : 0;
  const perFile = Math.max(120, Math.floor((limit - noteReserve - shown.length) / shown.length));
  const parts = shown.map((f) => budgetFileDiff(f, perFile));
  if (droppedByCount > 0) parts.push(`... [${droppedByCount} more changed file(s) omitted — diff too large for review budget] ...`);
  // ★ 하드 캡(안전망) — 예산 배분이 근사라 최종 길이를 limit 로 명시 절단(예산 절대 보장).
  return result(parts.join('\n').slice(0, Math.max(0, limit)));
}

/** 절단 고지용 실제 시청률. 절단 분기에서는 반올림으로 100%가 되는 거짓 표시를 금지한다. */
export function diffShownPercent(shownChars: number, totalChars: number): number {
  return Math.min(99, Math.floor((shownChars / totalChars) * 100));
}

/** ★ PR diff 섹션(파일별 예산 head/tail·절단 명시·순수). 한도 이내=전체·초과=모든 파일 head+tail(중간 생략). */
/**
 * ⭐절단 고지의 **규율 항목** — 단일 출처(2026-07-27).
 *
 * ⚠️ 이 문장들이 `diffSection` 안에 인라인돼 있어, #5517 이 문구를 강화했을 때 그것을 단언하던 테스트가
 * **조용히 stale** 이 됐다(`Do NOT flag` 를 계속 기대).
 *
 * ⭐ 한 덩어리 문자열이 아니라 **항목 맵**인 이유: 테스트가 `contains(합친 문자열)` 만 보면 상수를
 * 빈 값으로 바꿔도 통과한다 — *"규율이 빠지면 깨진다"* 가 성립하지 않는다. 항목으로 두면
 * **삭제는 개수로, 빈 값은 길이로** 잡히고 **문구 다듬기는 통과**한다(출처가 하나이므로).
 */
export const DIFF_TRUNCATION_RULES = {
  /** ①부재를 단정하지 마라 */
  noAbsenceClaim:
    'Do NOT conclude anything is missing, absent, unwired, untested, or not implemented merely because you cannot see it here.',
  /** ②못 본 것은 SHOULD-FIX 로 */
  unseenToShouldFix:
    'Put claims that require unseen code in SHOULD-FIX as unverified (could not see);',
  /** ③MUST-FIX 는 보이는 증거에만 */
  mustFixNeedsEvidence:
    'raise MUST-FIX only for findings with concrete visible evidence.',
} as const;

/** 렌더용 합본 — 항목 순서대로 이어 붙인다. ⚠️내부 전용(파일 밖 소비자 없음) — 테스트도 **항목 맵**을
 *  본다(합본만 보면 비워도 통과하는 항등식이 된다). 소비자가 생기면 그때 export 한다. */
const DIFF_TRUNCATION_DISCIPLINE = Object.values(DIFF_TRUNCATION_RULES).join(' ');

export function diffSection(
  prDiff: string,
  limit = reviewDiffCharLimit(),
  budget: DiffBudgetResult = budgetedDiff(prDiff, limit),
): string[] {
  const { text, truncated, files, shownChars, totalChars, omittedFiles } = budget;
  if (!truncated) return ['## PR diff', text];
  const shownPercent = diffShownPercent(shownChars, totalChars);
  const representation = omittedFiles === 0
    ? 'EVERY changed file is represented above.'
    : `${omittedFiles} changed file(s) are entirely omitted from this review.`;
  return [
    `## PR diff (budget-truncated: ${shownChars}/${totalChars} chars shown, ${shownPercent}%, over ${files} files; per-file HEAD+TAIL shown, middles omitted${omittedFiles > 0 ? `; ${omittedFiles} files entirely omitted` : ''})`,
    text,
    '',
    `[NOTE] You did not receive the full diff. Long files show HEAD + TAIL with the middle omitted ("... N chars omitted mid-file ..."). ${representation} ${DIFF_TRUNCATION_DISCIPLINE}`,
  ];
}

/** post-PR 리뷰 프롬프트 — critic(read-only) 계약. diff scope-guard 가 아니라 산출물 correctness/설계 검증.
 *  첫 줄 VERDICT 고정(결정론 파싱)·이후 MUST-FIX/SHOULD-FIX 섹션. */
function referencedRepositoryPaths(prDiff: string): string[] {
  const changed = splitDiffByFile(prDiff).flatMap(chunk =>
    reviewerContextDiffPath(chunk, 'b') ?? /^diff --git a\/.+? b\/(.+)$/m.exec(chunk)?.[1] ?? []);
  const mentioned = [...prDiff.matchAll(/(?<![\w/])(?:src|test|docs|scripts)\/[\w.@/-]+/g)].map((match) => match[0]!);
  return [...new Set([...changed, ...mentioned])];
}

const REVIEWER_CONTEXT_MAX_CHARS = promptLimit('reviewer_context_max_chars');
const REVIEWER_CONTEXT_DELTA_MAX_CHARS = promptLimit('reviewer_context_delta_max_chars');

/** REVIEW-DELTA-SHOWS-CITED-FILES: how many characters of files outside the delta diff a delta review may carry. These are the files the
 *  earlier findings cite. Cut to the notes budget, the reviewer could not see whether a finding was fixed and repeated it. It never takes
 *  more than half of what the diff and its own files leave of the reviewer's input cap, so it cannot make an input too large. */
export function deltaContextMaxChars(items: readonly ReviewerContextItem[], paths: ReadonlySet<string>, prDiff: string, inputCapBytes: number | undefined): number {
  if (inputCapBytes === undefined) return REVIEWER_CONTEXT_DELTA_MAX_CHARS;
  const other = items.filter(item => !item.image && !contextMatchesDiffPath(item.label, paths)).map(item => item.body).join('');
  const own = items.filter(item => !item.image && contextMatchesDiffPath(item.label, paths));
  const used = Buffer.byteLength(prDiff) + own.reduce((sum, item) => sum + Buffer.byteLength(item.body), 0);
  const bytesPerChar = other.length ? Buffer.byteLength(other) / other.length : 1;
  const room = Math.floor((inputCapBytes - used) / 2 / bytesPerChar);
  return Math.max(REVIEWER_CONTEXT_MAX_CHARS, Math.min(REVIEWER_CONTEXT_DELTA_MAX_CHARS, room));
}

/** Decode either side of a diff header, including Git's quoted UTF-8 octal paths. */
export function reviewerContextDiffPath(chunk: string, side: 'a' | 'b' = 'a'): string | undefined {
  const header = /^diff --git ("(?:\\.|[^"\\])*"|a\/[^ \n]+) ("(?:\\.|[^"\\])*"|b\/[^ \n]+)(?:\r?\n|$)/.exec(chunk);
  if (!header) return undefined;
  const token = header[side === 'a' ? 1 : 2]!;
  if (!token.startsWith('"')) return token.slice(2);
  const bytes: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const body = token.slice(1, -1);
  for (let i = 0; i < body.length; i += 1) {
    // Decode by code point so astral characters (emoji) keep both surrogate halves.
    const codePoint = body.codePointAt(i)!;
    const char = String.fromCodePoint(codePoint);
    if (char !== '\\') { bytes.push(...Buffer.from(char, 'utf8')); if (codePoint > 0xffff) i += 1; continue; }
    const octal = body.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(octal)) { bytes.push(parseInt(octal, 8)); i += 3; continue; }
    const next = body[++i]!;
    if (escapes[next] !== undefined) bytes.push(escapes[next]);
    else bytes.push(...Buffer.from(next, 'utf8'));
  }
  const path = Buffer.from(bytes).toString('utf8');
  return path.startsWith(`${side}/`) ? path.slice(2) : undefined;
}

/** Both sides of every file header of a diff. */
export function diffPaths(diff: string): string[] {
  return splitDiffByFile(diff).flatMap(chunk => (['a', 'b'] as const).flatMap(side => reviewerContextDiffPath(chunk, side) ?? []));
}

/** Bound each ordered human-supplied item independently so an early large item cannot evict later context. */
function budgetReviewerContextWithParts(
  items: readonly ReviewerContextItem[],
  maxChars: number,
  prDiff?: string,
): { budget: ReviewerContextBudget; partsByItem: (string | undefined)[] } {
  const fullText = items.map((item) => `### ${item.label}\n${item.body}`).join('\n\n');
  if (items.length === 0) {
    return { budget: { text: '', itemCount: 0, shownChars: 0, totalChars: 0, truncated: false, fullyIncludedItems: 0, truncatedItems: 0, omittedItems: 0 }, partsByItem: [] };
  }
  const separatorChars = (items.length - 1) * 2;
  const itemBudget = Math.max(0, Math.floor((maxChars - separatorChars) / items.length));
  const renderItem = (item: ReviewerContextItem, budget: number): string | undefined => {
    const header = `### ${item.label}\n`;
    const fullItem = `${header}${item.body}`;
    if (fullItem.length <= budget) return fullItem;
    if (prDiff && !item.image && budget > header.length + partialSourceNotice.length) {
      const chunk = splitDiffByFile(prDiff).find(chunk => {
        const path = reviewerContextDiffPath(chunk, 'b');
        return path && contextMatchesDiffPath(item.label, new Set([path]));
      });
      const prefix = `${header}[${partialSourceNotice}]\n`;
      const excerpt = chunk && functionExcerpt(item.label, item.body, chunk, budget - prefix.length);
      if (excerpt) return prefix + excerpt;
    }
    const markerFor = (omitted: number) => `\n... [${omitted} chars omitted from reviewer context item] ...`;
    let marker = markerFor(item.body.length);
    if (header.length + marker.length > budget) return undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const bodyChars = Math.max(0, budget - header.length - marker.length);
      const nextMarker = markerFor(item.body.length - bodyChars);
      if (nextMarker === marker) break;
      marker = nextMarker;
    }
    const bodyChars = Math.max(0, budget - header.length - marker.length);
    const headChars = Math.floor(bodyChars / 2);
    const tailChars = bodyChars - headChars;
    const omitted = item.body.length - bodyChars;
    marker = markerFor(omitted);
    if (header.length + bodyChars + marker.length > budget) return undefined;
    return `${header}${item.body.slice(0, headChars)}${marker}${tailChars > 0 ? item.body.slice(-tailChars) : ''}`;
  };
  const initialParts = items.map((item) => renderItem(item, itemBudget));
  const initialOmittedItems = initialParts.filter((part) => part === undefined).length;
  const leftover = initialOmittedItems * itemBudget;
  const includedItems = items.length - initialOmittedItems;
  const recoveredItemBudget = includedItems === 0
    ? Math.max(0, maxChars - separatorChars)
    : itemBudget + Math.floor(leftover / includedItems);
  const recoveredParts = initialParts.map((part, index) => part === undefined ? undefined : renderItem(items[index], recoveredItemBudget)!);
  const selected = recoveredParts.map((part) => part !== undefined);
  let shownChars = recoveredParts.filter((part): part is string => part !== undefined).join('\n\n').length;
  let selectedItems = includedItems;
  const refill = initialParts.map((part, index) => part === undefined ? renderItem(items[index], recoveredItemBudget) : undefined);
  for (let index = 0; index < refill.length; index += 1) {
    if (selected[index] || refill[index] === undefined) continue;
    const addedSeparatorChars = selectedItems === 0 ? 0 : 2;
    if (shownChars + addedSeparatorChars + refill[index]!.length > maxChars) continue;
    selected[index] = true;
    selectedItems += 1;
    shownChars += addedSeparatorChars + refill[index]!.length;
  }
  const partsByItem = recoveredParts.map((part, index) => selected[index] ? part ?? refill[index] : undefined);
  const parts = partsByItem.filter((part): part is string => part !== undefined);
  const fullyIncludedItems = partsByItem.filter((part, index) => part === `### ${items[index].label}\n${items[index].body}`).length;
  const truncatedItems = parts.length - fullyIncludedItems;
  const omittedItems = items.length - parts.length;
  const text = parts.join('\n\n');
  return {
    budget: {
      text,
      itemCount: items.length,
      shownChars: text.length,
      totalChars: fullText.length,
      truncated: text.length < fullText.length,
      fullyIncludedItems,
      truncatedItems,
      omittedItems,
    },
    partsByItem,
  };
}

export function contextMatchesDiffPath(label: string, paths: ReadonlySet<string>): boolean {
  return paths.has(label.replace(/^\.\//, ''))
    || (isAbsolute(label) && [...paths].some(path => resolve(path) === resolve(label)));
}

export function budgetContextWithDiffFiles(
  items: readonly ReviewerContextItem[],
  paths: ReadonlySet<string>,
  maxOtherChars = REVIEWER_CONTEXT_MAX_CHARS,
  prDiff?: string,
) {
  const protectedIndices = items.flatMap((item, index) => !item.image && (item.intentExcerpt || item.widenedExcerpt || contextMatchesDiffPath(item.label, paths)) ? [index] : []);
  if (!protectedIndices.length) return budgetReviewerContextWithParts(items, maxOtherChars, prDiff);
  const protectedSet = new Set(protectedIndices);
  const otherIndices = items.flatMap((_, index) => protectedSet.has(index) ? [] : [index]);
  const other = budgetReviewerContextWithParts(otherIndices.map(index => items[index]!), maxOtherChars, prDiff);
  const partsByItem: (string | undefined)[] = items.map((item, index) => protectedSet.has(index) ? `### ${item.label}\n${item.body}` : undefined);
  otherIndices.forEach((index, position) => { partsByItem[index] = other.partsByItem[position]; });
  const parts = partsByItem.filter((part): part is string => part !== undefined);
  const fullyIncludedItems = partsByItem.filter((part, index) => part === `### ${items[index]!.label}\n${items[index]!.body}`).length;
  const text = parts.join('\n\n');
  const totalChars = items.map(item => `### ${item.label}\n${item.body}`).join('\n\n').length;
  return { partsByItem, budget: { text, itemCount: items.length, shownChars: text.length, totalChars,
    truncated: text.length < totalChars, fullyIncludedItems, truncatedItems: parts.length - fullyIncludedItems, omittedItems: items.length - parts.length } };
}

export function budgetReviewerContext(
  items: readonly ReviewerContextItem[] = [],
  maxChars = REVIEWER_CONTEXT_MAX_CHARS,
): ReviewerContextBudget {
  return budgetContextWithDiffFiles(items, new Set(), maxChars).budget;
}

function reviewerContextSection(
  items: readonly ReviewerContextItem[] | undefined,
  budget = items?.length ? budgetReviewerContext(items) : undefined,
): string[] {
  if (!items?.length || !budget) return [];
  const itemStatus = `${budget.fullyIncludedItems} fully included, ${budget.truncatedItems} truncated, ${budget.omittedItems} omitted`;
  const heading = budget.truncated
    ? `## Reviewer-provided context (budget-truncated: ${budget.shownChars}/${budget.totalChars} chars shown, ${diffShownPercent(budget.shownChars, budget.totalChars)}%; ${itemStatus})`
    : `## Reviewer-provided context (${itemStatus})`;
  return ['', ...(budget.truncated ? [
    '[NOTE] Reviewer context is incomplete because it exceeded the context budget. Do not infer that a file or implementation is missing from this excerpt. Mark claims requiring unseen context as unverified and request the missing file or line range in the REQUIREMENTS section. Only raise blockers supported by visible evidence.',
  ] : []), heading, budget.text];
}

const REFERENCED_CONTEXT_MAX_FILES = promptLimit('referenced_context_max_files');
const REFERENCED_CONTEXT_MAX_CHARS_PER_FILE = promptLimit('referenced_context_max_chars_per_file');
const REFERENCED_CONTEXT_MAX_CHARS = promptLimit('referenced_context_max_chars');

export function excerptExpandPolicy(): { maxRetries: number; contextLines: number; maxRanges: number } {
  return {
    maxRetries: promptLimit('excerpt_expand_max_retries'),
    contextLines: promptLimit('excerpt_expand_context_lines'),
    maxRanges: promptLimit('excerpt_expand_max_ranges'),
  };
}

/** Read only a bounded, deterministic supplement when diff budgeting omitted context. */
export function readTruncatedDiffContext(input: ReviewInput, budget: DiffBudgetResult): { text: string; count: number; paths: string[] } {
  if (!budget.truncated || !input.readReferencedFile) return { text: '', count: 0, paths: [] };
  const paths = referencedRepositoryPaths(input.prDiff);
  const parts: string[] = [];
  const readPaths: string[] = [];
  let count = 0;
  let chars = 0;
  for (const path of paths.slice(0, REFERENCED_CONTEXT_MAX_FILES)) {
    const result = input.readReferencedFile(path);
    if (result.kind !== 'ok') continue;
    count += 1; // Successful reads include a file that could not fit in the prompt.
    readPaths.push(path);
    const remaining = REFERENCED_CONTEXT_MAX_CHARS - chars - (parts.length ? 2 : 0);
    const header = `### ${path}\n`;
    const limit = Math.min(REFERENCED_CONTEXT_MAX_CHARS_PER_FILE, remaining - header.length);
    let contents = result.contents;
    if (contents.length > limit) {
      const notice = `[${partialSourceNotice}]\n`;
      if (limit <= notice.length) break;
      const diff = splitDiffByFile(input.prDiff).find(chunk => reviewerContextDiffPath(chunk, 'b') === path);
      const available = limit - notice.length;
      const excerpt = diff && functionExcerpt(path, contents, diff, available);
      if (excerpt) {
        contents = notice + excerpt;
      } else {
        const marker = (n: number) => `\n... [${n} chars omitted from referenced file] ...`;
        const take = available - marker(contents.length).length;
        if (take <= 0) break;
        contents = notice + contents.slice(0, take) + marker(contents.length - take);
      }
    }
    chars += header.length + contents.length + (parts.length ? 2 : 0);
    parts.push(header + contents);
  }
  const omitted = paths.length - parts.length;
  if (omitted > 0 && chars < REFERENCED_CONTEXT_MAX_CHARS) {
    parts.push(`... [${omitted} referenced file(s) not included within context budget] ...`);
  }
  return { text: parts.join('\n\n').slice(0, REFERENCED_CONTEXT_MAX_CHARS), count, paths: readPaths };
}

/** SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x «평소에는 체크만 · 일반 리뷰만»): the security-only judgment (review loop scope
 *  security-4 · its context = judge-standards security4.review_request.context) starts with this marker. Every other review is a
 *  general (core/edge) review: the security-4 audit runs only post-land, in the security-review.yaml window. */
export const SECURITY_ONLY_REVIEW_MARKER = '보안 전용 판정';
/** REVIEW-BLOCKS-ONLY-REAL-HARM: which blocking rule a saved verdict was asked under (`blockRule` in its row; absent = the older, wider rule). */
export const REVIEW_BLOCK_RULE = 'real-harm';
export const isSecurityOnlyReview = (input: Pick<ReviewInput, 'reviewerContext'>): boolean =>
  (input.reviewerContext ?? []).some(c => c.body.trimStart().startsWith(SECURITY_ONLY_REVIEW_MARKER));

export function buildReviewPrompt(
  input: ReviewInput,
  budget: DiffBudgetResult = budgetedDiff(input.prDiff),
  referencedContext = '',
  reviewerContextBudget = input.reviewerContext?.length
    ? budgetContextWithDiffFiles(input.reviewerContext, new Set(), REVIEWER_CONTEXT_MAX_CHARS, input.prDiff).budget : undefined,
): string {
  const securityOnly = isSecurityOnlyReview(input);
  const phaseIntent = capIntent(input.phaseIntent);
  const intentTruncation = reviewIntentTruncationObservation(input.phaseIntent);
  const phaseIntentHeading = intentTruncation.intentTruncated
    ? `## Phase intent (budget-truncated: ${phaseIntent.length}/${intentTruncation.intentTotalChars} chars shown, ${diffShownPercent(phaseIntent.length, intentTruncation.intentTotalChars!)}%)`
    : '## Phase intent';

  return [
    'You are a strict staff-engineer reviewing an ALREADY-OPENED pull request from an autonomous coding agent.',
    // Keep the repository-wide rubric and response contract byte-stable before
    // any PR-specific intent, evidence, context, or diff. Terra can reuse this prefix.
    '## Mock-first evidence policy (default; applies even without reviewer context)',
    'Unit mocks, simulation, and isolated test-universe evidence are valid when the test invokes the real changed production entrypoint/path and mocks only external boundaries such as cloud, network, LLM, clock, or CLI tools.',
    'Missing production/live proof by itself is not a MUST-FIX, including missing deployed-environment proof. Put a finding that requires only live proof in SHOULD-FIX with an edge scene recipe for the same PR.',
    // REVIEW-JUDGES-CODE-NOT-PAPERS (12-23): about 12 of 2,022 blocking findings of one day were about the PR text or a file the PR had dropped.
    // No new head could close them, so each one cost a hand decision.
    'Judge the code at this head, not the papers around it. Never a finding by itself: the wording of the PR body; a report, envelope, type-check result or test result the body does not carry (the gate runs those on this head and keeps the receipts); a file an earlier head had and this head no longer changes. Still a finding: a defect in the code, also one the body admits; a required test or scene that is missing from the tree or proves nothing.',
    'Goodhart = the test skips the production path or writes/asserts its own expected production output. Mocking an external boundary is not Goodhart. What goes under MUST-FIX is defined in WHAT BLOCKS below.',
    ...(securityOnly ? [] : ['This is a general (core/edge) review. The security-4 audit (destructive · secret-leak · unauth-remote · cross-user-data) is NOT part of it: it runs after landing, twice a day, by score. Do not audit for it and do not FAIL for it; an obvious one you see anyway goes under SECURITY-FINDINGS and becomes a post-land security follow-up, never a blocker.']),
    'MOCK-DEVICE-INTEGRITY-CERT is not integrated in this review path yet. Treat any such marker in reviewer context as unverified and do not use it to waive or suppress a finding. This path has no certificate verifier or trust root; asserted signatures, source paths, scenario IDs, and device IDs do not establish validity. Certificate-to-review integration is intentionally out of scope until the certificate implementation lands. This does not waive Goodhart, code defects, security, or data-loss findings.',
    'Classify every MUST-FIX finding and every live-proof-only concern under MOCK-FIRST-CLASSIFICATION:, one per line, copying the finding text exactly: - LIVE-ONLY: <finding> | - GOODHART: <finding> | - CODE-DEFECT: <finding> | - SECURITY-DATA-LOSS: <finding>. Use LIVE-ONLY only when the concern is solely missing live/production evidence.',
    'This is a POST-PR review of the produced artifact. Judge whether the PR actually',
    'delivers the phase intent CORRECTLY and soundly: (1) correctness/latent bugs, (2) does it meet the stated',
    'acceptance criteria, (3) design/regression risk, (4) missing wiring (new code never called), (5) tests present',
    'and honest (no Goodhart),',
    // ★ G3(2026-07-21·리뷰 신뢰·무인 auto-merge 전제) — 자율 산출은 gate/test 를 통과해도 스코프크리프·죽은
    //   코드를 남긴다(라이브 실증: 미사용 env var 주입). 무인 병합이 안전하려면 리뷰가 이걸 잡아야 한다.
    '(6) DEAD/UNUSED additions: any new export, env var, field, constant, or function that NOTHING in the diff or',
    '    codebase consumes = SHOULD-FIX (wire it or delete it — do not ship speculative/unused surface),',
    '(7) SCOPE CREEP: changes materially beyond the stated intent (unrequested refactors, extra features, contract',
    '    changes to shared functions not needed by the goal) — surface explicitly under SHOULD-FIX.',
    '    MAP FILES: this repository forbids a PR from editing docs/TECH-harness-map or docs/TECH-harness-execution-anatomy itself (CLAUDE.md).',
    '    A «지도 갱신 메모» line in the PR body fulfils a requested map update; the missing map diff is never a finding.',
    '(8) TEST SIDE EFFECTS: when test files change alongside non-test repository files, determine whether those files are',
    '    intended output or test side effects: check literal repository paths in tests, injected stubs for functions that write them,',
    '    and whether those path files changed in the same diff. A path the phase intent names as "이 런의 골 문서" is excluded from this',
    '    test-side-effect/source suspicion only; still review that goal document\'s content for scope and correctness. If you cannot determine this, do not PASS; report the concern.',
    '(9) UNKNOWN-DEFAULT OUTPUT ASSERTION: report only when a newly optional parameter can be omitted by a caller that does not',
    '    know its value, omission forces one-sided default, and that assumed value is presented as fact in external output. Label every',
    '    such finding "UNKNOWN-DEFAULT OUTPUT ASSERTION" and require the code to preserve unknown, require the value, or answer only',
    '    for callers that know it. Do not report ordinary defaults or values that remain internal and are never surfaced in output.',
    '(10) GOODHART PASSING PROOF: apply only when you identify Goodhart — not for ordinary must-fix findings.',
    '    On that same finding line, state what would pass: one concrete observation and where to see it. Examples:',
    '    run the real entrypoint and assert runtime output this change did not author; force the call site to fail',
    '    and check that the error names that site; use values the real caller produces instead of synthetic input.',
    // 12-23: #48320 passed review with all three wrong. Its rule was switched off in the older tests, one error held a whole line, and only a
    // person could end it.
    '(11) STOPS: for every stop, hold, park, block or refusal this change adds or widens, answer three questions. (a) Does the change switch its own',
    '    new rule off in an existing test (a flag, an injected stub, a raised limit) instead of showing that test under the rule? (b) Does the stop reach past the one job that',
    '    met the error, to a line, a loop, a seat, a host or every job? (c) When its cause is gone, does it stay until a person ends it?',
    '    MUST-FIX is a «yes» to (b) or (c) when, in ordinary use, work that did not meet the error is held back or stays held: name the stop, its file and line, and which question.',
    '    It is not one when continuing would spoil the other jobs too and the change says so. Exempt from (b) and (c): a stop that protects a secret,',
    '    a permission, an irreversible deletion, money or a customer release may wait for a person. A command that refuses bad input, writes nothing',
    '    and says so to its caller is not a stop.',
    // The CEO, 12-23 22:22: «I dislike "off by default". Run the edge scenarios in the simulation, then let it work for real at once.»
    '(12) SHIPPED OFF: a feature this change adds or keeps switched off (enabled false, live 0, a count of 0 that means none, shadow mode, one trial host) is a SHOULD-FIX that says «turn it on»:',
    '    name the value, its file and line, and the edge scene that must be green first (or that none exists). Say nothing when it is off for a money cap, a secret,',
    '    a permission, an irreversible deletion or real customer input and the change says why and what turns it on; nor for a threshold, a limit or a switch that turns a safeguard off.',
    // The CEO, 12-23 14:05 KST: «ignore needless security hardening and edge cases». On that day 61 of 71 failed open PRs were held by these.
    'WHAT BLOCKS (this decides MUST-FIX; it goes before every rule above). Only three kinds of finding are MUST-FIX:',
    '  [A] The change breaks, in ordinary use, something that works today. Name what works today and the ordinary step that now fails.',
    '  [B] The code shown has a path that will really happen to a leaked secret, a bypassed permission, an irreversible deletion, spending over a',
    '      money cap, or damaged customer data. Name each step of that path.',
    '  [C] A false green: the change loosens what an existing test expects, or deletes or skips an existing test, so that a check passes while the',
    '      code is still wrong. Name the test and what it no longer catches. Removing a test with a stated reason why its old expectation is obsolete is not [C].',
    '  Everything else is SHOULD-FIX and never makes the verdict FAIL: extra hardening; a rare case (two processes at the same instant, a crash between two',
    '  lines, a disk or ledger write that fails, a corrupted file, unusual input); a request for more proof, scenes or tests; a new test that proves too little; wording; a new part that is',
    '  not wired yet or does not work yet while what works today stays as it is. When unsure whether a case is ordinary, it is SHOULD-FIX.',
    'TWO MARKS. A SHOULD-FIX lands. Only these two also keep its cell from being signed. About one review in ten earns one; at most one finding carries it.',
    `  "${UNFINISHED_MARK}" at the start of the text = on the usual path, every time, the code shown does not do the one main thing the title promises (it is not wired, or it does something else). Quote the promise, and name the line.`,
    // The DIRECTOR, 12-31: 91 product files that landed since 12-20 were called by no product code, and 16 reviews said so and the part still landed.
    '    Write this mark also, every time, when a new part of the product that this change adds (a function, a file, a page, a command) is called only by tests or scenes, or by nothing.',
    '    Name the part and its line. Code outside the diff cannot call a name that did not exist before, so a diff that shows no product call of it is enough. Follow the call to the end:',
    '    a caller that is itself new and uncalled does not count. It is called, and gets no mark, when product code that already runs reaches it: by a call or an import, as a page, route or',
    '    file that a framework or a loader finds by its path, as an entry in a list, a table or a yaml, or as a script or command that a person runs. A type, a constant, an alias, or a helper of a test is not such a part.',
    `  "${WEAK_PROOF_MARK}" at the start of the text = the scene or test offered as proof of that main thing proves nothing: it stands in for the product code that was changed, or writes the value it then checks, or never looks at that main thing, so it stays green with the change taken out. Name the line. Do not use it when another scene or test shown does reach that main thing.`,
    '  No mark when the main thing works on the usual path but some input, order, timing, expiry or old state may go wrong; when you write «may», «could» or «cannot confirm»;',
    '  for one more scene or measurement; for proof outside this excerpt; for a missing goal text, an old base, a paper or wording. Write those plainly.',
    'Do NOT rubber-stamp; an empty review is a failed review — always surface at least a watch item.',
    'Reply in Korean. First line EXACTLY one of: VERDICT: PASS | VERDICT: WARN | VERDICT: FAIL.',
    '  - FAIL = at least one MUST-FIX of kind [A], [B] or [C]. Rework required.',
    '  - WARN = ships but has non-blocking concerns.',
    '  - PASS = correct and sound (a watch item is still fine).',
    'For a security-only finding, add SECURITY-FINDINGS: and one line - <exact finding> | <securityClass or none>. Classes: destructive, secret-leak, unauth-remote, cross-user-data. Never label functional or mixed findings security-only; retain all functional blockers.',
    securityOnly
      ? 'Write coreClear: true only when the core review found no open core defect, and securityClear: true only after explicitly checking all security-4 categories and finding no open defects. Omit either line if its check is incomplete.'
      : 'Write coreClear: true only when the core review found no open core defect; omit it if that check is incomplete. Omit securityClear (the security-4 check is post-land).',
    'Begin each finding bullet with [core scene=scene-id] or [edge scene=scene-id]. Name a concrete regression scene to register and run on the PR head. Core means kind [A], [B] or [C] of WHAT BLOCKS. Everything else is edge.',
    'In SECURITY-FINDINGS and the classification sections, copy the finding text without the class prefix.',
    'Then optionally a line "MUST-FIX:" followed by blocker findings (one per line, "- " prefix),',
    'If there are no blockers, leave MUST-FIX empty; do not put “없음”, “결함 없음”, “none”, or any explanatory no-finding sentence in that list.',
    'then optionally a line "SHOULD-FIX:" followed by non-blocker findings and edge scene recipes ("- " prefix). Keep each finding one concise line.',
    'Then optionally a line "REQUIREMENTS:" followed by repository context you need to inspect before making a determination ("- " prefix). This is observational only and does not change the verdict.',
    'Then a line "MOCK-FIRST-CLASSIFICATION:" followed by exact finding classifications in the format specified above. Leave it empty only when there are no MUST-FIX findings and no live-proof-only concerns.',
    '',
    // ⚠️ 무표식 절단 금지(리뷰 must-fix) — 잘렸으면 **어느 절부터**인지 리뷰어가 알아야 한다.
    phaseIntentHeading, phaseIntent,
    ...(input.reviewScopeContract ? ['## Review scope contract', input.reviewScopeContract] : []),
    ...(input.acceptance ? ['## Acceptance criteria', input.acceptance.slice(0, 1000)] : []),
    ...(isRound1RequirementCheckActive(input.reviewContext?.round) ? buildRound1RequirementCheckPromptSection({ format: 'text' }) : []),
    ...(input.reviewContext?.round !== undefined && input.reviewContext.round >= 3 ? [
      '## 저작 재점검 (review round >= 3)',
      '각 MUST-FIX 후보를 (a) 코드 결함 또는 (b) 저작 결함으로 분류하라.',
      '(b) 불필요한 경계·목표, 아직 없는 부품, 아직 배선되지 않은 운영 경로, 실물 전제 등 미래 가정을 시험/수용기준이 요구하는 경우다.',
      '원래 MUST-FIX 후보는 verdict 와 MUST-FIX 목록에 그대로 보존하라. 저작 결함의 scope-cut/FU 는 아래 REAUTHOR-CLASSIFICATION 문법으로 별도 관측하라; 분류나 권고로 MUST-FIX 를 제거·대체하지 마라.',
      '각 원래 blocker 를 `REAUTHOR-CLASSIFICATION:` 아래 정확히 `- CODE-DEFECT: <finding>` 또는 `- AUTHORSHIP-DEFECT: <finding> | SCOPE CUT + FU: <cell>-FU; scope-cut=<specific excluded/deferred work>; paths=<repository paths>; boundary=<observable completion boundary>; MS-<mock scenario id>` 로 한 줄씩 내고, finding 은 원문 그대로 복사하라.',
      '(a) 실제 코드의 정확성·안전·데이터 손실 결함만 MUST-FIX로 유지하라.',
      '',
      '## Reauthor classification (shadow observation only; no automatic cell creation or relaunch)',
      'For each blocker classify it as CODE-DEFECT (required behavior is incorrectly implemented) or AUTHORSHIP-DEFECT (the goal asks for an unnecessary boundary/goal, absent component, future wiring, or real-world prerequisite not required by this phase).',
      'Do not change the original verdict, MUST-FIX, or SHOULD-FIX lists because of this classification. For AUTHORSHIP-DEFECT, the recommendation must name a `<cell>-FU` and include a concrete `scope-cut=<specific excluded/deferred work>`, `paths=<repository paths>`, `boundary=<observable completion boundary>`, and `MS-<mock scenario id>`; a FU token by itself is invalid.',
      'Add one line per original blocker under `REAUTHOR-CLASSIFICATION:` exactly as `- CODE-DEFECT: <finding>` or `- AUTHORSHIP-DEFECT: <finding> | SCOPE CUT + FU: <cell>-FU; scope-cut=<specific excluded/deferred work>; paths=<repository paths>; boundary=<observable completion boundary>; MS-<mock scenario id>`. Keep the finding text verbatim for joining. This is advisory only and must not affect the verdict or finding lists.',
    ] : []),
    ...(input.workingMemory ? ['## Prior decisions / reuse boundaries (working memory)', input.workingMemory.slice(0, 1200)] : []),
    // ⭐ 증거가 무엇인지 먼저 말한다 — 규칙 (7) 이 "의도를 넘어선 변경" 을 판정하려면
    //   diff 에 담긴 것이 **이 PR 이 저작한 것인지**를 알아야 한다.
    ...(input.evidenceNote ? ['## Evidence', input.evidenceNote.slice(0, 1200)] : []),
    ...(input.checkReceipt ? ['## Checks already run on this head', input.checkReceipt] : []),
    ...reviewerContextSection(input.reviewerContext, reviewerContextBudget),
    ...diffSection(input.prDiff, reviewDiffCharLimit(), budget),
    ...(referencedContext ? ['', '## Repository file context (read within repository boundary)', referencedContext] : []),
  ].join('\n');
}

export function fullyDeliveredDiffPaths(original: string, delivered: string): string[] {
  const sent = splitDiffByFile(delivered);
  return splitDiffByFile(original).flatMap(chunk => sent.includes(chunk)
    ? (['a', 'b'] as const).flatMap(side => {
      const path = reviewerContextDiffPath(chunk, side);
      return path ? [path] : [];
    }) : []);
}

export function fullyDeliveredSourcePaths(diff: string, prompt: string, items: readonly ReviewerContextItem[], paths: readonly string[]): string[] {
  return paths.filter(path => items.some(item => !item.image && contextMatchesDiffPath(item.label, new Set([path]))
    && prompt.includes(`### ${item.label}\n${item.body}`))
    || splitDiffByFile(diff).some(chunk => /^new file mode /m.test(chunk)
      && reviewerContextDiffPath(chunk, 'b') === path && prompt.includes(chunk)));
}
