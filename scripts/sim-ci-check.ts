#!/usr/bin/env bun
// SIM-CI-CHECK (0.4.9 P1) CLI entry invoked by `.github/actions/elanous-sim-check/action.yml`.
// Evaluates a simulation summary JSON (or runs the in-process sim world suite), writes the
// Markdown scene table to $GITHUB_STEP_SUMMARY and --markdown-out, prints JSON verdict, and
// exits 0 on PASS or 1 on FAIL (blocking PR landing).

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldPackId } from '../src/ux-sim/sim-world/types.js';
import { runSimCiCheck, type SimCiSceneRow } from '../src/ux-sim/sim-ci-check.js';

function argValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const suite = argValue(args, '--suite') ?? 'supervisors';
  const seed = Number.parseInt(argValue(args, '--seed') ?? '1', 10);
  const engine = (argValue(args, '--engine') ?? 'both') as 'legacy' | 'graph' | 'both';
  const only = argValue(args, '--only') ?? null;
  const summaryJsonPath = argValue(args, '--summary-json');
  const markdownOutPath = argValue(args, '--markdown-out');
  const failOnRegression = !args.includes('--no-fail');

  let rows: SimCiSceneRow[] = [];
  if (summaryJsonPath) {
    const parsed = JSON.parse(readFileSync(resolve(summaryJsonPath), 'utf8')) as {
      rows?: SimCiSceneRow[];
    };
    rows = Array.isArray(parsed.rows) ? parsed.rows : [];
  } else {
    const { runSimWorldPackInProcess } = await import('../src/ux-sim/sim-world/kernel.js');
    const packRoot = join(resolve(import.meta.dir, '..'), 'src/ux-sim/worlds');
    const runDir = mkdtempSync(join(tmpdir(), 'sim-ci-check-run-'));
    try {
      const out = await runSimWorldPackInProcess({
        world: suite as SimWorldPackId,
        seed: Number.isFinite(seed) ? seed : 1,
        engine,
        only,
        runDir,
        packRoot,
        expectFile: join(packRoot, 'sim-world-expect.json'),
        expectBaseFile: null,
      });
      rows = out.rows.map((r) => ({
        scene: r.scenario,
        engine: r.engine,
        seed: r.seed,
        expected: r.expected ?? 'green',
        actual: r.actual,
        verdict: r.verdict,
      }));
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }

  const receipt = await runSimCiCheck({
    rows,
    meta: {
      suite,
      ...(process.env.GITHUB_REPOSITORY ? { repository: process.env.GITHUB_REPOSITORY } : {}),
      ...(process.env.GITHUB_SHA ? { headSha: process.env.GITHUB_SHA } : {}),
    },
    failOnRegression,
    ...(process.env.GITHUB_STEP_SUMMARY ? { stepSummaryPath: process.env.GITHUB_STEP_SUMMARY } : {}),
    ...(markdownOutPath ? { markdownOutPath } : {}),
  });

  console.log(JSON.stringify({
    verdict: receipt.verdict,
    exitCode: receipt.exitCode,
    counts: receipt.counts,
    summaryLine: receipt.summaryLine,
  }));
  process.exitCode = receipt.exitCode;
}

void main();
