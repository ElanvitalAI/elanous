import { benchmarkPolicy, browserParityReport, type BenchmarkInput } from '../../../../scripts/browser-parity-bench.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-PARITY-BENCH-ASIDE-EGO-PROOF',
  title: 'Ten shared tasks retain failure, timeout, unknown tokens and missing observations',
  async run(ctx) {
    const p = benchmarkPolicy();
    const input: BenchmarkInput = { source: 'synthetic', context: 'SimKit fixed fixture revision 1', receipts: [] };
    for (const [i, task] of p.tasks.entries()) {
      input.receipts.push({ arm: p.arms[0]!, task: task.id, completed: i !== 1,
        elapsedMs: i === 2 ? p.timeoutMs + 1 : 1000, tokens: i === 3 ? null : 100,
        evidence: `synthetic-event-${i}` });
    }
    const report = browserParityReport(input);
    const checks = {
      tenRows: report.split('\n').filter(l => l.startsWith('| ')).length === 12,
      failureAndTimeout: report.includes('completion 80%; coverage 10/10'),
      unknownTokens: report.includes('100%; 1000; unknown'),
      missingNotZero: report.includes('completion unmeasured (incomplete cohort); coverage 0/10'),
      source: report.includes('Source: synthetic.'),
      evidence: report.includes('synthetic-event-9'),
    };
    for (const [name, pass] of Object.entries(checks)) ctx.recorder.event('benchmark.check', { name, pass });
    const failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name);
    return failed.length ? { ok: false, diff: failed.join(', '), reason: 'benchmark observations differ' } : { ok: true };
  },
}];
