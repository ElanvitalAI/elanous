import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTailFixture } from '../../../graph-runner/capability-providers/bookforge-tail-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-98DAE726-20573-1-PROOF',
  title: 'Unrepairable tail identifies page and retained draft',
  async run(ctx) {
    for (const existing of [false, true]) {
      const root = join(ctx.universeRoot, existing ? 'existing-case' : 'new-case');
      const { result, calls } = runTailFixture(root, existing);
      const book = join(root, existing ? 'existing' : 'output/book');
      const draft = join(book, 'draft/book.pdf');
      const checks: [string, boolean][] = [
        ['refit and final QC', calls.slice(-5).join(',') === 'build.py,qc_gate.py,refit.py,build.py,qc_gate.py'],
        ['failure fields', !result.ok && !result.qc_pass && result.pdf === null && result.pages === 0],
        ['retained gate report', result.gate_report === join(book, 'gate-report.json')],
        ['other gates', result.why.includes('G14-A, G7-TAIL')],
        ['tail page', result.why.includes('page 7')],
        ['durable draft path', result.why.includes(draft) && !result.why.includes('.bookforge-stage-')],
        ['retained draft file', readFileSync(draft, 'utf8') === '%PDF-draft'],
      ];
      for (const [name, passed] of checks) {
        ctx.recorder.event('tail-check', { existing, name, passed });
        if (!passed) return simWorldFailure(`${existing ? 'existing' : 'new'}: ${name}`);
      }
    }
    return { ok: true };
  },
}];