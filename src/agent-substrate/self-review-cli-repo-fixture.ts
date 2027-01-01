import { tierModel } from '../llm/model-defaults.js';
import type { ReviewResult } from './pr-reviewer.js';
import type { SelfReviewCliDeps, SelfReviewCliOpts } from './self-review-cli.js';

export interface Emitted { event: string; data: Record<string, unknown>; level: string | undefined }

export const HEAD_NORMAL = '0123456789abcdef0123456789abcdef01234567';
export const BASE_NORMAL = 'aaaabbbbccccddddeeeeffff0000111122223333';
export const HEAD_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
export const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
export const HEAD_C = 'cccccccccccccccccccccccccccccccccccccccc';
export const HEAD_D = 'dddddddddddddddddddddddddddddddddddddddd';
export const REVIEW_FIXTURE_MODEL = tierModel('best', 'openai-codex');

export function harness(o: {
  /** PR head 저장소 소유자(포크 오탐 테스트용). 기본 = 로컬 origin 소유자와 동일. */
  headOwner?: string;
  /** PR head 저장소 이름(같은 소유자의 다른 저장소 오탐 테스트용). 기본 elanous-agent. */
  headRepoName?: string;
  /** PR 의 `url`(호스트 판별용 · GHE 오탐 테스트). 기본 github.com. */
  prUrl?: string;
  /** ⭐ base OID. **기본은 존재**(= 프로덕션 기본인 SHA 고정 diff 경로를 탄다).
   *  `null` 을 주면 없는 것으로 취급해 **head-sandwich 폴백**을 검증한다. */
  baseRefOid?: string | null;
  review?: ReviewResult;
  reviews?: ReviewResult[];
  makeAcpLlmErrorByBackend?: Partial<Record<string, Error>>;
  reviewErrorByAcpBackend?: Partial<Record<string, Error>>;
  /** The API reviewer's review throws this (GLM fallback failure path). */
  reviewErrorForApi?: Error;
  ghDiff?: { status: number | null; stdout: string; stderr: string };
  prView?: { status: number | null; stdout: string; stderr: string };
  /** REVIEW-NO-SILENT-GLM-FALLBACK — model the fake ACP session reports after a completed turn.
   *  Default = the requested alias, else the backend id (a fake that answers as asked); `null` = reports nothing. */
  acpRespondedModel?: string | null;
} = {}) {
  const emitted: Emitted[] = [];
  const sinks: string[] = [];
  const out: string[] = [];
  const errs: string[] = [];
  let apiLlmMade = 0;
  const apiModels: string[] = [];
  const apiOptions: Array<Parameters<SelfReviewCliDeps['makeApiLlm']>[1]> = [];
  let acpLlmMade = 0;
  const acpLlmOpts: Array<{ backend: string; model?: string; timeoutMs: number; cwd?: string }> = [];
  const phaseIntents: string[] = [];
  const reviewInputs: Parameters<SelfReviewCliDeps['reviewPullRequest']>[0][] = [];
  const reviewLlms: Parameters<SelfReviewCliDeps['reviewPullRequest']>[1][] = [];
  // The fake API transport reports its responder when called, as streamLLM's onResolvedProvider does.
  let reportApiResponder: (() => void) | undefined;
  const apiLlm = async () => { reportApiResponder?.(); return 'api'; };
  const acpLlms: Array<(prompt: string, images?: readonly import('./pr-reviewer.js').ReviewImage[]) => Promise<string>> = [];
  const acpBackendByLlm = new Map<(prompt: string, images?: readonly import('./pr-reviewer.js').ReviewImage[]) => Promise<string>, string>();
  let clock = 1000;
  const reviews = [...(o.reviews ?? (o.review ? [o.review] : []))];
  const deps: SelfReviewCliDeps = {
    gh: (args) => {
      if (args[1] === 'diff') return o.ghDiff ?? { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        return o.ghDiff ?? { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      }
      if (o.prView) return o.prView;
      const jsonIdx = args.indexOf('--json');
      const fields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map(f => f.trim()).filter(Boolean) : [];
      const full: Record<string, unknown> = {
        title: 'PR 제목', body: '', isCrossRepository: false, headRefOid: HEAD_NORMAL, headRefName: 'feature/review', baseRefName: 'main',
        headRepositoryOwner: { login: o?.headOwner ?? 'joosung80' },
        headRepository: { name: o?.headRepoName ?? 'elanous-agent' },
        url: o?.prUrl ?? 'https://github.com/joosung80/elanous-agent/pull/5502',
        ...(o?.baseRefOid === null ? {} : { baseRefOid: o?.baseRefOid ?? BASE_NORMAL }),
      };
      const picked: Record<string, unknown> = {};
      for (const f of fields) if (f in full) picked[f] = full[f]!;
      return { status: 0, stdout: JSON.stringify(picked), stderr: '' };
    },
    reviewPullRequest: async (input, llm) => {
      phaseIntents.push(input.phaseIntent);
      reviewInputs.push(input);
      reviewLlms.push(llm);
      const backend = acpBackendByLlm.get(llm);
      if (backend && o.reviewErrorByAcpBackend?.[backend]) throw o.reviewErrorByAcpBackend[backend];
      if (llm === apiLlm && o.reviewErrorForApi) throw o.reviewErrorForApi;
      try { await llm('prompt'); } catch { /* the queued fixture decides the outcome */ }
      return reviews.shift() ?? { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
    },
    renderReview: () => 'rendered',
    makeApiLlm: (model, options) => {
      apiLlmMade++; apiModels.push(model); apiOptions.push(options);
      reportApiResponder = () => options?.onResolved?.('fake-api', model);
      return apiLlm;
    },
    defaultAcpReviewer: () => ({ backend: 'codex' }),
    makeAcpLlm: (opts) => {
      acpLlmMade++;
      const { onResolved, onOpenedFiles, ...recorded } = opts;
      acpLlmOpts.push(recorded);
      if (o.makeAcpLlmErrorByBackend?.[opts.backend]) throw o.makeAcpLlmErrorByBackend[opts.backend];
      const reported = o.acpRespondedModel === null ? undefined : o.acpRespondedModel ?? opts.model ?? opts.backend;
      const acpLlm = async () => { onResolved?.(`acp:${opts.backend}`, reported); onOpenedFiles?.([]); return 'acp'; };
      acpLlms.push(acpLlm);
      acpBackendByLlm.set(acpLlm, opts.backend);
      return acpLlm;
    },
    registerSink: async (s) => { sinks.push(s); },
    log: (event, data, opts) => emitted.push({ event, data: data as Record<string, unknown>, level: opts?.level }),
    info: (t) => out.push(t),
    error: (t) => errs.push(t),
    print: (t) => out.push(t),
    now: () => (clock += 25),
    envModel: () => REVIEW_FIXTURE_MODEL,
    cpuMs: () => 0,
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  return { deps, emitted, sinks, out, errs, phaseIntents, reviewInputs, reviewLlms, apiLlm, apiModels, apiOptions, acpLlms, acpLlmOpts, made: () => ({ api: apiLlmMade, acp: acpLlmMade }) };
}

export const OPTS: SelfReviewCliOpts = { intent: '수용기준 X', reviewerMix: null };

// Reuse the same repository identity in CLI fixtures with custom gh transports.
export const fixtureSource = JSON.parse(harness().deps.gh(
  ['pr', 'view', '--json', 'headRepositoryOwner,headRepository,url'], 0,
).stdout) as { headRepositoryOwner: { login: string }; headRepository: { name: string }; url: string };
