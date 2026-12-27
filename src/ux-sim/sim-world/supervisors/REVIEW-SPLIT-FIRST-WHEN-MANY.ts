import { fixtureConfigRoot } from './fixture-config-root.js';
// REVIEW-SPLIT-FIRST-WHEN-MANY — SimKit proof (12-22 · PR 50541 50564 50672 50719 50727 shape):
// Drives the real hand door `runSelfReviewCliCommand` (fake gh ⊕ queued reviews only) over the real policies:
//   1. r1 with 5 cores (>4) → first line to the author is «나눠서 다시 내라», findings are grouped by shared meaning, and it does not block.
//   2. Re-review of the same r1 head (restart / r1-repeat) → still advises «나눠서 다시 내라» with no duplicate r1-eval ledger row.
//   3. r1 with 4 cores (<=4) → no «나눠서 다시 내라» first line.
//   4. r2 gate round → no «나눠서 다시 내라» first line.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { parseReviewResult, type ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { loadR1EvalPolicy } from '../../../kit/review-loop/r1-eval.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const MANY_CORES = [
  '잠금 없이 원장 파일을 동시에 갱신해 경합이 발생한다',
  '원장 파일 잠금 해제 전 다른 틱이 기록을 덮어쓴다',
  '재시작 후 상태 전이 커서가 초기화되어 중복 실행된다',
  '재시작 시 상태 전이 기록을 읽지 않고 건너뛴다',
  '외부 저장소 쓰기 권한 검사가 빠져 있다',
];
const EDGE_REJECT = 'README 문구가 바뀐 동작을 설명하지 않는다';
const head = (c: string) => c.repeat(40);
const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(detail).slice(0, 4000) });
const verdictFail = (mustFix: string[]): ReviewResult => ({ verdict: 'fail', mustFix, shouldFix: [], reviewed: true });
const delta = (rows: string[], musts: string[]): ReviewResult => ({
  ...parseReviewResult(['VERDICT: FAIL', 'MUST-FIX:', ...musts.map(m => `- ${m}`), 'REQUIREMENTS:', ...rows.map(r => `- ${r}`)].join('\n')),
  reviewed: true,
});

async function reviewRound(root: string, pr: number, roundHead: string, review: ReviewResult) {
  const prev = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const restoreConfig = fixtureConfigRoot(root);
  try {
    const h = harness({ reviews: [review] });
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (args[0] === 'pr' && args[1] === 'comment') return { status: 0, stdout: '', stderr: '' };
      const res = gh(args, timeout);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0) {
        return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout || '{}'), ...(res.stdout.includes('headRefOid') ? { headRefOid: roundHead } : {}) }) };
      }
      return res;
    };
    const out = await runSelfReviewCliCommand([String(pr)], { ...OPTS, model: REVIEW_FIXTURE_MODEL, full: true, noContextPack: true }, h.deps);
    const saved = (() => {
      try { return JSON.parse(readFileSync(join(root, 'review-results', `pr-${pr}-${roundHead.slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>; } catch { return null; }
    })();
    return { out, saved, reviewPrint: h.out.at(-1) ?? '', printed: h.out.join('\n'), errors: h.errs.join('\n') };
  } finally {
    restoreConfig();
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  }
}

export async function runSplitFirstWhenMany(universeRoot: string): Promise<SimWorldScenarioOutcome> {
  const root = join(universeRoot, `split-first-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(root, 'review-results'), { recursive: true });
  const pol = loadR1EvalPolicy();
  const prMany = 50541;
  // 1. r1 with 5 cores (>4) + 1 edge: first line is «나눠서 다시 내라», grouped by meaning, and not blocked.
  const r1 = await reviewRound(root, prMany, head('a'), verdictFail([...MANY_CORES, EDGE_REJECT]));
  const firstLine = r1.reviewPrint.split('\n')[0] ?? '';
  if (!firstLine.startsWith('나눠서 다시 내라')) return fail('first line to author must start with «나눠서 다시 내라»', { firstLine, reviewPrint: r1.reviewPrint });
  if (!r1.printed.includes('묶음 1') || !r1.printed.includes('묶음 2')) {
    return fail('findings must be grouped into meaning-based bundles', { printed: r1.printed });
  }
  if (r1.out.failed !== 0 || r1.saved?.verdict !== 'fail' || (r1.saved?.mustFix as unknown[] | undefined)?.length !== 5) {
    return fail('split-first must be advisory only (never block or drop cores)', { out: r1.out, saved: r1.saved, errors: r1.errors });
  }
  const r1Eval = r1.saved?.r1Eval as { splitGroups?: unknown[] } | undefined;
  if (!r1Eval?.splitGroups || r1Eval.splitGroups.length < 2 || r1Eval.splitGroups.length >= MANY_CORES.length) {
    return fail('r1Eval.splitGroups expected 2..4 meaning groups', r1Eval);
  }

  // 2. Restart / re-review on the same r1 head (r1-repeat): still advises «나눠서 다시 내라», no duplicate r1-eval ledger row.
  const repeat = await reviewRound(root, prMany, head('a'), delta(MANY_CORES.map((_, i) => `DELTA-FINDING ${i + 1}: OPEN | x.ts:${i + 1} still open`), []));
  if (!(repeat.reviewPrint.split('\n')[0] ?? '').startsWith('나눠서 다시 내라')) return fail('r1-repeat lost split-first first line', { r1Door: repeat.saved?.r1Door, reviewPrint: repeat.reviewPrint, errors: repeat.errors });
  const ledgerRows = readFileSync(join(root, pol.ledger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind: string; pr: number });
  if (ledgerRows.filter(r => r.kind === 'r1-eval' && r.pr === prMany).length !== 1) return fail('r1-repeat wrote duplicate r1-eval row', ledgerRows);

  // 3. r2 gate round: no split-first advice.
  const r2 = await reviewRound(root, prMany, head('b'), delta(['DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: FIXED', 'DELTA-FINDING 3: OPEN', 'DELTA-FINDING 4: OPEN', 'DELTA-FINDING 5: OPEN'], []));
  if (r2.printed.includes('나눠서 다시 내라')) return fail('gate round must not print split-first advice', r2.printed);

  // 4. PR with <= 4 cores: no split-first advice.
  const rSmall = await reviewRound(root, 50542, head('c'), verdictFail(MANY_CORES.slice(0, 4)));
  if (rSmall.printed.includes('나눠서 다시 내라')) return fail('<= 4 cores must not trigger split-first advice', rSmall.printed);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SPLIT-FIRST-WHEN-MANY',
  title: 'First-round reviews with >4 cores advise «나눠서 다시 내라» on line 1 and group findings by meaning without blocking',
  async run(ctx) { return runSplitFirstWhenMany(ctx.universeRoot); },
}];
