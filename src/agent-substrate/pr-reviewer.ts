// ── PR 리뷰어 substrate (C 작전 다음 컷 · PLAN-reviewer-substrate-unification 2026-07-20) ──
//
// DESIGN-cross-surface-autonomy-membrane §14 의 C1~C6(state-channels·progress-ledger·working-memory·
// frames·cold-ledger)에 이은 다음 승격 축 = **PR 리뷰어**. 미션 PR 리뷰(R0~R3·mission-critique)와
// 하니스 Reviewer(H0/H1)가 같은 "리뷰"를 각자 구현(shape drift)하던 것을 이 substrate 로 단일화한다.
//
// ★ 미션-중립 — PR diff → verdict 는 순수하며 미션 결합이 없다(PhaseResult 브릿지 reviewToPhaseFields 만
//   mission-critique 잔류). LLM 리뷰어는 llmReview 주입 seam(streamLLM-sol 등)이라 substrate 는 LLM 무결합.
// ★ 소비자 — 미션(mission-critique re-export)·하니스(review-adapter)·CLI(elanous self review)·self-implementation.
// 전부 순수(+ 주입 seam). I/O 없음(gh pr diff·streamLLM 은 호출측).

import { changedFunctions, partialSourceNotice, splitSourceSpan } from './review-changed-functions.js';
import { debug } from '../debug/log.js';
import { safeLogText } from './review-log-text.js';
import {
  budgetContextWithDiffFiles, budgetedDiff, buildReviewPrompt, capReviewImages, contextMatchesDiffPath, deltaContextMaxChars, diffPaths,
  fullyDeliveredDiffPaths, fullyDeliveredSourcePaths, planReviewChunks, readTruncatedDiffContext,
  reviewDiffCharLimit, reviewMaxPasses, splitDiffByFile,
  type DiffBudgetResult, type ReviewImage, type ReviewInput, type ReviewerContextItem,
} from './pr-review-prompt.js';
import { wholePaths } from './review-new-tests.js';
import {
  foldReviewResults, observeReauthorClassification, reviewedResultFromRaw, type ReviewResult,
} from './pr-review-result.js';

export {
  budgetedDiff, budgetFileDiff, budgetReviewerContext, buildReviewPrompt, capReviewImages,
  DIFF_TRUNCATION_RULES, diffSection, diffShownPercent, isSecurityOnlyReview, planReviewChunks,
  reviewDiffCharLimit, reviewMaxPasses, SECURITY_ONLY_REVIEW_MARKER, splitDiffByFile,
  type DiffBudgetResult, type ReviewChunkPlan, type ReviewerContextBudget, type ReviewerContextItem,
  type ReviewImage, type ReviewInput,
} from './pr-review-prompt.js';
export {
  foldReviewResults, isDemotableScopeRevertMustFix, isNoneSentinelFinding, isScopeRevertMustFix,
  isUnparsedFailPlaceholder, NO_VERDICT_LINE_REASON, parseReviewResult, REVIEW_UNPARSED_FAIL_PLACEHOLDER,
  reviewDiffBudgetObservation, worseReviewVerdict, type ReauthorClassification, type ReviewResult, type ReviewVerdict,
} from './pr-review-result.js';

/** REVIEW-PROMPT-SIZE — llmReview 호출 하나(단일·청크 패스)마다 프롬프트·응답 크기를 남긴다.
 *  관측이 리뷰를 막지 않는다(다른 review.* 관측과 같은 계약). */
function logReviewPromptSize(
  prompt: string,
  response: string,
  pass: { pass: number; chunked: boolean },
  runId: string | undefined,
): void {
  try {
    debug.log('review.prompt-size', 'call', {
      pass: pass.pass,
      promptChars: prompt.length,
      responseChars: response.length,
      chunked: pass.chunked,
      ...(runId !== undefined ? { runId } : {}),
    });
  } catch { /* Observation must not prevent the review. */ }
}

function failureReasonText(error: unknown): string {
  if (error instanceof Error) return safeLogText(error.message, 400);
  if (typeof error === 'string') return safeLogText(error, 400);
  if (error && typeof error === 'object') {
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (typeof message === 'string') {
      return safeLogText(typeof code === 'number' || typeof code === 'string' ? `${code}: ${message}` : message, 400);
    }
    try {
      return safeLogText(JSON.stringify(error), 400);
    } catch {
      return 'Unknown review failure';
    }
  }
  return safeLogText(String(error), 400);
}

// Keep file boundaries where possible. For one oversized file prefer a nearby line
// boundary, then a Unicode scalar boundary (generated files can be one long line).
function bisectReviewDiff(diff: string): string[] {
  const middle = Math.floor(diff.length / 2);
  const files = splitDiffByFile(diff);
  let cut = 0;
  let offset = 0;
  for (const file of files.slice(0, -1)) {
    offset += file.length;
    if (!cut || Math.abs(offset - middle) < Math.abs(cut - middle)) cut = offset;
  }
  if (!cut) {
    const line = diff.lastIndexOf('\n', middle) + 1;
    cut = line > middle / 2 && line < diff.length ? line : middle;
    if (/[\uDC00-\uDFFF]/.test(diff.charAt(cut))) cut--;
  }
  return cut > 0 ? [diff.slice(0, cut), diff.slice(cut)] : [diff];
}

function fitReviewContext(
  items: readonly ReviewerContextItem[], input: ReviewInput, diff: DiffBudgetResult, referenced: string,
  initial: ReturnType<typeof budgetContextWithDiffFiles>,
): ReturnType<typeof budgetContextWithDiffFiles> {
  const cap = input.inputCapBytes;
  // REVIEW-READS-OWN-LINES (#62803 f1a60773): a hand-solved merge makes a review a delta one, and a delta shows its changed files whole. Its
  // 63 KB of change came with a 940 KB source file, so the input was 1.4 MB and refused. The largest changed files give way, one by one, to
  // the functions the diff touches; the diff itself and the smaller files stay whole. The optional pack goes first, in `preflight`.
  if (cap !== undefined && input.deltaReview && input.requireFullDiff && !items.some(item => item.intentExcerpt || item.optionalContextPack)) {
    const whole = new Set(wholePaths(input)), kept = new Set(input.wholeFiles ?? []);
    const largest = items.filter(item => !item.image && contextMatchesDiffPath(item.label, whole) && !contextMatchesDiffPath(item.label, kept))
      .sort((a, b) => Buffer.byteLength(b.body) - Buffer.byteLength(a.body));
    let shown = initial;
    while (Buffer.byteLength(buildReviewPrompt(input, diff, referenced, shown.budget)) > cap && largest.length) {
      const label = largest.shift()!.label;
      for (const path of [...whole]) if (contextMatchesDiffPath(label, new Set([path]))) whole.delete(path);
      shown = budgetContextWithDiffFiles(items, whole, deltaContextMaxChars(items, whole, input.prDiff, cap), input.prDiff);
    }
    return shown;
  }
  if (cap === undefined || input.deltaReview || items.some(item => item.intentExcerpt) || Buffer.byteLength(buildReviewPrompt(input, diff, referenced, initial.budget)) <= cap) return initial;
  const protectedPaths = new Set(input.wholeFiles ?? []);
  let low = 0, high = initial.budget.totalChars;
  let fitted = budgetContextWithDiffFiles(items, protectedPaths, 0);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = budgetContextWithDiffFiles(items, protectedPaths, middle);
    if (Buffer.byteLength(buildReviewPrompt(input, diff, referenced, candidate.budget)) <= cap) {
      fitted = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return fitted;
}

function withIntentExcerpts(input: ReviewInput): ReviewInput {
  if (!input.requireFullDiff) return input;
  const targets = new Map<string, number[]>();
  for (const match of (input.intentExcerptTargets ?? '').matchAll(/(?<![\w/])([\w.@/-]+\.[\w]+):(\d+)(?!\d)/g)) {
    const path = match[1]!;
    const line = Number(match[2]);
    if (!Number.isSafeInteger(line) || line < 1 || path.startsWith('/') || path.split('/').includes('..')) throw new Error(`Invalid intent target: ${path}:${match[2]}`);
    targets.set(path, [...new Set([...(targets.get(path) ?? []), line])].sort((a, b) => a - b));
  }
  if (!targets.size) return input;
  const items = [...(input.reviewerContext ?? [])];
  let opened = input.referencedFilesAlreadyOpened ?? 0;
  for (const [path, targetLines] of targets) {
    const indexes = items.flatMap((item, i) => !item.image && contextMatchesDiffPath(item.label, new Set([path])) ? [i] : []);
    if (indexes.some(i => items[i]!.intentExcerpt)) continue;
    const read = indexes.length ? undefined : input.readReferencedFile?.(path);
    if (read?.kind === 'ok') opened++;
    const body = indexes.length ? items[indexes[0]!]!.body : read?.kind === 'ok' ? read.contents : undefined;
    if (body === undefined) throw new Error(`Unable to read intent target: ${path}`);
    const rows = body.split('\n');
    if (targetLines.some(line => line > rows.length)) throw new Error(`Intent line outside file: ${path}`);
    const selected = new Set<number>();
    for (const line of targetLines) {
      if (line > rows.length) continue;
      for (let n = Math.max(1, line - 20); n <= Math.min(rows.length, line + 20); n++) selected.add(n);
      const synthetic = `@@ -${line},1 +${line},1 @@\n+target\n`;
      for (const span of changedFunctions(path, body, synthetic)) {
        const fn = body.slice(span.start, span.end);
        if (fn.length > 12000) continue;
        const first = body.slice(0, span.start).split('\n').length;
        const last = first + fn.split('\n').length - 1;
        for (let n = first; n <= last; n++) selected.add(n);
      }
    }
    const excerpt = [...selected].sort((a, b) => a - b).map(n => `${n}: ${rows[n - 1]}`).join('\n');
    const targetOnly = targetLines.filter(line => line <= rows.length).map(line => `${line}: ${rows[line - 1]}`).join('\n');
    const item: ReviewerContextItem = { label: path, body: excerpt || '[Intent line is outside the file]', intentExcerpt: true,
      intentTargetOnly: targetOnly || '[Intent line is outside the file]' };
    if (indexes.length) {
      items[indexes[0]!] = item;
      for (const index of indexes.slice(1).reverse()) items.splice(index, 1);
    } else items.push(item);
  }
  return { ...input, reviewerContext: items, referencedFilesAlreadyOpened: opened };
}

/** ★ 자율 PR 리뷰 — PR diff 를 critic(llmReview 주입 seam)에 실어 verdict 산출. llmReview 미주입/예외 시
 *  fail-soft: verdict='pass'·reviewed=false(리뷰 실패가 미션/호출측을 막지 않음). */
export async function reviewPullRequest(
  input: ReviewInput,
  /** ⭐ `P4b` — 두 번째 인자로 이미지를 «같이» 받는다. 안 받는 리뷰어(API 백엔드)는 그냥 무시한다. */
  llmReview?: (prompt: string, images?: readonly ReviewImage[]) => Promise<string>,
): Promise<ReviewResult> {
  try {
    input = withIntentExcerpts(input);
  } catch (error) {
    return { reviewed: false, verdict: 'fail', mustFix: [], shouldFix: [], failureReason: failureReasonText(error) };
  }
  let result = await reviewWithPlan(input, llmReview);
  const truncationOnly = (review: ReviewResult): boolean => {
    const findings = [...review.mustFix, ...review.shouldFix];
    return review.reviewed === true && findings.length > 0 && findings.every(finding =>
      /^(?:(?:the|this) )?(?:(?:review|supplied|provided) )?(?:input|prompt|diff) (?:was |is )?(?:truncated|cut off|incomplete)(?:[;,.] (?:i|we) (?:cannot|can't|could not|couldn't) (?:review|assess)(?: it| this| the (?:diff|change))?)?[.!]?$/i.test(finding.trim()));
  };
  if (truncationOnly(result)) {
    result = await reviewWithPlan(input, llmReview);
    if (truncationOnly(result)) result = { ...result, reviewed: false, failureReason: 'review-input-truncated' };
  }
  // Source lines belong in the saved split audit, not in public review JSON.
  if (result.verdictSources) Object.defineProperty(result, 'verdictSources', { enumerable: false });
  return result;
}

async function reviewWithPlan(input: ReviewInput, llmReview: Parameters<typeof reviewPullRequest>[1],
  splitPasses?: string[]): Promise<ReviewResult> {
  if (!llmReview) {
    const result = { verdict: 'pass' as const, mustFix: [], shouldFix: [], reviewed: false };
    observeReauthorClassification(input, result);
    return result; // 리뷰어 미주입=미검토.
  }
  try {
    // Self review must never substitute a head/tail excerpt for a complete file.
    // Keep existing lossless multi-pass plans, otherwise size the whole diff.
    const diffBudget = budgetedDiff(input.prDiff, input.inputCapBytes === undefined ? undefined : input.prDiff.length);
    // Existing caller: self-review-cli.ts runSelfReviewCliCommand → deps.reviewPullRequest(reviewInput, llmReview).
    const plan = planReviewChunks(input.prDiff);
    const intentExcerptReview = input.reviewerContext?.some(item => item.intentExcerpt) === true;
    const requireFullDiff = intentExcerptReview || input.requireFullDiff === true;
    if (requireFullDiff) Object.assign(plan, { passes: [input.prDiff], coversAll: true, coveredChars: input.prDiff.length,
      omittedFiles: 0, oversizedFiles: 0, droppedByCap: 0 });
    // Capped reviews and delta evidence must never silently lose an oversized hunk.
    const emptyPromptBytes = input.inputCapBytes === undefined ? 0
      : Buffer.byteLength(buildReviewPrompt({ ...input, prDiff: '', reviewerContext: [] }, budgetedDiff('', 0)));
    const targetBytes = input.inputCapBytes === undefined ? reviewDiffCharLimit() : input.inputCapBytes - emptyPromptBytes - 1024;
    const needsByteSplit = input.inputCapBytes !== undefined && Buffer.byteLength(input.prDiff) > targetBytes;
    if (!requireFullDiff && (input.deltaReview || input.inputCapBytes !== undefined)
      && (!plan.coversAll || plan.coveredChars !== input.prDiff.length || needsByteSplit) && !splitPasses) {
      if (targetBytes <= 0) throw new Error('review-input-cap-too-small');
      const pending = [input.prDiff];
      const lossless: string[] = [];
      while (pending.length) {
        if (pending.length + lossless.length > reviewMaxPasses()) throw new Error('review-diff-split-exceeds-pass-limit');
        const part = pending.shift()!;
        if (Buffer.byteLength(part) <= targetBytes) { lossless.push(part); continue; }
        const pieces = bisectReviewDiff(part);
        if (pieces.length < 2) throw new Error('review-diff-unsplittable');
        pending.unshift(...pieces);
      }
      Object.assign(plan, { passes: lossless, coversAll: true, coveredChars: input.prDiff.length,
        omittedFiles: 0, oversizedFiles: 0, droppedByCap: 0 });
    }
    if (splitPasses) {
      // Every pass is a contiguous slice. Never claim coverage for a partial plan.
      if (splitPasses.join('') !== input.prDiff) throw new Error('incomplete review split');
      Object.assign(plan, { passes: splitPasses, coversAll: true, coveredChars: input.prDiff.length,
        omittedFiles: 0, oversizedFiles: 0, droppedByCap: 0 });
    }
    const chunked = !!splitPasses || plan.passes.length > 1 && (input.inputCapBytes === undefined
      || (plan.coversAll && plan.coveredChars === input.prDiff.length));
    const contextItems = input.reviewerContext ?? [];
    const preflight = async (inputBytes: number, turns: { passDiff: string; passPrompt: string }[]): Promise<ReviewResult | undefined> => {
      if (input.inputCapBytes === undefined || inputBytes <= input.inputCapBytes) return;
      const retained = contextItems.filter(item => !item.optionalContextPack);
      if (retained.length !== contextItems.length) {
        const retry = await reviewPullRequest({ ...input, reviewerContext: retained }, llmReview);
        return { ...retry, droppedParts: [`context-pack-first-then-unchanged-neighbours: context-pack (${inputBytes} → ${retry.inputBytes ?? 'unknown'} bytes)`, 'context-pack', ...(retry.droppedParts ?? [])] };
      }
      if (requireFullDiff) {
        const reduced = contextItems.map(item => item.intentExcerpt && item.intentTargetOnly !== undefined
          ? { ...item, body: item.intentTargetOnly } : item);
        if (reduced.some((item, index) => item.body !== contextItems[index]!.body)) {
          const retry = await reviewWithPlan({ ...input, reviewerContext: reduced }, llmReview);
          return { ...retry, droppedParts: [`context-pack-first-then-unchanged-neighbours: unchanged neighbours (${inputBytes} → ${retry.inputBytes ?? 'unknown'} bytes)`, ...(retry.droppedParts ?? [])] };
        }
        return { reviewed: false, verdict: 'fail', mustFix: [], shouldFix: [], inputBytes, droppedParts: [],
          inputTooLarge: true, failureReason: `input too large · ${inputBytes} bytes > ${input.inputCapBytes}` };
      }
      const cap = input.inputCapBytes;
      const passes = turns.flatMap(({ passDiff, passPrompt }) => {
        if (Buffer.byteLength(passPrompt) <= cap) return [passDiff];
        if (splitDiffByFile(passDiff).length > 1) return bisectReviewDiff(passDiff);
        if (!input.deltaReview || contextItems.some(item => !item.image && contextMatchesDiffPath(item.label, singlePaths)
          && passPrompt.includes(`### ${item.label}\n`) && Buffer.byteLength(item.body) > Buffer.byteLength(passDiff))) return [passDiff];
        return bisectReviewDiff(passDiff);
      });
      // A tiny repair can carry a whole, much larger source. Enter the turn
      // planner even for a single diff so it can divide that source instead.
      const splitSource = !splitPasses && !chunked && passes.length === 1 && (input.deltaReview
        || contextItems.some(item => !item.image && contextMatchesDiffPath(item.label, singlePaths)
          && Buffer.byteLength(item.body) > Buffer.byteLength(input.prDiff)));
      if ((splitSource || passes.length > turns.length) && passes.length <= reviewMaxPasses()) {
        const reason = `input too large · ${inputBytes} bytes > ${cap} · split review`;
        try { debug.log('review.diff-plan', 'input-byte-split', { reason, passes: passes.length }); }
        catch { /* Observation must not prevent review. */ }
        return reviewWithPlan({ ...input, evidenceNote: [input.evidenceNote, reason].filter(Boolean).join('\n') },
          llmReview, passes);
      }
      return { reviewed: false, verdict: 'fail', mustFix: [], shouldFix: [], inputBytes, droppedParts: [],
        inputTooLarge: true, failureReason: `input too large · ${inputBytes} bytes > ${input.inputCapBytes}` };
    };
    const singlePaths = wholePaths(input);
    const otherChars = input.deltaReview ? deltaContextMaxChars(contextItems, singlePaths, input.prDiff, input.inputCapBytes) : undefined;
    // self-review-cli.ts runSelfReviewCliCommand → deps.reviewPullRequest(reviewInput, llmReview) → this pass. Each has its own files and,
    // where its own room allows, the tests the PR brings: they are how the reviewer of a source part sees what is tested.
    const passPaths = chunked ? plan.passes.map(pass => wholePaths({ ...input, wholeFiles: [] }, pass)) : [];
    const matchedLabels = new Set(diffPaths(input.prDiff)), uncut = [...matchedLabels, ...(input.wholeFiles ?? [])];
    const inputForPass = (passDiff: string, index: number, items: ReviewerContextItem[]): ReviewInput => ({
      ...input, prDiff: passDiff, reviewerContext: items,
      evidenceNote: [input.evidenceNote,
        `이 리뷰는 PR diff 를 ${plan.passes.length}조각으로 나눈 것 중 ${index + 1}번째 조각입니다.`
        + ' 다른 조각의 파일은 이 프롬프트에 없을 뿐 PR 에는 있습니다 —'
        + ' 「여기 안 보인다」를 결함으로 판정하지 마십시오.',
      ].filter(Boolean).join('\n'),
    });
    const passContext = chunked && contextItems.length ? passPaths.map((paths, passIndex) => {
      const indices = contextItems.flatMap((item, index) => {
        return item.image ? (passIndex === 0 ? [index] : [])
          : !contextMatchesDiffPath(item.label, matchedLabels) || contextMatchesDiffPath(item.label, paths) ? [index] : [];
      });
      const items = indices.map((index) => contextItems[index]!);
      const passDiff = plan.passes[passIndex]!;
      const passBudget = budgetedDiff(passDiff, passDiff.length);
      const initial = budgetContextWithDiffFiles(items, new Set([...uncut, ...paths]), otherChars);
      const { budget, partsByItem } = fitReviewContext(items, inputForPass(passDiff, passIndex, items), passBudget, '', initial);
      return { indices, budget, partsByItem };
    }) : [];
    const chunkContextBudget = passContext.length ? (() => {
      const shownByItem: Array<number | undefined> = contextItems.map(() => undefined);
      const status: Array<'omitted' | 'truncated' | 'full' | undefined> = contextItems.map(() => undefined);
      for (const { indices, partsByItem } of passContext) {
        indices.forEach((itemIndex, position) => {
          const part = partsByItem[position];
          // Count each item once at its narrowest pass: a loss in any pass must show in shownChars.
          const shown = part?.length ?? 0;
          shownByItem[itemIndex] = Math.min(shownByItem[itemIndex] ?? shown, shown);
          const full = `### ${contextItems[itemIndex]!.label}\n${contextItems[itemIndex]!.body}`;
          if (part !== full) status[itemIndex] = part === undefined && status[itemIndex] !== 'truncated' ? 'omitted' : 'truncated';
          else if (status[itemIndex] === undefined) status[itemIndex] = 'full';
        });
      }
      const shownCount = shownByItem.filter((length) => (length ?? 0) > 0).length;
      const fullyIncludedItems = status.filter((value) => value === 'full').length;
      const truncatedItems = status.filter((value) => value === 'truncated').length;
      const omittedItems = contextItems.length - fullyIncludedItems - truncatedItems;
      return {
        itemCount: contextItems.length,
        // Same scale as totalChars (items joined by "\n\n"): each item counts once at its narrowest
        // shown part, so shownChars === totalChars exactly when no item lost anything in any pass.
        // perPassShownChars in the budget log keeps the raw per-pass sizes.
        shownChars: shownByItem.reduce<number>((sum, length) => sum + (length ?? 0), 0) + Math.max(0, shownCount - 1) * 2,
        totalChars: contextItems.map((item) => `### ${item.label}\n${item.body}`).join('\n\n').length,
        truncated: truncatedItems > 0 || omittedItems > 0,
        fullyIncludedItems, truncatedItems, omittedItems,
      };
    })() : undefined;
    const referencedContext = readTruncatedDiffContext(input, diffBudget);
    const singleContextBudget = !chunked && contextItems.length
      ? fitReviewContext(contextItems, input, diffBudget, referencedContext.text,
        budgetContextWithDiffFiles(contextItems, singlePaths, otherChars)).budget : undefined;
    const reviewerContextBudget = chunkContextBudget ?? singleContextBudget;
    if (reviewerContextBudget) {
      try {
        debug.log('review.images', 'reviewer-context-budget', {
          itemCount: reviewerContextBudget.itemCount,
          shownChars: reviewerContextBudget.shownChars,
          totalChars: reviewerContextBudget.totalChars,
          truncated: reviewerContextBudget.truncated,
          fullyIncludedItems: reviewerContextBudget.fullyIncludedItems,
          truncatedItems: reviewerContextBudget.truncatedItems,
          omittedItems: reviewerContextBudget.omittedItems,
          ...(chunked ? { passes: plan.passes.length, perPassShownChars: passContext.map(({ budget }) => budget.shownChars) } : {}),
          ...(input.reviewContext?.runId !== undefined ? { runId: input.reviewContext.runId } : {}),
          ...(input.reviewContext?.round !== undefined ? { round: input.reviewContext.round } : {}),
        });
      } catch {
        // Observation must not prevent the review.
      }
    }
    // ⭐ 이미지가 실린 컨텍스트 항목을 «따로» 모아 두 번째 인자로 넘긴다.
    //   ⛔ 프롬프트 문자열에 base64 를 섞지 않는다 — 예산을 먹고, 그러고도 모델은 이미지로 못 본다.
    const capped = capReviewImages((input.reviewerContext ?? [])
      .filter((item): item is ReviewerContextItem & { image: { mimeType: string; data: string } } => item.image !== undefined)
      .map((item) => ({ label: item.label, mimeType: item.image.mimeType, data: item.image.data })));
    const reviewImages = capped.kept;
    if (capped.dropped > 0) {
      // ⛔ 「원본 수」와 「보낸 수」를 «다른 칸»으로 둔다 — 하나로 접으면 누락이 안 보인다.
      try {
        debug.log('review.images', 'capped', { requested: capped.kept.length + capped.dropped, sent: capped.kept.length, dropped: capped.dropped });
      } catch {
        // Observation must not prevent the review.
      }
    }
    // ⭐⭐⭐ 분할 리뷰(2026-08-19) — 예산을 넘는 diff 를 «버리는» 대신 «나눠서 다 본다».
    //   🚨 왜 — 리뷰가 `pass` 를 냈는데 diff 의 18%만 본 사례가 실물로 났고(북극성 조각 ⓪ ·
    //     283,155자 중 52,000자), 병합 게이트가 `review-diff-truncated` 로 «옳게» 막았다.
    //     그 결과 **성공한 런이 원리상 착지할 수 없었다**.
    //   📌 이 파일 `reviewDiffCharLimit()` 주석이 애초에 그렇게 적어 뒀다 —
    //     *"64,000자는 **분할 리뷰 도입을 전제로 한 조각별 고정 예산**"*. 부품(`splitDiffByFile`)도
    //     서 있었다. 없던 것은 「조각들을 리뷰하고 결과를 «접는» 자」 하나였다.
    //   ⛔ 상한을 «올리는» 것이 아니다 — 조각마다 상한을 «지킨다».
    if (chunked) {
      try {
        debug.log('review.diff-plan', 'chunked', {
          passes: plan.passes.length, files: plan.files, coversAll: plan.coversAll,
          coveredChars: plan.coveredChars, totalChars: plan.totalChars,
          omittedFiles: plan.omittedFiles, oversizedFiles: plan.oversizedFiles,
          droppedByCap: plan.droppedByCap,
          ...(input.reviewContext?.runId !== undefined ? { runId: input.reviewContext.runId } : {}),
        });
      } catch { /* Observation must not prevent the review. */ }
      const passResults: ReviewResult[] = [];
      const groups = plan.passes.map((passDiff, index) => {
        const passBudget: DiffBudgetResult = {
          text: passDiff,
          truncated: false,
          files: splitDiffByFile(passDiff).filter((c) => /^diff --git /.test(c)).length,
          shownChars: passDiff.length,
          totalChars: passDiff.length,
          omittedFiles: 0,
        };
        const passInput = inputForPass(passDiff, index, passContext[index]?.indices.map((itemIndex) => contextItems[itemIndex]!) ?? []);
        const passPrompt = buildReviewPrompt(passInput, passBudget, '', passContext[index]?.budget);
        const original = { passPrompt, passDiff, passInput };
        const cap = input.inputCapBytes;
        if (cap === undefined || Buffer.byteLength(passPrompt) <= cap
          || splitDiffByFile(passDiff).length > 1 || contextItems.some(item => item.optionalContextPack)) return [original];
        const items = passInput.reviewerContext ?? [];
        const source = items.find(item => !item.image && contextMatchesDiffPath(item.label, passPaths[index]!)
          && Buffer.byteLength(item.body) > Buffer.byteLength(passDiff));
        if (!source) return [original];
        // Keep the entire repair alongside each contiguous source slice. Rebuild
        // the prompt so the byte check also covers the slice notice and headers.
        const functions = changedFunctions(source.label, source.body, passDiff);
        let slices = [{ start: 0, end: source.body.length }];
        while (slices.length <= reviewMaxPasses()) {
          const parts = slices.map(({ start, end }, part) => {
            const body = source.body.slice(start, end);
            const context = items.map(item => item === source ? { ...item, body } : item);
            const note = `input too large · split review · ${source.label} source ${part + 1}/${slices.length}; ${partialSourceNotice}`;
            const piece = { ...passInput, reviewerContext: context, evidenceNote: [note, passInput.evidenceNote].join('\n') };
            return { passDiff, passInput: piece,
              passPrompt: buildReviewPrompt(piece, passBudget, '', budgetContextWithDiffFiles(context, singlePaths, otherChars).budget) };
          });
          const next = slices.flatMap((span, part) => {
            if (Buffer.byteLength(parts[part]!.passPrompt) <= cap) return [span];
            const [left] = bisectReviewDiff(source.body.slice(span.start, span.end));
            return splitSourceSpan(span, span.start + left!.length, functions);
          });
          if (next.length === slices.length) {
            const priority = (index: number) => Number(functions.some(fn =>
              slices[index]!.start <= fn.start && fn.end <= slices[index]!.end));
            return parts.map((turn, index) => ({ turn, index }))
              .sort((a, b) => priority(b.index) - priority(a.index)).map(({ turn }) => turn);
          }
          slices = next;
        }
        return [original];
      });
      const turns = groups.flat();
      const inputBytes = Math.max(...turns.map(turn => Buffer.byteLength(turn.passPrompt)));
      if (turns.length > reviewMaxPasses()) return { reviewed: false, verdict: 'fail', mustFix: [], shouldFix: [],
        inputBytes, inputTooLarge: true, failureReason: 'input too large · split review exceeds pass limit' };
      const refusal = await preflight(inputBytes, groups.map(group => group.reduce((a, b) =>
        Buffer.byteLength(a.passPrompt) >= Buffer.byteLength(b.passPrompt) ? a : b)));
      if (refusal) return refusal;
      for (const [index, { passPrompt, passDiff }] of turns.entries()) {
        const passImages = reviewImages.length > 0 && index === 0 ? reviewImages : undefined;
        const passRaw = await llmReview(passPrompt, passImages);
        logReviewPromptSize(passPrompt, passRaw, { pass: index + 1, chunked: true }, input.reviewContext?.runId);
        const passResult = reviewedResultFromRaw(passRaw, input.reviewContext?.runId, input.reviewContext?.round, { index, of: turns.length }, fullyDeliveredDiffPaths(input.prDiff, passDiff), [...singlePaths], fullyDeliveredSourcePaths(passDiff, passPrompt, contextItems, [...singlePaths]));
        passResults.push(passResult);
      }
      const folded = foldReviewResults(passResults);
      observeReauthorClassification(input, folded);
      return {
        ...folded,
        verdictSources: passResults.flatMap(r => r.verdictSources ?? []),
        ...(input.inputCapBytes !== undefined ? { inputBytes, droppedParts: [] } : {}),
        ...(typeof input.referencedFilesAlreadyOpened === 'number' ? {
          referencedFilesOpened: input.referencedFilesAlreadyOpened > 0,
          referencedFilesRead: input.referencedFilesAlreadyOpened,
        } : {}),
        diffBudget: {
          // ⭐ 「전부 봤나」가 truncated 의 «정의»다 — 상한에 걸렸거나 초대형 파일이 있으면 여전히 true.
          truncated: !plan.coversAll,
          shownChars: plan.coveredChars,
          totalChars: plan.totalChars,
          omittedFiles: plan.omittedFiles,
        },
        ...(reviewerContextBudget ? {
          contextBudget: {
            itemCount: reviewerContextBudget.itemCount,
            shownChars: reviewerContextBudget.shownChars,
            totalChars: reviewerContextBudget.totalChars,
            truncated: reviewerContextBudget.truncated,
            fullyIncludedItems: reviewerContextBudget.fullyIncludedItems,
            truncatedItems: reviewerContextBudget.truncatedItems,
            omittedItems: reviewerContextBudget.omittedItems,
          },
        } : {}),
      };
    }
    const prompt = buildReviewPrompt(input, diffBudget, referencedContext.text, singleContextBudget);
    const inputBytes = Buffer.byteLength(prompt);
    const refusal = await preflight(inputBytes, [{ passDiff: input.prDiff, passPrompt: prompt }]);
    if (refusal) return refusal;
    const raw = await llmReview(prompt, reviewImages.length > 0 ? reviewImages : undefined);
    logReviewPromptSize(prompt, raw, { pass: 1, chunked: false }, input.reviewContext?.runId);
    const result = reviewedResultFromRaw(raw, input.reviewContext?.runId, input.reviewContext?.round, undefined, fullyDeliveredDiffPaths(input.prDiff, diffBudget.text), [...singlePaths], fullyDeliveredSourcePaths(diffBudget.text, prompt, contextItems, [...singlePaths]));
    observeReauthorClassification(input, result);
    return {
      ...result,
      ...(input.inputCapBytes !== undefined ? { inputBytes, droppedParts: [] } : {}),
      diffBudget: {
        truncated: diffBudget.truncated,
        shownChars: diffBudget.shownChars,
        totalChars: diffBudget.totalChars,
        omittedFiles: diffBudget.omittedFiles,
      },
      ...(reviewerContextBudget ? {
        contextBudget: {
          itemCount: reviewerContextBudget.itemCount,
          shownChars: reviewerContextBudget.shownChars,
          totalChars: reviewerContextBudget.totalChars,
          truncated: reviewerContextBudget.truncated,
          fullyIncludedItems: reviewerContextBudget.fullyIncludedItems,
          truncatedItems: reviewerContextBudget.truncatedItems,
          omittedItems: reviewerContextBudget.omittedItems,
        },
      } : {}),
      ...(input.readReferencedFile || input.referencedFilesAlreadyOpened ? {
        referencedFilesOpened: referencedContext.count + (input.referencedFilesAlreadyOpened ?? 0) > 0,
        referencedFilesRead: referencedContext.count + (input.referencedFilesAlreadyOpened ?? 0),
        ...(referencedContext.paths.length ? { referencedFilesPaths: referencedContext.paths } : {}),
      } : {}),
    }; // 실제 리뷰 완료(fail-soft pass 와 구분).
  } catch (error) {
    // ⛔⭐⭐⭐ 종전엔 **맨 `catch { }`** 라 «왜 못 했는지»를 통째로 버렸다.
    //   실측(2026-08-07): `--acp-backend claude-code`(미등록) 를 주면 레지스트리는
    //   ***`Unknown ACP backend "claude-code". Known: claude, gemini, codex-app-server, grok`***
    //   이라는 «완벽한» 오류를 던지는데, 그것이 여기서 사라지고 사용자는 `reviewed=false` 만 봤다.
    //   CLI 는 *"관측: elanous logs --category acp-review"* 라 안내하는데 ⛔ 그 로그에도 아무것도 없었다.
    //   ⇒ ***fail-soft 는 옳지만 «침묵하는» fail-soft 는 아니다.*** 이유를 «값으로» 돌려준다.
    //
    // ⛔⭐⭐⭐ 그런데 «여기서 로그를 쓰지 않는다** — 이 함수는 파일 머리말대로 «LLM 무결합»이고
    //   자기가 어느 백엔드로 불렸는지 «모른다**. 한때 여기에 `acp-review` 관측을 넣었다가
    //   ***비-ACP 호출의 실패까지 「ACP 실패」로 오염***시켰다(`#7495` 리뷰 must-fix — 내가 만든 것이다).
    //   ⇒ 관측은 «어느 경로인지 아는» 호출부가 남긴다(`self-review-cli`).
    // ⛔⭐⭐ **원본**에서 마스킹한다 — 이 값은 `--json` 의 `...review` 스프레드로 «그대로» 나가고,
    //   LLM/전송 오류 메시지에는 토큰·키가 섞일 수 있다(`#7495` 리뷰 must-fix · 보안).
    //   출력 «경계마다» 막으면 새 소비처가 생길 때 하나를 빠뜨린다 ⇒ 여기서 한 번 막는다.
    //   ⚠️ `review-observation` 의 `pr-reviewer` import 는 «타입 전용»이라 런타임 순환이 없다.
    const reason = failureReasonText(error);
    const result = { verdict: 'pass' as const, mustFix: [], shouldFix: [], reviewed: false, failureReason: reason };
    observeReauthorClassification(input, result);
    return result;
  }
}

/** REVIEW-REFUSAL-REASON-VISIBLE (12-08 #44178): a review the CLI refused before it ran carries its reason in `error` and its
 *  codes in `deltaRefusal` / `refusal`, not `failureReason` — the text line names them instead of «미상». */
function refusalReasonText(r: ReviewResult): string {
  const extra = r as ReviewResult & { error?: unknown; refusal?: unknown; deltaRefusal?: unknown };
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const reason = text(r.failureReason);
  if (reason) return reason;
  const codes = [text(extra.deltaRefusal), text(extra.refusal)].filter(Boolean).filter((c, i, a) => a.indexOf(c) === i);
  const error = text(extra.error);
  if (error) return codes.length ? `[${codes.join(' · ')}] ${error}` : error;
  return codes.length ? codes.join(' · ') : '미상';
}

/** 리뷰 결과를 PR 코멘트/알림/CLI 용 markdown 으로 렌더. */
export function renderReview(r: ReviewResult): string {
  // A review that never ran must not read as PASS anywhere it is rendered (PR body, comments, CLI) — 10-05 #23942·#24151.
  if (r.reviewed === false) return `⚠️ 자율 PR 리뷰: 리뷰 안 돎 — 사유 ${refusalReasonText(r)} (통과 판정 아님)`;
  const icon = r.verdict === 'pass' ? '✅' : r.verdict === 'warn' ? '⚠️' : '⛔';
  const head = `${icon} 자율 PR 리뷰: ${r.verdict.toUpperCase()}`;
  const parts = [head];
  if (r.droppedParts?.length) parts.push(`Input trimming: ${r.droppedParts.join('; ')}`);
  if (r.requirementCheck) {
    parts.push(
      '**요구사항 자체 점검 (리뷰 1라운드)**',
      `- goal: ${r.requirementCheck.goal || '(누락)'}`,
      `- split: ${r.requirementCheck.split || '(누락)'}`,
      `- universe: ${r.requirementCheck.universe || '(누락)'}`,
      `- coreEdge: ${r.requirementCheck.coreEdge || '(누락)'}`,
    );
  }
  if (r.reviewerFallback) parts.push(`[reviewer fallback: ${r.reviewerFallback}]`);
  if (r.mustFix.length) parts.push('**Must-fix (blockers)**', ...r.mustFix.map((f) => `- ${f}`));
  if (r.shouldFix.length) parts.push('**Should-fix**', ...r.shouldFix.map((f) => `- ${f}`));
  if (r.mustFix.length === 0 && r.shouldFix.length === 0) parts.push('— 리뷰 통과(블로커·비블로커 지적 없음).');
  return parts.join('\n');
}
