import type { Command } from 'commander';
import { join } from 'node:path';
import { getUserConfig } from '../user-config.js';
import type { ReviewResult } from '../agent-substrate/pr-reviewer.js';
import type { ReviewVerdict } from '../agent-mission/review-loop.js';

export interface AutoInitialReviewerDeps {
  reviewPullRequest: (
    input: { prDiff: string; phaseIntent: string; acceptance?: string },
    llm: (prompt: string) => Promise<string>,
  ) => Promise<Pick<ReviewResult, 'verdict' | 'mustFix' | 'shouldFix' | 'reviewed' | 'diffBudget'>>;
  reviewDiffBudgetObservation: (review: Pick<ReviewResult, 'diffBudget'>) => object;
  mapReviewToInjected: (r: Pick<ReviewResult, 'verdict' | 'mustFix' | 'shouldFix' | 'reviewed'>) => { verdict: ReviewVerdict; asks: string[] };
  log: (category: string, event: string, data?: Record<string, unknown>) => void;
  /** one gh call through the governed door (src/git-fs/gh-cli.ts runGhCliWithResult) · stdout · throws on failure */
  gh: (args: readonly string[], timeoutMs: number) => string;
  lookupPrGoalAcceptance: (prNumber: number) => { acceptance?: string; goalLoaded: boolean; acceptanceChars: number };
}

function parseAutoInitialReviewPrNumber(pr: string): number | undefined {
  const trimmed = pr.trim();
  if (!/^[0-9]+$/.test(trimmed)) return undefined;
  const n = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** L3 auto-initial-review — PR 문자열을 정수로 바꿀 수 있을 때만 공용 골 조회 심을 태운다. */
export async function runAutoInitialReview(
  pr: string,
  acpLLM: (prompt: string) => Promise<string>,
  deps: AutoInitialReviewerDeps,
): Promise<{ verdict: ReviewVerdict; asks: string[] } | null> {
  let diff = '';
  try {
    diff = deps.gh(['pr', 'diff', pr], 25000);
  } catch {
    return null;
  }
  if (!diff.trim()) return null;
  let intent = `PR ${pr}`;
  try {
    intent = deps.gh(['pr', 'view', pr, '--json', 'title', '-q', '.title'], 15000).trim() || intent;
  } catch { /* noop */ }

  let goalAcceptance: { acceptance?: string; goalLoaded: boolean; acceptanceChars: number } = {
    goalLoaded: false,
    acceptanceChars: 0,
  };
  const prNumber = parseAutoInitialReviewPrNumber(pr);
  if (prNumber !== undefined) {
    try {
      goalAcceptance = deps.lookupPrGoalAcceptance(prNumber);
    } catch {
      goalAcceptance = { goalLoaded: false, acceptanceChars: 0 };
    }
  }

  const rr = await deps.reviewPullRequest({
    prDiff: diff,
    phaseIntent: intent,
    ...(goalAcceptance.acceptance ? { acceptance: goalAcceptance.acceptance } : {}),
  }, acpLLM);
  deps.log('review-watch', 'review.done', {
    pr, source: 'auto-initial-review', verdict: rr.verdict, reviewed: rr.reviewed ?? false,
    mustFix: rr.mustFix.length, shouldFix: rr.shouldFix.length,
    ...deps.reviewDiffBudgetObservation(rr),
    goalLoaded: goalAcceptance.goalLoaded,
    acceptanceChars: goalAcceptance.acceptanceChars,
  });
  if (!rr.reviewed) return null; // 1차 리뷰 실패(fail-soft) → 발동 안 함(오판 방지)
  return deps.mapReviewToInjected(rr);
}

export function registerReviewWatch(agentCmd: Command): void {
  agentCmd
    .command('review-watch')
    .description('★ L3 standing 폴러 — opt-in 라벨(auto-review) 붙은 열린 PR 을 주기 폴링, 새 사람 리뷰 감지 시 review-loop 무인 발동. 관측=elanous logs --category review-watch')
    .option('--label <name>', 'opt-in 감시 라벨 (기본 auto-review)', 'auto-review')
    .option('--once', '1사이클만 실행하고 종료 (기본: interval 폴링 루프)')
    .option('--interval <sec>', '폴링 주기 초 (기본 300)', '300')
    .option('--max-triggers <n>', '사이클당 최대 발동 건수 (기본 1·codex rate limit)', '1')
    .option('--final-judge', '발동 시 ACP Claude Code 독립 심판(L2)까지', false)
    .option('--auto-merge', '심판 merge 판정 시 자동 squash-merge (opt-in 라벨 PR 한정)', false)
    .option('--no-verify-merge', 'G10 안전봉투 해제 — 자율머지 후 통합 회귀검증(tsc→revert PR) 안 함 (기본: 검증 on)')
    .option('--judge-rounds <n>', '심판 rework 최대 라운드 (기본 3)', '3')
    .option('--rework-backend <id>', 'rework 에이전트 백엔드 (기본: 설정 acp.reworkBackend, 없으면 codex)')
    .option('--auto-initial-review', '자동 초기리뷰어(§2b) — 리뷰 없는 라벨 PR 에 1차 리뷰(ACP Opus) 발동(사람 0 파이프라인)', false)
    .option('--dry-run', '발동 대신 감지만 로그 (안전 시연·커서 갱신 안 함)', false)
    .option('--context <path>', 'review-loop 리뷰어에게 그대로 전달할 저장소 내부 참고 자료 경로(반복 가능)', (value: string, previous: string[] = []) => [...previous, value])
    .option('--context-text <text>', 'review-loop 리뷰어에게 그대로 전달할 인라인 참고 자료(반복 가능)', (value: string, previous: string[] = []) => [...previous, value])
    .action(async (opts: Record<string, any>) => {
      delete process.env.OPENAI_API_KEY; // 구독 모드
      // logs.db 싱크·레거시 alias 관측은 agentCmd preAction 훅에서 중앙 배선(위).
      const { debug: watchDebug } = await import('../debug/log.js');
      // ★ in-flight lock(G10 안전봉투·2026-07-23·[[ROADMAP-elanous-is-all §2b]]) — cron/수동으로 review-watch
      //   프로세스가 겹쳐 뜨면 각자 runReviewLoop(codex rework+ACP 심판·수분 소요)을 동시 발동 → codex 미션
      //   rate limit 충돌·중복 rework. 파일락+pid liveness(mission-run-lock 재사용·stale 자동청소)로
      //   single-flight 보장. dry-run 은 발동 안 하므로(읽기만) 제외. release=exit 훅 + --once finally.
      let releaseWatchLock: (() => void) | null = null;
      if (opts.dryRun !== true) {
        const { acquireRunLock, releaseRunLock } = await import('../autopilot/mission-run-lock.js');
        const { elanousStateRoot } = await import('../autopilot/state-paths.js');
        // 상태 경로는 안정 식별자로 codex-mission 유지(코드는 agent-mission 로 리네임했으나 기존 락/DB 고아화 방지).
        const lockOpts = { baseDir: join(elanousStateRoot(), 'codex-mission', 'locks') };
        if (!acquireRunLock('review-watch', lockOpts)) {
          console.log('[review-watch] 이전 폴러가 진행 중 — skip (in-flight lock)');
          watchDebug.log('review-watch', 'lock-held', {});
          process.exit(0);
        }
        watchDebug.log('review-watch', 'lock-acquired', { pid: process.pid });
        releaseWatchLock = () => releaseRunLock('review-watch', lockOpts);
        process.once('exit', releaseWatchLock);
      }
      const [{ runPrReviewWatchCycle }, { reviewerContextArgs }] = await Promise.all([
        import('../agent-mission/pr-review-watch.js'),
        import('../agent-substrate/self-review-cli.js'),
      ]);
      const contextOrder = reviewerContextArgs(process.argv.slice(2));
      // ⛔ 한 사이클의 config는 이 스냅샷 하나만 쓴다 — judge·rework·depth가 같은 시점 값을 본다.
      const config = getUserConfig();
      const configuredJudgeBackend = config.acp.reviewBackend;
      const configuredReworkBackend = config.acp.reworkBackend;
      const configuredReviewDepth = config.autoReview?.depth;
      const reviewLoopOpts = {
        finalJudge: opts.finalJudge === true,
        autoMerge: opts.autoMerge === true,
        verifyMerge: opts.verifyMerge !== false, // G10 안전봉투 기본 on(--no-verify-merge 로 해제)
        judgeRounds: parseInt(opts.judgeRounds, 10),
        // ⛔ 같은 스냅샷을 다시 읽지 않는다 — 두 번 읽으면 사이에 config 가 바뀌었을 때 «한 사이클 안에서»
        //   서로 다른 값이 쓰인다(리뷰 should-fix · 2026-08-06).
        ...(configuredJudgeBackend ? { configuredJudgeBackend } : {}),
        ...(opts.reworkBackend ? { reworkBackend: opts.reworkBackend as string } : {}),
        ...(configuredReworkBackend ? { configuredReworkBackend } : {}),
        // 2계층 리뷰 무게 임계(config autoReview.depth) — heavy→2차 심판 강제.
        ...(configuredReviewDepth ? { depthConfig: configuredReviewDepth } : {}),
        ...(contextOrder.length > 0 ? { contextOrder } : {}),
      };
      // ★ 자동 초기리뷰어(§2b) — 리뷰 없는 라벨 PR 에 선택한 ACP 백엔드의 기본 모델로 1차 리뷰를 발동해
      //   injectedReview 로 review-loop 을 시작(사람이 첫 리뷰조차 안 함=사람 0). dry-run 이면 구성 안 함.
      let initialReviewer: ((pr: string) => Promise<{ verdict: import('../agent-mission/review-loop.js').ReviewVerdict; asks: string[] } | null>) | undefined;
      if (opts.autoInitialReview === true && opts.dryRun !== true) {
        const { reviewDiffBudgetObservation, reviewPullRequest } = await import('../agent-substrate/pr-reviewer.js');
        const { makeAcpReviewLLM, DEFAULT_REVIEW_BACKEND } = await import('../agent-substrate/acp-reviewer.js');
        const { mapReviewToInjected } = await import('../agent-mission/pr-review-watch.js');
        const { ghDoorText } = await import('../git-fs/gh-cli.js');
        const { lookupPrGoalAcceptance } = await import('../self-implement/run-ledger.js');
        const acpLLM = makeAcpReviewLLM({ cwd: process.cwd(), backend: configuredJudgeBackend ?? DEFAULT_REVIEW_BACKEND });
        initialReviewer = async (pr: string) => runAutoInitialReview(pr, acpLLM, {
          reviewPullRequest,
          reviewDiffBudgetObservation,
          mapReviewToInjected,
          log: (category, event, data) => watchDebug.log(category, event, data),
          gh: ghDoorText,
          lookupPrGoalAcceptance,
        });
      }
      const base = {
        label: opts.label as string,
        maxTriggers: parseInt(opts.maxTriggers, 10),
        reviewLoopOpts,
        ...(opts.autoInitialReview === true && initialReviewer ? { autoInitialReview: true, initialReviewer } : {}),
        // dry-run: 발동 대신 감지 로그만(커서 미갱신 위해 db 없이 no-op trigger 를 쓰되, 여기선 감지 관측이 목적).
        ...(opts.dryRun === true
          ? { trigger: async (pr: string) => { console.log(`[dry-run] 발동 대상 PR #${pr}`); return null; } }
          : {}),
      };
      const runCycle = async (): Promise<void | { error: import('../agent-mission/pr-review-watch.js').ReviewWatchGhErrorKind }> => {
        try {
          const out = await runPrReviewWatchCycle(base);
          const triggered = out.filter(o => o.status === 'triggered').length;
          console.log(`[review-watch] label=${opts.label} scanned=${out.length} triggered=${triggered}${opts.dryRun ? ' (dry-run)' : ''}`);
          for (const o of out) if (o.status === 'triggered') console.log(`  → #${o.pr}: ${o.result?.action ?? 'error'}`);
        } catch (e) {
          const { ReviewWatchGhError } = await import('../agent-mission/pr-review-watch.js');
          if (!(e instanceof ReviewWatchGhError)) throw e;
          const guidance = {
            auth: 'gh auth login 으로 GitHub 인증을 확인하세요.',
            'not-found': 'gh repo view 로 저장소 접근 권한과 현재 디렉터리를 확인하세요.',
            'missing-binary': 'gh CLI 설치와 PATH 를 확인하세요.',
            other: 'gh pr list 와 네트워크 상태를 확인하세요.',
          }[e.kind];
          console.error(`[review-watch] 목록 조회 실패 (${e.kind}): ${guidance}`);
          return { error: e.kind };
        }
      };
      if (opts.once === true) {
        let result: Awaited<ReturnType<typeof runCycle>>;
        try { result = await runCycle(); } finally { releaseWatchLock?.(); }
        process.exit(result ? 1 : 0);
      }
      // interval 폴링 루프 (standing). Ctrl-C 로 종료. 운영 cron 배선은 대표 몫. lock=exit 훅으로 해제.
      const intervalMs = parseInt(opts.interval, 10) * 1000;
      console.log(`[review-watch] standing 폴링 시작 — ${opts.interval}s 주기 (Ctrl-C 종료)`);
      // eslint-disable-next-line no-constant-condition
      while (true) {
        try { await runCycle(); } catch (e) { console.error(`[review-watch] 사이클 오류: ${(e as Error).message}`); }
        await new Promise(r => setTimeout(r, intervalMs));
      }
    });
}
