// SIM-WORLD supervisors · REVIEW-DELTA-NET-BASIS (REVIEW-INPUT-SLIM-ROOT CORE · 대표 12-19 08:2x).
// 실측(12-19): #48123 r1d · #48137 r1h 의 델타 리뷰가 지난 라운드 PR 코드를 뺀 «제거»를 회귀로 판정했다(main 엔 없던 코드 · 함정 156) ·
// #48113 의 이월 must 가 CORE/EDGE 분할로 대상 코드가 PR 에서 빠진 뒤에도 «기존 실패 미해소»로 남았다(함정 161).
// Proof through the real review entry (`runSelfReviewCliCommand`) on a real temp git repo, with the real prompt assembler
// (`reviewPullRequest` → buildReviewPrompt). Only the LLM is a fake boundary, a reviewer that USES the clues and judges by evidence:
//   · a deletion in the diff is a regression unless the prompt marks that file's deletions as «main 에 없음» (함정 156)
//   · a carried prior is FIXED only when the prompt gives its scope-removed clue AND the defect body (/*defect*/) is not
//     still in the head's diff lines (added or context) — a rename that keeps the defect stays OPEN (리뷰 #48155 r1 must 1)
// Variants (the r1 head adds `probeScript` /*defect*/ → saved FAIL citing `probeScript`):
//   split   — the next head moves `probeScript` out (EDGE split) → clue given · prior FIXED · withdrawal clue · PASS
//   rename  — the next head renames it to `probeCheckout` with the defect → clue given but prior stays OPEN → FAIL (carry kept)
//   move    — the next head returns gate.ts to main and moves `probeScript` with its defect to src/probe.ts: the prior is NOT
//             excluded as out-of-scope (gate.ts was a PR file at the reviewed head) — it carries a file clue and stays OPEN → FAIL
//             (리뷰 #48155 r1b) · REVIEW-CARRY-MUST-OWN-FILES (never-PR main files) stays excluded
//   move-unread — move, with the reviewed head's PR-own diff unreadable (fault injected): unmeasured → the prior stays with an
//             «미측정» clue and stays OPEN (리뷰 #48155 r1c)
//   mainfix — r1 edits main's `return 1;` and the next head deletes the edited line: the withdrawal is shown only as a clue with the
//             «main 대비 동작으로 판정» rule — never «회귀 아님» (리뷰 #48155 r1 must 2)
// No shadow mode — this is the live review path.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const pr = '48123';
const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
const PRIOR_MUST = '`probeScript`가 `src/gate.ts`에서 checkout 과 node_modules 를 따로 골라 잘못된 ready 를 낸다.';

export type NetBasisVariant = 'split' | 'rename' | 'mainfix' | 'move' | 'move-unread';

function repoFixture(root: string, variant: NetBasisVariant) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (args: string[], timeout: number) => {
    // `-C <dir>` from the review code is honoured as given; otherwise the fixture repository is the cwd.
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  const run = (...args: string[]) => {
    const result = git(args, 10_000);
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  const commit = (message: string) => { run('add', '-A'); run('commit', '-qm', message); return run('rev-parse', 'HEAD'); };
  const write = (lines: string[]) => writeFileSync(join(repo, 'src/gate.ts'), [...lines, ''].join('\n'));
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Review Fixture');
  run('config', 'user.email', 'review@example.test');
  run('config', 'remote.origin.url', '.');
  const keep = ['export function keep(): number {', '  return 1;', '}'];
  write(keep);
  const base = commit('main');
  run('update-ref', 'refs/remotes/origin/main', base);
  run('switch', '-qc', 'topic');
  const probe = (name: string) => [`export function ${name}(checkout: string, modules: string): string {`,
    '  return `${checkout}:${modules}`; /*defect*/', '}'];
  const verdict = ['export function readinessVerdict(ok: boolean): string {', "  return ok ? 'ready' : 'not-ready';", '}'];
  if (variant === 'mainfix') {
    write(['export function keep(): number {', '  return 2; // tuned', '}', ...probe('probeScript')]);
    const oldHead = commit('r1: tune keep + probe');
    write(['export function keep(): number {', '}', ...probe('probeScript')]);
    return { git, run, base, oldHead, newHead: commit('r2: drop the tuned return') };
  }
  if (variant === 'move' || variant === 'move-unread') {
    write([...keep, ...probe('probeScript')]);
    const oldHead = commit('r1: probe in gate.ts');
    write(keep); // gate.ts back to main: the PR no longer changes it
    writeFileSync(join(repo, 'src/probe.ts'), [...probe('probeScript'), ''].join('\n'));
    return { git, run, base, oldHead, newHead: commit('move probe to its own file (defect kept)') };
  }
  write([...keep, ...probe('probeScript'), 'export function edgeRepair(host: string): string {', '  return `repair ${host}`;', '}']);
  const oldHead = commit('r1: readiness probe + edge repair');
  write(variant === 'split' ? [...keep, ...verdict] : [...keep, ...probe('probeCheckout'), ...verdict]);
  return { git, run, base, oldHead, newHead: commit(variant === 'split' ? 'CORE only: probe moves to the EDGE PR' : 'rename probe') };
}

/** The fake reviewer boundary — strict on deletions and stubborn on priors (the two traps the repair closes). */
function strictReviewer(prompts: string[]) {
  return async (prompt: string): Promise<string> => {
    prompts.push(prompt);
    const diff = prompt.slice(prompt.lastIndexOf('## PR diff'));
    const deletedFiles = new Set<string>();
    let file = '';
    for (const line of diff.split('\n')) {
      const header = /^diff --git a\/(\S+) b\//.exec(line);
      if (header) { file = header[1]!; continue; }
      if (line.startsWith('-') && !line.startsWith('--- ') && /\w{4}/.test(line)) deletedFiles.add(file);
    }
    const regressions = [...deletedFiles].filter(f => !new RegExp(`- ${f.replace(/[.]/g, '\\.')}: 지운 \\d+줄 모두 main 에 없음`).test(prompt));
    // the defect body still at the head = an added or unchanged (context) line carries it
    const addsDefect = diff.split('\n').some(line => (line.startsWith('+') || line.startsWith(' ')) && line.includes('/*defect*/'));
    const priors = [...new Set([...prompt.matchAll(/앞 지적\(직전 head must #(\d+)\)[^\n]*/g)].map(m => m[0]))];
    const rows = priors.map(row => {
      const n = /#(\d+)/.exec(row)![1];
      return row.includes('[단서: ') && !addsDefect
        ? `- DELTA-FINDING ${n}: FIXED | scope-removed: src/gate.ts 에서 대상 코드가 빠짐`
        : `- DELTA-FINDING ${n}: OPEN | src/gate.ts 에 /*defect*/ 본문이 남음`;
    });
    const open = rows.some(row => row.includes(': OPEN'));
    const must = regressions.map(f => `- [NEW-CORRECTNESS] \`${f}\` 의 기존 함수 삭제는 회귀다.`);
    return [
      `VERDICT: ${must.length || open ? 'FAIL' : 'PASS'}`,
      'MUST-FIX:', ...must,
      'REQUIREMENTS:', ...rows,
      ...(must.length ? ['MOCK-FIRST-CLASSIFICATION:', ...regressions.map(f => `- CODE-DEFECT: \`${f}\` 의 기존 함수 삭제는 회귀다.`)] : []),
    ].join('\n');
  };
}

export async function runNetBasisFixture(root: string, variant: NetBasisVariant = 'split') {
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousConfigDir = getElanousConfigDirOverride();
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(join(root, 'config'), 'programmatic');
  try {
    const results = join(effectiveInstanceRoot(), 'review-results');
    mkdirSync(results, { recursive: true });
    const fx = repoFixture(root, variant);
    writeFileSync(join(results, 'baseline.json'), JSON.stringify({
      pr, headCommit: fx.oldHead, reviewed: true, verdict: 'fail', mustFix: [PRIOR_MUST],
      findings: [{ text: PRIOR_MUST, class: 'core', file: 'src/gate.ts' }], reviewInputChars: 10_000, reviewDurationMs: 30_000,
    }));
    const h = harness({ baseRefOid: fx.base });
    // move-unread: the reviewed head's PR-own diff cannot be read (merge-base and compare refuse it) — unmeasured, not «not a PR file»
    const unread = variant === 'move-unread';
    h.deps.git = (args, timeout) => {
      if (args[0] === 'ls-remote') return ok(`${fx.newHead}\t${args[2] ?? 'refs/heads/feature/review'}\n`);
      if (unread && args[0] === 'merge-base' && args.includes(fx.oldHead)) return { status: 1, stdout: '', stderr: 'injected' };
      return fx.git(args, timeout);
    };
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (unread && args[0] === 'api' && args[1]?.includes(`/${fx.base}...${fx.oldHead}`)) return { status: 1, stdout: '', stderr: 'injected' };
      if (args[0] === 'api' && args[1]?.includes('/compare/')) {
        const delta = args[1].includes(`/${fx.oldHead}...`);
        const left = delta ? fx.oldHead : fx.base;
        if (args.includes('Accept: application/vnd.github.diff')) return ok(fx.run('diff', `${left}...${fx.newHead}`));
        return ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: left }, ahead_by: 1,
          commits: [{ sha: fx.newHead, parents: [{ sha: fx.oldHead }] }] }));
      }
      const result = gh(args, timeout);
      return args[0] === 'pr' && args[1] === 'view' && result.status === 0
        ? ok(JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: fx.newHead })) : result;
    };
    const prompts: string[] = [];
    const llm = strictReviewer(prompts);
    const harnessReview = h.deps.reviewPullRequest;
    h.deps.reviewPullRequest = async (input, transport) => {
      // the harness transport reports the responding model (REVIEW-NO-SILENT-GLM-FALLBACK); the verdict comes from the real assembler
      await harnessReview(input, transport);
      return reviewPullRequest(input, llm);
    };
    const outcome = await runSelfReviewCliCommand([pr], {
      ...OPTS, json: true, noContextPack: true, model: REVIEW_FIXTURE_MODEL, sinceReview: fx.oldHead,
    }, h.deps);
    return {
      failed: outcome.failed, result: outcome.results[0] as Record<string, unknown> | undefined, prompts,
      scopeClues: h.emitted.filter(row => row.event === 'review.carried-scope-clue').map(row => row.data),
      withdrawals: h.emitted.filter(row => row.event === 'review.delta-withdrawals').map(row => row.data),
    };
  } finally {
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousConfigDir) setElanousConfigDir(previousConfigDir, 'programmatic');
    else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-NET-BASIS',
  title: 'Delta review judges against main: a withdrawn earlier-round change is no regression and a prior whose code left the PR is scope-removed',
  run: async ctx => {
    const root = (v: string) => join(ctx.universeRoot, `net-basis-${v}-${ctx.seed}-${ctx.engine}`);
    const split = await runNetBasisFixture(root('split'), 'split');
    const rename = await runNetBasisFixture(root('rename'), 'rename');
    const mainfix = await runNetBasisFixture(root('mainfix'), 'mainfix');
    const move = await runNetBasisFixture(root('move'), 'move');
    const unread = await runNetBasisFixture(root('move-unread'), 'move-unread');
    const p = (o: typeof split) => o.prompts[0] ?? '';
    const musts = (o: typeof split) => (Array.isArray(o.result?.mustFix) ? o.result.mustFix : []) as string[];
    const checks: Array<[string, boolean]> = [
      ['split: one model call through the real assembler', split.prompts.length === 1],
      ['split: interdiff deletion reached the reviewer', /\n-export function probeScript/.test(p(split))],
      ['split: withdrawal clue against main', p(split).includes('- src/gate.ts: 지운') && p(split).includes('(철회 단서 · main 대비 동작으로 판정)')],
      ['split: net-basis rule in the prompt', p(split).includes('판정 기준 = main 대비 PR 순변경')],
      ['split: prior still listed with its scope clue', p(split).includes('앞 지적(직전 head must #1)') && p(split).includes('[단서: 지적 대상 `probeScript`')],
      ['split: clue observed', split.scopeClues.length === 1 && split.scopeClues[0]?.n === 1],
      ['split: withdrawal observed', split.withdrawals.length === 1],
      ['split: verdict pass with no must', split.failed === 0 && split.result?.verdict === 'pass' && musts(split).length === 0],
      ['rename: prior listed with the clue', p(rename).includes('[단서: 지적 대상 `probeScript`')],
      ['rename: defect kept → carried OPEN FAIL', rename.result?.verdict === 'fail' && musts(rename).some(m => m.includes('probeScript'))],
      ['move: prior kept with the file clue', p(move).includes('앞 지적(직전 head must #1)') && p(move).includes('인용 파일 `src/gate.ts` 를 지금 head 의 PR 이 더는 고치지 않음')],
      ['move: defect moved with the code → carried OPEN FAIL', move.result?.verdict === 'fail' && musts(move).some(m => m.includes('probeScript'))],
      ['move-unread: unmeasured reviewed head keeps the prior with an unmeasured clue', p(unread).includes('앞 지적(직전 head must #1)')
        && p(unread).includes('(직전 head 의 PR 파일 목록 미측정)')],
      ['move-unread: carried OPEN FAIL', unread.result?.verdict === 'fail' && musts(unread).some(m => m.includes('probeScript'))],
      ['mainfix: deletion shown only as a clue', p(mainfix).includes('(철회 단서 · main 대비 동작으로 판정)') && !p(mainfix).includes('회귀 아님')],
      ['mainfix: rule lets the reviewer judge main behaviour', p(mainfix).includes('main 에 있던 동작이 이 PR 의 지금 head 에서 깨졌는지로 판정')],
    ];
    const failedChecks = checks.filter(([, okay]) => !okay).map(([name]) => name);
    return failedChecks.length
      ? { ok: false, reason: `net-basis: ${failedChecks.join(' · ')}`, diff: JSON.stringify({ split: split.result, rename: rename.result, prompt: p(split).slice(-4000) }) }
      : { ok: true };
  },
}];
