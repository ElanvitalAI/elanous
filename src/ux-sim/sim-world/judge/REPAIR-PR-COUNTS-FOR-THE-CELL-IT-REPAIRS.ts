import { bindingOf } from '../../../land-graph/pr-binding.js';
import { bindsCell } from '../../../land-graph/cell-link.js';
import { judgeCell, type PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const target = 'SIM-ORIGINAL-CELL';
const repair = 'PROMISE-KEPT-SIM-REPAIR';
const stranger = 'SIM-STRANGER-CELL';
const head = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-PR-COUNTS-FOR-THE-CELL-IT-REPAIRS',
  title: 'A board-registered repair landing counts for the cell it repairs',
  async run(ctx) {
    const evaluate = (title: string, row: string, body = `칸: ${target}`, headRef = '') => {
      const cells = [{ id: target }, { id: repair, body: row }, { id: stranger, body: 'Unrelated work' }];
      const binding = bindingOf(56843, { title, body, headRef }, { cells })!;
      const fact: PrFacts = { pr: 56843, merged: true, landedHead: head, files: ['docs/repair.md'], securityFindings: [],
        receipt: { head, dir: `PREGATE-GREEN/56843-${head.slice(0, 12)}-test`, focusedFiles: 0, focused: null, grade: 'L0', focusedExit: null }, binding };
      return { binding: bindsCell(binding, target), verdict: judgeCell({ id: target, status: 'yellow', evidence: '#56843' }, new Map([[56843, fact]])).kind };
    };
    const actual = {
      repair: evaluate(repair, `Cells: ${target}`),
      versioned: evaluate(repair, `Cells (0.4.28): ${target}`),
      branch: evaluate('Repair landing', `Cells: ${target}`, `칸: ${target}`, `fix/${repair.toLowerCase()}`),
      stranger: evaluate(stranger, `Cells: ${target}`),
      prText: evaluate(repair, 'No referenced cells', `칸: ${target}\nCells: ${target}`),
    };
    ctx.recorder.event('judge.repair-pr-binding', actual);
    const bound = (value: typeof actual.repair) => value.binding.ok && value.binding.basis === 'follow-up' && value.verdict === 'sign';
    const refused = (value: typeof actual.repair) => !value.binding.ok && value.binding.why.includes('mislabelled PR') && value.verdict !== 'sign';
    return bound(actual.repair) && bound(actual.versioned) && bound(actual.branch) && refused(actual.stranger) && refused(actual.prText)
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
