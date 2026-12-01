// SIM-CI-CHECK (0.4.9 P1):
// Externalizable CI check for Elanous Sim: evaluates deterministic scene rows, renders a
// GitHub-Flavored Markdown PR scene table, writes $GITHUB_STEP_SUMMARY, optionally posts
// an idempotent PR comment via an injected publisher, and returns exitCode 1 (blocking merge)
// on any green regression, engine parity mismatch, or empty/malformed run.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SIM_CI_COMMENT_MARKER = '<!-- elanous-sim-ci-check -->';

export interface SimCiSceneRow {
  readonly scene: string;
  readonly engine: 'legacy' | 'graph' | string;
  readonly seed: number;
  readonly expected: 'green' | 'xfail' | string;
  readonly actual: 'pass' | 'fail' | string;
  readonly verdict?: string;
  readonly detail?: string;
}

export type SimCiRowClassification =
  | 'PASS'
  | 'BLOCK MERGE'
  | 'ENGINE MISMATCH'
  | 'XFAIL'
  | 'UNEXPECTED PASS';

export interface EvaluatedSimCiRow {
  readonly scene: string;
  readonly engine: string;
  readonly seed: number;
  readonly expected: string;
  readonly actual: string;
  readonly gateVerdict: SimCiRowClassification;
  readonly blocking: boolean;
  readonly detail?: string;
}

export interface SimCiGateCounts {
  readonly total: number;
  readonly pass: number;
  readonly blocking: number;
  readonly xfail: number;
  readonly unexpectedPass: number;
}

export interface SimCiGateResult {
  readonly verdict: 'PASS' | 'FAIL';
  readonly exitCode: 0 | 1;
  readonly counts: SimCiGateCounts;
  readonly rows: readonly EvaluatedSimCiRow[];
  readonly blockingRows: readonly EvaluatedSimCiRow[];
  readonly summaryLine: string;
  readonly markdown: string;
}

export interface SimCiMeta {
  readonly suite: string;
  readonly repository?: string;
  readonly prNumber?: number;
  readonly headSha?: string;
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * Evaluates scene rows against expected baselines and engine parity rules:
 *   - `expected: green` + `actual: fail` -> BLOCK MERGE
 *   - engine parity mismatch (`legacy` vs `graph` for same scene+seed) -> ENGINE MISMATCH (blocks merge)
 *   - `expected: xfail` + `actual: fail` -> XFAIL (tracked, non-blocking)
 *   - `expected: xfail` + `actual: pass` -> UNEXPECTED PASS (prompt to promote baseline)
 *   - 0 rows -> FAIL (fail-closed, never PASS on empty suite)
 */
export function evaluateSimCiGate(
  rows: readonly SimCiSceneRow[],
  meta: SimCiMeta = { suite: 'sim' },
): SimCiGateResult {
  // Detect engine parity mismatches for identical (scene, seed) pairs.
  const outcomesByPair = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = `${row.scene}\0${row.seed}`;
    let set = outcomesByPair.get(key);
    if (!set) {
      set = new Set();
      outcomesByPair.set(key, set);
    }
    set.add(row.actual);
  }
  const mismatchedPairs = new Set<string>();
  for (const [key, set] of outcomesByPair) {
    if (set.size !== 1) mismatchedPairs.add(key);
  }

  const evaluated: EvaluatedSimCiRow[] = rows.map((row) => {
    const pairKey = `${row.scene}\0${row.seed}`;
    const isParityMismatch = mismatchedPairs.has(pairKey);
    let gateVerdict: SimCiRowClassification;
    let blocking = false;

    if (isParityMismatch) {
      gateVerdict = 'ENGINE MISMATCH';
      blocking = true;
    } else if (row.expected === 'xfail' && row.actual === 'fail') {
      gateVerdict = 'XFAIL';
      blocking = false;
    } else if (row.expected === 'xfail' && row.actual === 'pass') {
      gateVerdict = 'UNEXPECTED PASS';
      blocking = false;
    } else if (row.actual === 'pass') {
      gateVerdict = 'PASS';
      blocking = false;
    } else {
      gateVerdict = 'BLOCK MERGE';
      blocking = true;
    }

    return {
      scene: row.scene,
      engine: row.engine,
      seed: row.seed,
      expected: row.expected,
      actual: row.actual,
      gateVerdict,
      blocking,
      ...(row.detail ? { detail: row.detail } : {}),
    };
  });

  const blockingRows = evaluated.filter((r) => r.blocking);
  const counts: SimCiGateCounts = {
    total: evaluated.length,
    pass: evaluated.filter((r) => r.gateVerdict === 'PASS').length,
    blocking: blockingRows.length,
    xfail: evaluated.filter((r) => r.gateVerdict === 'XFAIL').length,
    unexpectedPass: evaluated.filter((r) => r.gateVerdict === 'UNEXPECTED PASS').length,
  };

  // Fail closed when zero scenes ran or any blocking regression/mismatch was observed.
  const passed = evaluated.length !== 0 && blockingRows.length === 0;
  const verdict: 'PASS' | 'FAIL' = passed ? 'PASS' : 'FAIL';
  const exitCode: 0 | 1 = passed ? 0 : 1;
  const summaryLine =
    evaluated.length === 0
      ? `Elanous Sim CI (${meta.suite}): FAIL — 0 scenes executed (fail-closed)`
      : `Elanous Sim CI (${meta.suite}): ${verdict} — ${counts.pass} pass, ${counts.blocking} blocking, ${counts.xfail} xfail${counts.unexpectedPass !== 0 ? `, ${counts.unexpectedPass} unexpected-pass` : ''}`;

  const markdown = renderSimCiSceneTable(evaluated, meta, verdict, summaryLine);
  return { verdict, exitCode, counts, rows: evaluated, blockingRows, summaryLine, markdown };
}

/** Renders a GitHub-Flavored Markdown PR comment / job summary table. */
export function renderSimCiSceneTable(
  rows: readonly EvaluatedSimCiRow[],
  meta: SimCiMeta,
  verdict: 'PASS' | 'FAIL',
  summaryLine: string,
): string {
  const headerLines = [
    SIM_CI_COMMENT_MARKER,
    `### Elanous Sim Check — **${verdict}**`,
    '',
    summaryLine,
  ];
  const metaParts: string[] = [`suite=\`${meta.suite}\``];
  if (meta.repository) metaParts.push(`repo=\`${meta.repository}\``);
  if (meta.prNumber !== undefined) metaParts.push(`pr=\`#${meta.prNumber}\``);
  if (meta.headSha) metaParts.push(`head=\`${meta.headSha.slice(0, 12)}\``);
  headerLines.push(`> ${metaParts.join(' · ')}`, '');

  if (rows.length === 0) {
    headerLines.push('_No simulation scenes were executed. Merge is blocked fail-closed._', '');
    return headerLines.join('\n');
  }

  headerLines.push(
    '| Scene | Engine | Seed | Expected | Actual | Gate Verdict |',
    '|---|---|---|---|---|---|',
  );
  for (const row of rows) {
    const badge = row.blocking ? `**${row.gateVerdict}**` : row.gateVerdict;
    headerLines.push(
      `| \`${escapeCell(row.scene)}\` | \`${escapeCell(row.engine)}\` | ${row.seed} | \`${escapeCell(row.expected)}\` | \`${escapeCell(row.actual)}\` | ${badge} |`,
    );
  }
  headerLines.push('');
  return headerLines.join('\n');
}

export interface RunSimCiCheckOptions {
  readonly rows: readonly SimCiSceneRow[];
  readonly meta: SimCiMeta;
  readonly failOnRegression?: boolean;
  readonly stepSummaryPath?: string;
  readonly markdownOutPath?: string;
  readonly postPrComment?: (body: string) => void | Promise<void>;
}

export interface RunSimCiCheckReceipt {
  readonly verdict: 'PASS' | 'FAIL';
  readonly exitCode: 0 | 1;
  readonly counts: SimCiGateCounts;
  readonly summaryLine: string;
  readonly markdown: string;
  readonly prCommentPosted: boolean;
  readonly stepSummaryWritten: boolean;
}

/**
 * Runs the full CI gate reporting pipeline:
 *   1. Evaluates scene rows and renders the PR scene table.
 *   2. Writes optional markdown file & appends to `$GITHUB_STEP_SUMMARY`.
 *   3. Posts the scene table to the PR via `postPrComment` if supplied.
 *   4. Returns `exitCode: 1` when failing (unless `failOnRegression === false`).
 */
export async function runSimCiCheck(opts: RunSimCiCheckOptions): Promise<RunSimCiCheckReceipt> {
  const result = evaluateSimCiGate(opts.rows, opts.meta);
  if (opts.markdownOutPath) {
    mkdirSync(dirname(opts.markdownOutPath), { recursive: true });
    writeFileSync(opts.markdownOutPath, result.markdown, 'utf8');
  }
  let stepSummaryWritten = false;
  if (opts.stepSummaryPath) {
    mkdirSync(dirname(opts.stepSummaryPath), { recursive: true });
    appendFileSync(opts.stepSummaryPath, `${result.markdown}\n`, 'utf8');
    stepSummaryWritten = true;
  }
  let prCommentPosted = false;
  if (opts.postPrComment) {
    await opts.postPrComment(result.markdown);
    prCommentPosted = true;
  }
  const effectiveExit: 0 | 1 = opts.failOnRegression === false ? 0 : result.exitCode;
  return {
    verdict: result.verdict,
    exitCode: effectiveExit,
    counts: result.counts,
    summaryLine: result.summaryLine,
    markdown: result.markdown,
    prCommentPosted,
    stepSummaryWritten,
  };
}
