import type { ReferencedFileReader } from '../self-implement/goal-file-reader.js';
import { budgetReviewerContext, type ReviewerContextItem } from './pr-reviewer.js';

export interface ReviewerContextOptions {
  context?: string[] | undefined;
  contextText?: string[] | undefined;
  contextOrder?: Array<{ kind: 'file' | 'text'; value: string }> | undefined;
}

export interface LoadedReviewerContext {
  items: ReviewerContextItem[];
  failed: Array<{ path: string; kind: 'missing' | 'directory' | 'outside-repository' | 'read-error' | 'not-text' }>;
  source: 'provided' | 'pr-diff-files';
  sourcePaths: string[];
}

export function reviewerContextArgs(argv: readonly string[]): Array<{ kind: 'file' | 'text'; value: string }> {
  const ordered: Array<{ kind: 'file' | 'text'; value: string }> = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--context' || arg === '--context-text') {
      const value = argv[index + 1];
      if (value !== undefined) {
        ordered.push({ kind: arg === '--context' ? 'file' : 'text', value });
        index += 1;
      }
      continue;
    }
    const match = /^--(context|context-text)=(.*)$/.exec(arg ?? '');
    if (match) ordered.push({ kind: match[1] === 'context' ? 'file' : 'text', value: match[2]! });
  }
  return ordered;
}

type DecompositionLookupStatus = 'not-sharded' | 'absent' | 'found' | 'incomplete' | 'failed';

export interface DecompositionLookupResult {
  status: DecompositionLookupStatus;
  runId?: string;
  item?: ReviewerContextItem;
  reason?: string;
}

export function appendDecompositionContext(loaded: LoadedReviewerContext, lookup: DecompositionLookupResult): LoadedReviewerContext {
  if (!lookup.item) return loaded;
  return { ...loaded, items: [...loaded.items, lookup.item] };
}

/** base64 → 원본 바이트 수. ⛔ 패딩(`=`)을 빼야 한다 — 안 빼면 7바이트가 9바이트로 «보고»된다
 *  (`#7486` 리뷰 should-fix). 안 잰 값을 잰 것처럼 적지 않는다. */
function base64ByteLength(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(data.length * 3 / 4) - padding);
}

export function loadReviewerContext(opts: ReviewerContextOptions, readReferencedFile?: ReferencedFileReader): LoadedReviewerContext {
  const ordered = opts.contextOrder ?? [
    ...(opts.context ?? []).map((value) => ({ kind: 'file' as const, value })),
    ...(opts.contextText ?? []).map((value) => ({ kind: 'text' as const, value })),
  ];
  const items: ReviewerContextItem[] = [];
  const failed: Array<{ path: string; kind: 'missing' | 'directory' | 'outside-repository' | 'read-error' | 'not-text' }> = [];
  for (const item of ordered) {
    if (item.kind === 'text') {
      items.push({ label: 'provided text', body: item.value });
      continue;
    }
    const result = readReferencedFile?.(item.value) ?? { kind: 'read-error' as const };
    if (result.kind === 'ok') items.push({ label: item.value, body: result.contents });
    // ⭐ `P4b` — 이미지는 «실패가 아니다». 종전엔 리더가 not-text 로 돌려줘 여기서 failed 로 갔다.
    //   `body` 에는 짧은 표지만 두고 픽셀은 image 로 따로 실어 ContentBlock 으로 보낸다.
    else if (result.kind === 'image') items.push({
      label: item.value,
      // ⛔⭐⭐ 「보냈다」고 «쓰지 않는다» — 이 표지는 «로드 시점»에 만들어지고, 실제 전송은
      //   백엔드가 image 를 광고할 때만 일어난다(`acp-reviewer`). 종전 문면(*"아래 이미지 블록으로
      //   함께 보냈다"*)은 미지원 백엔드에서 ***안 보낸 것을 보냈다고 말해***, 모델이 「봤다」를
      //   전제한 리뷰를 완료로 내게 만든다(`#7486` 리뷰 must-fix — 오늘 이 창이 반복해 만난 형태).
      //   ⇒ 사실만 적는다: 이것은 이미지이고, 받는 백엔드에서만 실린다.
      body: `[image ${result.mimeType} · ${base64ByteLength(result.data)} bytes — 이미지 참조다. 이미지를 받는 백엔드에서만 함께 실린다]`,
      image: { mimeType: result.mimeType, data: result.data },
    });
    else failed.push({ path: item.value, kind: result.kind });
  }
  return { items, failed, source: 'provided', sourcePaths: ordered.filter((item) => item.kind === 'file').map((item) => item.value) };
}

export function reviewerContextOutput(loaded: LoadedReviewerContext, decomposition?: DecompositionLookupResult) {
  const budget = budgetReviewerContext(loaded.items);
  return {
    reviewerContextLoaded: loaded.items.length,
    reviewerContextFailed: loaded.failed.length,
    reviewerContextFailures: loaded.failed,
    reviewerContextSource: loaded.source,
    reviewerContextSourcePaths: loaded.sourcePaths,
    ...(decomposition ? {
      decompositionContextStatus: decomposition.status,
      ...(decomposition.runId ? { decompositionContextRunId: decomposition.runId } : {}),
      ...(decomposition.reason ? { decompositionContextReason: decomposition.reason } : {}),
    } : {}),
    ...(budget.truncated ? {
      reviewerContextTruncated: true,
      reviewerContextShownChars: budget.shownChars,
      reviewerContextTotalChars: budget.totalChars,
      reviewerContextFullyIncluded: budget.fullyIncludedItems,
      reviewerContextPartiallyIncluded: budget.truncatedItems,
      reviewerContextOmitted: budget.omittedItems,
    } : {}),
  };
}

function renderDecompositionContextStatus(lookup: DecompositionLookupResult): string {
  if (lookup.status === 'found') return ` Decomposition context: loaded from run ledger${lookup.runId ? ` for ${lookup.runId}` : ''}.`;
  if (lookup.status === 'not-sharded') return ` Decomposition context: not sharded${lookup.runId ? ` (${lookup.runId})` : ''}; review unchanged.`;
  if (lookup.status === 'incomplete') return ` Decomposition context: incomplete (${lookup.reason ?? 'missing shard decomposition data'}); review continues without shard context.`;
  if (lookup.status === 'failed') return ` Decomposition context: unavailable (${lookup.reason ?? 'read failure'}); review continues without shard context.`;
  return ` Decomposition context: absent (${lookup.reason ?? 'no decomposition data'}); review continues without shard context.`;
}

export function renderReviewerContextStatus(loaded: LoadedReviewerContext, decomposition?: DecompositionLookupResult): string {
  const failures = loaded.failed.map(({ path, kind }) => `- ${path}: ${kind}`).join('\n');
  const budget = budgetReviewerContext(loaded.items);
  const truncation = budget.truncated
    ? ` Context budget-truncated: ${budget.shownChars}/${budget.totalChars} chars shown; ${budget.fullyIncludedItems} fully included, ${budget.truncatedItems} truncated, ${budget.omittedItems} omitted; unseen context is unverified, not evidence of missing files.`
    : '';
  const source = loaded.source === 'pr-diff-files'
    ? ` Source: ${loaded.sourcePaths.length} PR diff file(s) selected because no --context or --context-text was provided: ${loaded.sourcePaths.join(', ') || '(none)'}.`
    : '';
  const decompositionStatus = decomposition ? renderDecompositionContextStatus(decomposition) : '';
  const labels = loaded.items.map(({ label }) => `- ${label}`).join('\n');
  return `Reviewer context: ${loaded.items.length} loaded, ${loaded.failed.length} not loaded.${source}${truncation}${decompositionStatus}${labels ? `\n${labels}` : ''}${failures ? `\n${failures}` : ''}`;
}
