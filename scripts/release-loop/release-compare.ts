#!/usr/bin/env bun
import { formatReleaseCompareSummary, runPreReleaseCompare } from '../../src/release-loop/release-compare.js';

if (import.meta.main) {
  const repoRoot = process.argv[2] ?? process.cwd();
  const result = await runPreReleaseCompare({ repoRoot });
  console.log(formatReleaseCompareSummary(result));
  if (!result.ok) process.exitCode = 1;
}
