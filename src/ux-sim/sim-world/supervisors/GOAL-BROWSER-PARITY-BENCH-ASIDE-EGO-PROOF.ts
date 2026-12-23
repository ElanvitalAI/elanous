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
        elapsedMs: i === 2 ? p.timeoutMs + 1 : 1000 + i, tokens: i === 3 ? null : 100 + i,
        evidence: `synthetic-event-${i}` });
      input.receipts.push({
        arm: p.arms[1]!,
        task: task.id,
        completed: i !== 0,
        elapsedMs: 1200 + i,
        tokens: 200 + i,
        evidence: `aside-event-${i}`,
        ...(i === 0 ? { unmeasuredReason: 'site unreachable (503)' } : {}),
        ...(i === 4 ? { model: 'alternate-brain', fallbackFrom: 'primary-brain' } : {}),
      });
    }
    const report = browserParityReport(input);
    const tableRows = report.split('\n').filter(l => l.startsWith('| ')).slice(2);
    const everyTaskMeasured = p.tasks.length === 10
      && tableRows.length === 10
      && p.tasks.every((t, i) => {
        const row = tableRows[i] ?? '';
        const expectedCompletion = (i === 1 || i === 2) ? '0%' : '100%';
        const expectedElapsed = i === 2 ? p.timeoutMs + 1 : 1000 + i;
        const expectedTokens = i === 3 ? 'unknown' : String(100 + i);
        return row.startsWith(`| ${t.id} |`) && row.includes(`| ${expectedCompletion}; ${expectedElapsed}; ${expectedTokens} |`);
      });
    const checks = {
      tenRows: tableRows.length === 10,
      everyTaskMeasured,
      failureAndTimeout: report.includes('Elanous: completion 80%; coverage 10/10'),
      unknownTokens: report.includes('100%; 1003; unknown'),
      siteOutageKeptWithReason: (tableRows[0] ?? '').includes('unmeasured (site unreachable (503))')
        && report.includes('Aside: completion unmeasured (incomplete cohort); coverage 9/10'),
      fallbackModelMeasured: (tableRows[4] ?? '').includes('100%; 1204; 204; model alternate-brain (fallback from primary-brain)'),
      missingNotZero: report.includes('ego: completion unmeasured (incomplete cohort); coverage 0/10'),
      source: report.includes('Source: synthetic.'),
      evidence: report.includes('synthetic-event-9'),
    };
    for (const [name, pass] of Object.entries(checks)) ctx.recorder.event('benchmark.check', { name, pass });
    const failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name);
    return failed.length ? { ok: false, diff: failed.join(', '), reason: 'benchmark observations differ' } : { ok: true };
  },
}];
