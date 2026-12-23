// REVIEW-PROJECTION-SECURITY-FIELD-1 — Real review entrypoint (`runSelfReviewCliCommand` + `reviewPullRequest`) SimKit proof:
//   - C1 (zero & nonzero): Every canonical `review-results/pr-<PR>-<head12>.json` carries explicit `securityFindings`
//     (`[]` when 0, items when >= 1) plus `ledgerId` and `reviewId` matching the committed `stage-ledger/review.jsonl` row.
//   - E1: Out-of-condition inputs (unreviewed failure `reviewed: false`, custom `--save` side artifact) preserve `origin/main` behavior.
import { fixtureSource } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { renderReview, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { fileReviewLedgerStore, projectReviewLedger, readJudgeReview } from '../../../kit/stage-ledger/review.js';
import { createReviewIndex } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function gitExec(cwd: string, args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function initFixtureRepo(repoDir: string, seed: number): { headZero: string; headOne: string; headErr: string } {
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  const mustGit = (...args: string[]) => {
    const r = gitExec(repoDir, args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  mustGit('init', '--initial-branch=main');
  mustGit('config', 'user.email', 'sim@example.invalid');
  mustGit('config', 'user.name', 'SimKit');
  writeFileSync(join(repoDir, 'src/app.ts'), `export const v = ${seed};\n`, 'utf8');
  mustGit('add', 'src/app.ts');
  mustGit('commit', '-m', 'base');

  writeFileSync(join(repoDir, 'src/app.ts'), `export const v = ${seed * 10 + 1};\n`, 'utf8');
  mustGit('add', 'src/app.ts');
  mustGit('commit', '-m', 'zero-sec');
  const headZero = mustGit('rev-parse', 'HEAD');

  writeFileSync(join(repoDir, 'src/app.ts'), `export const v = ${seed * 10 + 2};\n`, 'utf8');
  mustGit('add', 'src/app.ts');
  mustGit('commit', '-m', 'one-sec');
  const headOne = mustGit('rev-parse', 'HEAD');

  writeFileSync(join(repoDir, 'src/app.ts'), `export const v = ${seed * 10 + 3};\n`, 'utf8');
  mustGit('add', 'src/app.ts');
  mustGit('commit', '-m', 'err-case');
  const headErr = mustGit('rev-parse', 'HEAD');

  return { headZero, headOne, headErr };
}

export interface ReviewProjectionSeedReport {
  readonly zeroReviewId: string;
  readonly oneReviewId: string;
  readonly zeroFile: string;
  readonly oneFile: string;
  readonly auditFile: string;
  readonly ledgerResultCount: number;
}

export async function runReviewProjectionParity(
  root: string,
  seed: number,
): Promise<{ readonly ok: true; readonly report: ReviewProjectionSeedReport } | { readonly ok: false; readonly reason: string; readonly diff: string }> {
  const cfgDir = join(root, 'config');
  const repoDir = join(root, 'repo');
  mkdirSync(cfgDir, { recursive: true });
  const { headZero, headOne, headErr } = initFixtureRepo(repoDir, seed);

  const prZero = 9000 + seed * 10 + 1;
  const prOne = 9000 + seed * 10 + 2;
  const prErr = 9000 + seed * 10 + 3;
  const secText = `Unredacted API token printed to log in seed ${seed}`;

  const headsByPr = new Map<number, string>([
    [prZero, headZero],
    [prOne, headOne],
    [prErr, headErr],
  ]);

  let llmMode: 'zero' | 'one' | 'err' = 'zero';
  const simModel = 'sim-review-model';
  const deps: SelfReviewCliDeps = {
    reviewRepositoryPath: repoDir,
    gh(args) {
      const prNum = Number(args.find((a) => /^\d+$/.test(a)) ?? 0);
      const head = headsByPr.get(prNum) ?? headZero;
      if (args[1] === 'view') {
        return {
          status: 0,
          stderr: '',
          stdout: JSON.stringify({
            headRefOid: head, isCrossRepository: false, ...fixtureSource,
            headRefName: `HAND-AGY-10/pr-${prNum}`,
            baseRefName: 'main',
            title: `PR ${prNum}`,
            body: `칸: REVIEW-PROJECTION-SECURITY-FIELD-1`,
            files: [{ path: 'src/app.ts' }],
          }),
        };
      }
      if (args[1] === 'diff') {
        return {
          status: 0,
          stderr: '',
          stdout: `diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-export const v = 0;\n+export const v = ${prNum};\n`,
        };
      }
      return { status: 0, stdout: '[]', stderr: '' };
    },
    git(args) {
      if (args[0] === 'ls-remote') {
        const tip = headsByPr.get(Number(args[2]?.split('pr-').at(-1)));
        return { status: 0, stdout: `${tip}\t${args[2]}\n`, stderr: '' };
      }
      return gitExec(repoDir, args);
    },
    reviewPullRequest,
    renderReview,
    makeApiLlm(_model, o) {
      return async () => {
        o?.onResolved?.('sim-provider', simModel);
        if (llmMode === 'err') throw new Error('synthetic backend timeout');
        if (llmMode === 'zero') {
          return 'VERDICT: PASS\nREQUIREMENT-CHECK:\n- goal: ledger and file carry the same securityFindings\n- split: one projection field\n- universe: isolated review\n- coreEdge: zero and one finding\nMUST-FIX:\n- (없음)\nSHOULD-FIX:\n- (없음)\n';
        }
        return `VERDICT: FAIL\nREQUIREMENT-CHECK:\n- goal: ledger and file carry the same securityFindings\n- split: one projection field\n- universe: isolated review\n- coreEdge: zero and one finding\nMUST-FIX:\n- ${secText}\nSECURITY-FINDINGS:\n- ${secText} | secret-leak\nSHOULD-FIX:\n- (없음)\n`;
      };
    },
    makeAcpLlm() {
      return async () => 'VERDICT: PASS\nMUST-FIX:\n- (없음)\nSHOULD-FIX:\n- (없음)\n';
    },
    async registerSink() {},
    log() {},
    info() {},
    error() {},
    print() {},
    now: () => 1_796_800_000_000 + seed * 1000,
    envModel: () => undefined,
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    lessonOptions: {
      stateDir: join(cfgDir, 'lessons'),
      summarizer: (signal) => `sim:${signal.signature}`,
    },
  };

  const previousConfigDir = getElanousConfigDirOverride();
  setElanousConfigDir(cfgDir, 'programmatic');
  try {
    // 1. C1 zero-finding review via real entrypoint (`runSelfReviewCliCommand` + `reviewPullRequest`)
    llmMode = 'zero';
    const outZero = await runSelfReviewCliCommand(
      [String(prZero)],
      { model: simModel, noContextPack: true, json: true, reviewerMix: null },
      deps,
    );
    if (outZero.failed !== 0 || outZero.results.length !== 1) {
      return { ok: false, reason: 'zero-case-cli-failed', diff: JSON.stringify(outZero) };
    }

    // 2. C1 nonzero security-finding review
    llmMode = 'one';
    const outOne = await runSelfReviewCliCommand(
      [String(prOne)],
      { model: simModel, noContextPack: true, json: true, reviewerMix: null },
      deps,
    );
    if (outOne.failed !== 0 || outOne.results.length !== 1) {
      return { ok: false, reason: 'one-case-cli-failed', diff: JSON.stringify(outOne) };
    }

    // 3. E1 out-of-condition cases:
    //    (a) unreviewed failure (reviewed: false) writes neither `pr-*.json` nor a reviewed ledger result row
    llmMode = 'err';
    const outErr = await runSelfReviewCliCommand(
      [String(prErr)],
      { model: simModel, noContextPack: true, json: true, reviewerMix: null },
      deps,
    );
    if (outErr.failed !== 1) {
      return { ok: false, reason: 'err-case-should-fail', diff: JSON.stringify(outErr) };
    }

    //    (b) `--save audit` side-save writes audit file without clobbering canonical parity or adding a 3rd ledger result
    llmMode = 'zero';
    const outAudit = await runSelfReviewCliCommand(
      [String(prZero)],
      { model: simModel, noContextPack: true, json: true, save: 'audit', reviewerMix: null },
      deps,
    );
    if (outAudit.failed !== 0) {
      return { ok: false, reason: 'audit-save-failed', diff: JSON.stringify(outAudit) };
    }

    const resultsDir = join(cfgDir, 'review-results');
    const zeroFile = join(resultsDir, `pr-${prZero}-${headZero.slice(0, 12)}.json`);
    const oneFile = join(resultsDir, `pr-${prOne}-${headOne.slice(0, 12)}.json`);
    const errFile = join(resultsDir, `pr-${prErr}-${headErr.slice(0, 12)}.json`);
    const auditFile = join(resultsDir, `audit-${prZero}-${headZero.slice(0, 12)}.json`);

    if (!existsSync(zeroFile) || !existsSync(oneFile) || existsSync(errFile) || !existsSync(auditFile)) {
      return {
        ok: false,
        reason: 'unexpected-file-presence',
        diff: JSON.stringify({
          zero: existsSync(zeroFile),
          one: existsSync(oneFile),
          err: existsSync(errFile),
          audit: existsSync(auditFile),
        }),
      };
    }

    const savedZero = JSON.parse(readFileSync(zeroFile, 'utf8')) as Record<string, unknown>;
    const savedOne = JSON.parse(readFileSync(oneFile, 'utf8')) as Record<string, unknown>;

    const ledgerRead = fileReviewLedgerStore(cfgDir).read();
    if (!ledgerRead.ok) return { ok: false, reason: 'ledger-unreadable', diff: ledgerRead.error ?? 'read error' };
    const resultRows = ledgerRead.rows.filter((r) => r.phase === 'result');
    const proj = projectReviewLedger(ledgerRead.rows);
    const entryZero = proj.entries.get(`${prZero}@${headZero}`);
    const entryOne = proj.entries.get(`${prOne}@${headOne}`);
    const rowZero = resultRows.find((r) => (r.meta as { pr?: number }).pr === prZero);
    const rowOne = resultRows.find((r) => (r.meta as { pr?: number }).pr === prOne);
    const rowErr = resultRows.find((r) => (r.meta as { pr?: number }).pr === prErr);

    // A failed review leaves a `lost` result row in the ledger (failed, never reviewed, no findings) — but no result file.
    const errMeta = rowErr?.meta as { failed?: unknown; reviewed?: unknown; securityFindings?: unknown } | undefined;
    const errIsLostRow = rowErr?.outcome === 'lost' && errMeta?.failed === true && errMeta.reviewed === false
      && Array.isArray(errMeta.securityFindings) && errMeta.securityFindings.length === 0;
    if (!entryZero || !entryOne || !rowZero || !rowOne || !errIsLostRow) {
      return {
        ok: false,
        reason: 'ledger-entries-mismatch',
        diff: JSON.stringify({ hasZero: !!entryZero, hasOne: !!entryOne, hasErr: !!rowErr, count: resultRows.length }),
      };
    }

    // Literal parity check for 0 securityFindings + shared reviewId/ledgerId
    if (
      !Array.isArray(savedZero.securityFindings)
      || savedZero.securityFindings.length !== 0
      || typeof savedZero.reviewId !== 'string'
      || savedZero.reviewId !== rowZero.id
      || savedZero.ledgerId !== rowZero.id
      || savedZero.reviewId !== entryZero.ledgerId
      || (rowZero.meta as { securityReviewed?: boolean }).securityReviewed !== true
      || !isDeepStrictEqual((rowZero.meta as { securityFindings?: unknown }).securityFindings, [])
    ) {
      return {
        ok: false,
        reason: 'zero-finding-parity-failed',
        diff: JSON.stringify({ savedZero, rowZero }),
      };
    }

    // Literal parity check for 1 securityFinding + shared reviewId/ledgerId
    const expectedOneSec = [{ text: secText, kind: 'security-only', class: 'core', securityClass: 'secret-leak' }];
    const expectedLedgerSec = [`secret-leak:${secText}`];
    if (
      !isDeepStrictEqual(savedOne.securityFindings, expectedOneSec)
      || savedOne.reviewId !== rowOne.id
      || savedOne.ledgerId !== rowOne.id
      || savedOne.reviewId !== entryOne.ledgerId
      || savedOne.reviewId === savedZero.reviewId
      || (rowOne.meta as { securityReviewed?: boolean }).securityReviewed !== true
      || !isDeepStrictEqual((rowOne.meta as { securityFindings?: unknown }).securityFindings, expectedLedgerSec)
    ) {
      return {
        ok: false,
        reason: 'one-finding-parity-failed',
        diff: JSON.stringify({ savedOne, rowOne }),
      };
    }

    // Reader check: both the ledger reader (`readJudgeReview`) and legacy projection index
    // (`createReviewIndex`) observe exact parity (0 and 1 security findings; never unknown/undefined).
    const judgeZero = readJudgeReview(proj, prZero, headZero);
    const judgeOne = readJudgeReview(proj, prOne, headOne);
    const idx = createReviewIndex(cfgDir, () => true);
    const zeroIdxRows = idx(prZero).filter((r) => r.head === headZero);
    const oneIdxRows = idx(prOne).filter((r) => r.head === headOne);
    if (
      judgeZero?.verdict !== 'pass'
      || !isDeepStrictEqual(judgeZero.securityFindings, [])
      || judgeOne?.verdict !== 'fail'
      || !isDeepStrictEqual(judgeOne.securityFindings, expectedLedgerSec)
      || zeroIdxRows.length === 0
      || !zeroIdxRows.every((r) => r.security === 0)
      || oneIdxRows.length === 0
      || !oneIdxRows.every((r) => r.security === 1)
    ) {
      return {
        ok: false,
        reason: 'reader-parity-failed',
        diff: JSON.stringify({ judgeZero, judgeOne, zeroIdxRows, oneIdxRows }),
      };
    }

    return {
      ok: true,
      report: {
        zeroReviewId: String(savedZero.reviewId),
        oneReviewId: String(savedOne.reviewId),
        zeroFile,
        oneFile,
        auditFile,
        ledgerResultCount: resultRows.length,
      },
    };
  } finally {
    resetElanousConfigDir();
    if (previousConfigDir) setElanousConfigDir(previousConfigDir, 'programmatic');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-PROJECTION-SECURITY-FIELD',
    title: 'Real review processing preserves ledger projection parity and unaffected behavior',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const root = mkdtempSync(join(ctx.universeRoot, `sec-field-s${seed}-`));
      try {
        const res = await runReviewProjectionParity(root, seed);
        if (!res.ok) return fail(res.reason, res.diff);
        ctx.recorder.event('review-projection-security-field', { ...res.report });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
