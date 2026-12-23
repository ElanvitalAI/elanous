import { afterEach, beforeEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { tierModel } from '../llm/model-defaults.js';
import type { ReviewResult } from './pr-reviewer.js';
import type { SelfReviewCliDeps, SelfReviewCliOpts } from './self-review-cli.js';

export function isolateReviewState(): { root: string } {
  const state = { root: '' };
  let previousStateRoot: string | undefined;
  beforeEach(() => {
    previousStateRoot = process.env.ELANOUS_STATE_DIR;
    const tempRoot = tmpdir();
    // Mission capsules can set TMPDIR under the operational instance, where ledger writes are refused.
    state.root = mkdtempSync(join(isInsideOpsRoot(tempRoot) ? '/tmp' : tempRoot, 'elanous-self-review-test-state-'));
    process.env.ELANOUS_STATE_DIR = state.root;
  });
  afterEach(() => {
    if (previousStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousStateRoot;
    rmSync(state.root, { recursive: true, force: true });
  });
  return state;
}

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
    // ⭐ gh 대역은 **요청한 필드만** 돌려준다(리뷰 규율 · Goodhart 차단).
    //   종전 대역은 args 와 무관하게 title+body 를 항상 줬다 — 그래서 프로덕션이 `--json title` 로
    //   되돌아가(=body 를 **요청하지 않아**) 기능이 죽어도 테스트가 통과했다(제거-실증으로 확인).
    //   실제 gh 처럼 `--json` 목록을 파싱해 그 키만 실어 보내면 요청 누락이 즉시 잡힌다.
    gh: (args) => {
      if (args[1] === 'diff') return o.ghDiff ?? { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      // ⭐ SHA 고정 diff(`gh api repos/O/R/compare/<base>...<head>`) — 프로덕션 **기본 경로**다.
      //    내용은 `pr diff` 대역과 같게 둔다(경로가 바뀌어도 내용 기반 단정이 유지되게).
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        return o.ghDiff ?? { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      }
      if (o.prView) return o.prView;
      const jsonIdx = args.indexOf('--json');
      const fields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map(f => f.trim()).filter(Boolean) : [];
      // ⭐ headRepositoryOwner 는 **포크·타인 PR 판별**에 쓰인다(2026-07-30 · 리뷰 must-fix).
      //    기본값은 로컬 origin 소유자와 같게 둔다(= 내 PR). 포크 사례는 개별 테스트가 덮어쓴다.
      const full: Record<string, unknown> = {
        title: 'PR 제목', body: '', isCrossRepository: false, headRefOid: HEAD_NORMAL, headRefName: 'feature/review', baseRefName: 'main',
        headRepositoryOwner: { login: o?.headOwner ?? 'joosung80' },
        // ⭐ **저장소 전체 식별자**로 비교한다 — owner 만 보면 같은 소유자의 다른 저장소를 통과시킨다.
        headRepository: { name: o?.headRepoName ?? 'elanous-agent' },
        // ⭐ `url` 은 **PR 이 어느 호스트의 것인지**를 준다(6R must-fix) — `GH_HOST` 로 GHE 를 볼 수 있다.
        url: o?.prUrl ?? 'https://github.com/joosung80/elanous-agent/pull/5502',
        // ⭐ 기본 존재 — `null` 을 명시하면 폴백 경로를 탄다.
        ...(o?.baseRefOid === null ? {} : { baseRefOid: o?.baseRefOid ?? BASE_NORMAL }),
      };
      // ⛔ 값이 객체(headRepositoryOwner·headRepository)도 있으므로 unknown 이다(리뷰 must-fix).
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
      // Like the real reviewer, the transport runs before a verdict exists (so responder reports fire).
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
      // `onResolved` is the production seam's callback, not a reviewer option — keep recorded options comparable.
      const { onResolved, ...recorded } = opts;
      acpLlmOpts.push(recorded);
      if (o.makeAcpLlmErrorByBackend?.[opts.backend]) throw o.makeAcpLlmErrorByBackend[opts.backend];
      const reported = o.acpRespondedModel === null ? undefined : o.acpRespondedModel ?? opts.model ?? opts.backend;
      const acpLlm = async () => { onResolved?.(`acp:${opts.backend}`, reported); return 'acp'; };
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
    // Resolve a fixed provider tier so the ambient config cannot change these review fixtures.
    envModel: () => REVIEW_FIXTURE_MODEL,
    // ⛔ 기본은 원장에 없는 PR — 기존 시험이 실원장을 치지 않게 한다. 찾은 경우는 개별 테스트가 덮는다.
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  return { deps, emitted, sinks, out, errs, phaseIntents, reviewInputs, reviewLlms, apiLlm, apiModels, apiOptions, acpLlms, acpLlmOpts, made: () => ({ api: apiLlmMade, acp: acpLlmMade }) };
}

export const OPTS: SelfReviewCliOpts = { intent: '수용기준 X', reviewerMix: null };

// Reuse the same repository identity in CLI fixtures with custom gh transports.
export const fixtureSource = JSON.parse(harness().deps.gh(
  ['pr', 'view', '--json', 'headRepositoryOwner,headRepository,url'], 0,
).stdout) as { headRepositoryOwner: { login: string }; headRepository: { name: string }; url: string };
