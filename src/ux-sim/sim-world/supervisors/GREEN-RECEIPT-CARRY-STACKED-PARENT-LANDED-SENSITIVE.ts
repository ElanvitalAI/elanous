import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import type { SimWorldScenario } from '../types.js';

const base = ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7', 'line8'].join('\n') + '\n';
export const sensitiveCases = [
  { name: 'security-4', path: 'src/auth/session.ts' },
  { name: 'review-first', path: 'src/land-graph/gate.ts' },
] as const;

/** Each case has its own Git universe and verdict, so an earlier case cannot mask another. */
export function sensitiveVerdict(path: string) {
  const w = new GitWorld({ 'src/parent.ts': 'export const p = 0;\n', [path]: base });
  try {
    w.onBranch('parent', { 'src/parent.ts': 'export const p = 1;\n' }, 'parent work', 'main');
    const oldHead = w.onBranch('child', { [path]: base.replace('line8', 'line8-child') }, 'child work', 'origin/parent');
    w.squashLand('parent', 'land parent (#101)');
    w.onMain({ [path]: base.replace('line1', 'line1-other') }, 'other main (#102)');
    const newHead = w.mergeMainInto('child');
    w.l(['fetch', 'origin']);
    return carryReceipt({ repo: w.land, stateRoot: w.root, pr: 103, kind: 'review-clear', oldHead, newHead });
  } finally { w.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-RECEIPT-CARRY-STACKED-PARENT-LANDED-SENSITIVE',
  title: 'Remeasure review for each sensitive path after stacked parent lands',
  async run(ctx) {
    const results = sensitiveCases.map(({ name, path }) => ({ name, path, decision: sensitiveVerdict(path) }));
    ctx.recorder.event('stacked-parent-sensitive-review', { results });
    const failures = results.filter(({ path, decision }) => decision.verdict !== 'rerun' || !decision.evidence.rereviewPaths?.includes(path));
    return failures.length ? { ok: false, reason: 'sensitive review must be remeasured', diff: JSON.stringify(failures) } : { ok: true };
  },
}];
