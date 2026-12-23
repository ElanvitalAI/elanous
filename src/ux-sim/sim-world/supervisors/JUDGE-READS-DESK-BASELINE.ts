import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeCell, type PrFacts } from '../../../judge-butler/done-when.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-22 — 14 cells were refused «focused exit 0» although their passing desk receipt said every failure is also on main: the desk
 *  writes `newRed`/`preexisting`, the judge read only the other names. Here the receipt file goes through the shared reader to the judge. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-READS-DESK-BASELINE', title: 'The judge reads the comparison with main in a desk receipt',
  async run(ctx) {
    const pr = 40000 + ctx.seed, head = String(ctx.seed % 10).repeat(40), onMain = ['src/x.test.ts > main is red here'];
    const steps = [{ name: 'changed-tsc', exit: 0 }, { name: 'focused', exit: 0, rawExit: 1, baseline: 'preexisting-only' }];
    const judge = (name: string, focusedBaseline: unknown, red = false) => {
      const dir = join(ctx.universeRoot, name, red ? 'PREGATE-RED' : 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-host`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head, host: 'host', mode: 'light', grade: 'L2', focused: ['src/x.test.ts'], focusedBaseline,
        ...(red ? { status: 'RED', failure: 'focused', steps: [{ name: 'focused', exit: 1 }] } : { status: 'LIGHT_PASS_NOT_FULL_GATE', steps }) }));
      const r = readPregateReceipt(dir, { red, expectedPr: pr });
      if (!r) return { name, kind: 'unread', why: '' };
      const facts = { pr, merged: true, binding: { declared: ['C'], title: [], branch: [], pipeline: [], selfDeclared: true }, landedHead: head, files: ['src/x.ts'], securityFindings: [],
        receipt: { head, dir, focusedFiles: 1, focused: { pass: 9, fail: 1 }, focusedExit: r.focusedExit, ...(r.focusedBaseline ? { focusedBaseline: r.focusedBaseline } : {}), ...(r.baselineUnread ? { baselineUnread: r.baselineUnread } : {}) } } as unknown as PrFacts;
      const v = judgeCell({ id: 'C', status: 'yellow', evidence: `#${pr}` }, new Map([[pr, facts]]));
      return { name, kind: v.kind, why: v.why };
    };
    const passes = judge('all-on-main', { newRed: [], preexisting: onMain });
    const held = [
      judge('new-failure', { newRed: ['src/x.test.ts > broken by this PR'], preexisting: onMain }, true),
      judge('no-comparison', undefined),
      judge('main-side-missing', { newRed: [] }),
      judge('malformed', { newRed: [], preexisting: [1] }),
      judge('errored', { error: 'timeout', newRed: [], preexisting: onMain }),
      judge('partly-unknown', { newRed: [], preexisting: onMain, unknown: ['src/y.test.ts > ?'] }),
    ];
    ctx.recorder.event('judge.desk-baseline', { passes, held });
    if (passes.kind !== 'sign') return { ok: false, diff: `every failure is on main, but the cell is held: ${JSON.stringify(passes)}` };
    const through = held.filter(v => v.kind !== 'missing');
    if (through.length) return { ok: false, diff: `not proven to be main's, but not held: ${JSON.stringify(through)}` };
    // Each hold says what is wrong with the comparison: one line for all of them sent people to the wrong place.
    const says = ['src/x.test.ts > broken by this PR', 'has no comparison with main', 'has no `preexisting`', '`preexisting` in the comparison with main is not a list', 'comparison with main failed: timeout', 'not compared with main: src/y.test.ts > ?'];
    const silent = held.filter((v, i) => !v.why.includes(says[i]!));
    if (silent.length) return { ok: false, diff: `held without saying why: ${JSON.stringify(silent)}` };
    return { ok: true };
  },
}];
