import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2',
  title: 'Both browser bodies appear side by side with missing measurements named',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'browser-receipts.json');
    writeFileSync(file, JSON.stringify({ source: 'synthetic', context: 'comparison fixture', receipts: [
      { arm: 'Elanous', task: 'navigate', completed: true, elapsedMs: 1200, tokens: 0, evidence: 'elanous observed' },
      { arm: 'Aside', task: 'navigate', completed: false, elapsedMs: 2200, tokens: 12, evidence: 'aside observed' },
      { arm: 'Elanous', task: 'search', completed: true, elapsedMs: 1300, tokens: null, evidence: 'search observed' },
      { arm: 'Aside', task: 'extract', completed: true, elapsedMs: 2400, tokens: 14, evidence: 'extract observed' },
      { arm: 'Aside', task: 'form', completed: false, elapsedMs: 0, tokens: null, evidence: 'site down', unmeasuredReason: 'site unavailable' },
    ] }));
    const report = execFileSync(process.execPath, [join(import.meta.dir, '../../../../scripts/browser-parity-bench.ts'), file], { encoding: 'utf8' });
    const rows = report.split('\n').filter(line => line.startsWith('| '));
    const cells = (index: number) => rows[index]!.split('|').map(s => s.trim());
    assert.deepEqual(cells(0).slice(1, 6), ['Task', 'Goal / final-state check', 'Elanous', 'Aside', 'ego']);
    assert.equal(rows.length, 12, 'ten task rows and two headers');
    assert.deepEqual([cells(2)[1], cells(2)[3], cells(2)[4]], ['navigate', '100%; 1200; 0', '0%; 2200; 12']);
    assert.deepEqual([cells(3)[1], cells(3)[3], cells(3)[4]], ['search', '100%; 1300; unknown', 'not measured (no receipt)']);
    assert.deepEqual([cells(4)[1], cells(4)[3], cells(4)[4]], ['extract', 'not measured (no receipt)', '100%; 2400; 14']);
    assert.equal(cells(5)[4], 'not measured (site unavailable)');
    assert.ok(report.includes('Aside: completion unmeasured (incomplete cohort); coverage 2/10.'));
    assert.ok(report.includes('- Elanous/navigate: elanous observed'));
    ctx.recorder.event('browser-comparison', { taskRows: 10, bothMissingCases: true });
    return { ok: true };
  },
}];
