import { formatBench, runBench, type BenchComparison, type BenchService } from '../../src/live-eyes/bench.js';

/** Shared entry for callers with an explicitly supplied service. No service is started by import. */
export async function benchEntry(options: {
  root: string;
  limitUsd: number;
  service: BenchService;
  write: (text: string) => void;
}): Promise<BenchComparison> {
  const comparison = await runBench(options.root, options.limitUsd, options.service);
  options.write(formatBench(comparison));
  return comparison;
}
