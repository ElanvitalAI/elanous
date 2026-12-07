import { runTick } from '../../../judge-butler/body.js';
import { loadCards } from '../../../judge-butler/cards.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

const id = 'JUDGE-BUTLER-GOAL-E4-ALIGN';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Judge Butler goal card matches the E4 signing rule',
  async run(ctx) {
    const { goalText } = loadCards();
    if (!goalText.includes('Require the evidence requested by the done-when before signing.') ||
        !goalText.includes('Otherwise, sign on the baseline and record missing E4 on the same cell.')) {
      return { ok: false, diff: 'The goal card must state when E4 gates signing and when it can follow signing' };
    }

    const ordinary = 'SIM-BASELINE';
    const required = 'SIM-REQUIRES-EVIDENCE';
    const head = 'a'.repeat(40);
    const cells = new Map<string, CellIn>([
      [ordinary, { id: ordinary, status: 'yellow', evidence: '#101 merged', doneCriterion: 'Focused checks pass' }],
      [required, { id: required, status: 'yellow', evidence: '#102 merged', doneCriterion: 'Verify a synthetic event' }],
    ]);
    const fact = (pr: number, cell: string): PrFacts => ({
      pr, merged: true, landedHead: head, files: ['src/ui/panel.ts'], securityFindings: [],
      receipt: { head, dir: 'synthetic-pregate', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 },
      binding: { declared: [cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    });
    const prFacts = new Map([[101, fact(101, ordinary)], [102, fact(102, required)]]);
    const memory = fileMemory(ctx.universeRoot);
    const tick = (now: Date) => runTick({
      now, version: '0.4.7', cells: [...cells.values()], prFacts, holds: [], blocks: [], hands: [],
    }, {
      memory, merged: new Set(prFacts.keys()), freshFacts: () => prFacts,
      readCell: cell => cells.get(cell) ?? null,
      sign: (cell, evidence, _expected, actor) => {
        const current = cells.get(cell);
        if (!current) throw new Error(`Unknown synthetic cell ${cell}`);
        cells.set(cell, { ...current, status: 'green', evidence, updatedBy: actor.decidedBy });
      },
      expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null,
      simSummaries: () => [],
    });

    const first = await tick(new Date('2026-12-07T00:00:00Z'));
    const baselineEvidence = cells.get(ordinary)?.evidence;
    ctx.recorder.event('judge-butler.e4-before-receipt', { signed: first.signed, baselineEvidence });
    if (first.signed.length !== 1 || first.signed[0] !== ordinary ||
        !baselineEvidence?.includes('E4 대기') || cells.get(required)?.status !== 'yellow') {
      return { ok: false, diff: 'Only the baseline cell should sign, with E4 pending on that cell' };
    }

    const waiting = cells.get(required)!;
    const receipt = `E4 sim 층 — runId synthetic-${ctx.seed} · 칸 ${required} · rc 0`;
    cells.set(required, { ...waiting, evidence: `${waiting.evidence}\n${receipt}` });
    const second = await tick(new Date('2026-12-07T01:00:00Z'));
    const signedEvidence = cells.get(required)?.evidence;
    ctx.recorder.event('judge-butler.e4-after-receipt', { receipt, signed: second.signed, signedEvidence });
    return second.signed.length === 1 && second.signed[0] === required &&
      signedEvidence?.includes(receipt) && !signedEvidence.includes('E4 대기') && cells.size === 2
      ? { ok: true }
      : { ok: false, diff: 'The required cell should sign on its own passing receipt without creating a cell' };
  },
}];
