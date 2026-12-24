// Exercise the shipped judge, with only PR facts, ledger and outside devices faked.
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-JUDGE-SIGNS-REST-W2',
  title: 'Judge signs matching evidence and refuses failed evidence',
  async run(ctx) {
    const test = { kind: 'test', ref: 'src/kit/requirement-judge/judge-universe-ops-synthetic-test-receipt.test.ts', status: 'exists' } as const;
    const command = `bun test ${test.ref}`;
    const parsed = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
      core: [{ id: 'C1', claim: 'Exercise change', security4: 'none', proof: test }],
      edges: [{ id: 'E1', case: 'Exercise edge', expect: 'pinned', proof: test }],
      universe: [{ id: 'U1', universe: 'test', event: 'Run isolated test', proof: { kind: 'synthetic', ref: command, status: 'exists' } }] });
    if ('error' in parsed) return { ok: false, diff: parsed.error };
    for (const [name, receiptCommand, rc, expected] of [
      ['matching', command, '0', 'green'], ['failed', command, '1', 'yellow'],
      ['different', `${command} other`, '0', 'yellow'], ['unknown', command, 'unknown', 'yellow'],
    ] as const) {
      const id = `${ctx.scenarioId}-${name}`;
      const pr = ctx.seed;
      const head = 'a'.repeat(40);
      const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files: [test.ref], securityFindings: [],
        reviewCoreClear: true, securityClear: true,
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1,
          focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [test.ref], grade: 'L2' } }]]);
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: parsed.value,
        evidence: `pull/${pr} merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: ${receiptCommand} · rc ${rc}` };
      let writes = 0;
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set([pr]),
        readCell: () => cell, freshFacts: () => facts, simSummaries: () => [],
        sign: (_id, evidence) => { writes++; cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const tick = () => runTick({ now: new Date('2026-12-24T00:00:00Z'), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      const first = await tick();
      await tick();
      ctx.recorder.event('judge-result', { name, status: cell.status, writes, signed: first.signed });
      if (cell.status !== expected || writes !== (name === 'matching' ? 1 : 0) || first.signed.includes(id) !== (name === 'matching'))
        return { ok: false, diff: `${name}: status ${cell.status}, writes ${writes}, signed ${JSON.stringify(first.signed)}; expected ${expected}; tick ${JSON.stringify(first)}` };
    }
    return { ok: true };
  },
}];
