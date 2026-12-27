import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { benchmarkPolicy, type BenchmarkInput } from '../../../../scripts/browser-parity-bench.js';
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
    // Exercise the same file-and-command entry an operator uses, not a report stub.
    const command = (event: BenchmarkInput) => {
      const dir = mkdtempSync(join(tmpdir(), 'parity-scene-'));
      try {
        const path = join(dir, 'receipts.json');
        writeFileSync(path, JSON.stringify(event));
        return execFileSync(process.execPath, [join(import.meta.dir, '../../../../scripts/browser-parity-bench.ts'), path], { encoding: 'utf8' });
      } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    const report = command(input);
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
      siteOutageKeptWithReason: (tableRows[0] ?? '').includes('not measured (site unreachable (503))')
        && report.includes('Aside: completion unmeasured (incomplete cohort); coverage 9/10'),
      fallbackModelMeasured: (tableRows[4] ?? '').includes('100%; 1204; 204; model alternate-brain (fallback from primary-brain)'),
      missingNotZero: report.includes('ego: completion unmeasured (incomplete cohort); coverage 0/10'),
      source: report.includes('Source: synthetic.'),
      evidence: report.includes('synthetic-event-9'),
    };
    // Thirty independent, deliberately distinct synthetic observations. Expected
    // cells and totals below are derived from the fixture, not from the report.
    const full: BenchmarkInput = { source: 'synthetic', context: 'SimKit synthetic thirty-receipt fixture', receipts: [] };
    for (const [a, arm] of p.arms.entries()) for (const [i, task] of p.tasks.entries()) {
      full.receipts.push({ arm, task: task.id, completed: i >= a + 1,
        elapsedMs: 2000 + a * 100 + i, tokens: 300 + a * 100 + i,
        evidence: `synthetic-full-${a}-${i}` });
    }
    const fullReport = command(full);
    const fullRows = fullReport.split('\n').filter(l => l.startsWith('| ')).slice(2);
    const addedChecks: Record<string, boolean> = {
      fullShape: p.arms.join(',') === 'Elanous,Aside,ego' && p.tasks.length === 10
        && full.receipts.length === 30 && fullRows.length === 10,
      fullSynthetic: fullReport.includes('Source: synthetic.') && fullReport.includes('Synthetic results are not product performance.'),
    };
    for (const [a, arm] of p.arms.entries()) {
      for (const [i, task] of p.tasks.entries()) {
        const columns = (fullRows[i] ?? '').split('|').map(s => s.trim());
        const expected = `${i >= a + 1 ? '100%' : '0%'}; ${2000 + a * 100 + i}; ${300 + a * 100 + i}`;
        addedChecks[`cell-${arm}-${task.id}`] = columns[1] === task.id && columns[a + 3] === expected;
        addedChecks[`receipt-${arm}-${task.id}`] = fullReport.includes(`- ${arm}/${task.id}: synthetic-full-${a}-${i}`);
      }
      addedChecks[`total-${arm}`] = fullReport.includes(`${arm}: completion ${90 - a * 10}%; coverage 10/10.`);
    }
    // Omit one receipt entirely; the other 29 remain the same event.
    const missing = { ...full, receipts: full.receipts.filter(r => !(r.arm === 'ego' && r.task === p.tasks[5]!.id)) };
    const missingReport = command(missing);
    const missingRows = missingReport.split('\n').filter(l => l.startsWith('| ')).slice(2);
    addedChecks.missingReceiptReason = (missingRows[5] ?? '').split('|')[5]?.trim() === 'not measured (no receipt)';
    addedChecks.missingReceiptTotal = missingReport.includes('ego: completion unmeasured (incomplete cohort); coverage 9/10.');
    Object.assign(checks, addedChecks);
    for (const [name, pass] of Object.entries(checks)) ctx.recorder.event('benchmark.check', { name, pass });
    const failed = Object.entries(checks).filter(([, pass]) => !pass).map(([name]) => name);
    return failed.length ? { ok: false, diff: failed.join(', '), reason: 'benchmark observations differ' } : { ok: true };
  },
}];
