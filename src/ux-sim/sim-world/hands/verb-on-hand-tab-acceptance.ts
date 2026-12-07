import type { SimWorldScenario } from '../types.js';
import type { EvaluateAcceptance, HandRunReceipt, PregateReceipt } from './verb-on-hand-tab-acceptance-contract.js';

export const evaluateAcceptance: EvaluateAcceptance = (head, events) => {
  const receipts = events.filter(event => event.head === head);
  const pregates = receipts.filter(event => event.kind === 'pregate');
  const levels = (['L1', 'L2'] as const).map(level =>
    pregates.filter(receipt => receipt.level === level)
      .sort((a, b) => b.completedAt - a.completedAt || Number(a.verdict === 'GREEN') - Number(b.verdict === 'GREEN'))[0]);
  const [l1, l2] = levels;
  if (!l1 || !l2 || levels.some(receipt => receipt.verdict !== 'GREEN' || !receipt.href.trim())) {
    return { ok: false, reason: 'Both L1 and L2 need linked GREEN pregate receipts for this head.' };
  }

  const greenAt = Math.max(l1.completedAt, l2.completedAt);
  const handRuns = receipts.filter(event => event.kind === 'hand-run');
  const runs = handRuns.filter(event =>
    event.graph === 'verb-on-hand-tab' && event.startedAt > greenAt && event.completedAt >= event.startedAt &&
    event.status === 'done' && event.mode === 'direct' && event.newFlags.length === 0 &&
    event.runId.trim() && event.href.trim());
  const codex = runs.find(run => run.runtime === 'codex' &&
    runs.some(other => other.runtime === 'eln' && other.runId !== run.runId));
  const eln = runs.find(run => run.runtime === 'eln' && run.runId !== codex?.runId);
  if (!codex || !eln) {
    return { ok: false, reason: 'Two distinct successful direct codex and eln graph runs must start after pregate, using existing flags.' };
  }

  return {
    ok: true,
    record: [
      '## Hand-tab acceptance',
      '',
      `Head: \`${head}\``,
      '',
      `- GREEN pregate: [L1](${l1.href}), [L2](${l2.href})`,
      `- Direct codex graph run: [${codex.runId}](${codex.href})`,
      `- Direct eln graph run: [${eln.runId}](${eln.href})`,
    ].join('\n'),
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M1-VERB-ON-HAND-TAB-6',
  title: 'Require GREEN L1/L2 pregate before recording direct codex and eln runs',
  async run(ctx) {
    const head = 'synthetic-head';
    const l1: PregateReceipt = {
      head, kind: 'pregate', level: 'L1', verdict: 'GREEN', completedAt: 10, href: 'https://example.invalid/pregate/l1',
    };
    const l2: PregateReceipt = { ...l1, level: 'L2', completedAt: 20, href: 'https://example.invalid/pregate/l2' };
    const codex: HandRunReceipt = {
      head, kind: 'hand-run', runtime: 'codex', graph: 'verb-on-hand-tab', runId: 'synthetic-codex-run',
      startedAt: 21, completedAt: 30, status: 'done', mode: 'direct', newFlags: [],
      href: 'https://example.invalid/runs/codex',
    };
    const eln: HandRunReceipt = {
      ...codex, runtime: 'eln', runId: 'synthetic-eln-run', href: 'https://example.invalid/runs/eln',
    };
    const cases = [
      { name: 'missing-l2', events: [l1, codex, eln], accepted: false },
      { name: 'red-l2', events: [l1, l2, { ...l2, verdict: 'RED' } as const, codex, eln], accepted: false },
      { name: 'wrong-head', events: [l1, { ...l2, head: 'older-head' }, codex, eln], accepted: false },
      { name: 'early-run', events: [l1, l2, { ...codex, startedAt: 19 }, eln], accepted: false },
      { name: 'shadow-run', events: [l1, l2, codex, { ...eln, mode: 'shadow' } as const], accepted: false },
      { name: 'new-flag', events: [l1, l2, { ...codex, newFlags: ['--synthetic-flag'] }, eln], accepted: false },
      { name: 'failed-run', events: [l1, l2, { ...codex, status: 'failed' } as const, eln], accepted: false },
      { name: 'wrong-graph', events: [l1, l2, { ...codex, graph: 'other-graph' }, eln], accepted: false },
      { name: 'duplicate-run', events: [l1, l2, codex, { ...eln, runId: codex.runId }], accepted: false },
      { name: 'complete', events: [l1, l2, codex, eln], accepted: true },
    ];
    for (const { name, events, accepted } of cases) {
      const result = evaluateAcceptance(head, events);
      ctx.recorder.event('hand-tab.acceptance', { name, synthetic: true, events, result });
      if (result.ok !== accepted) {
        return { ok: false, diff: `${name}: expected accepted=${accepted}, observed ${JSON.stringify(result)}` };
      }
      if (result.ok && ![
        '[L1](https://example.invalid/pregate/l1)',
        '[L2](https://example.invalid/pregate/l2)',
        '[synthetic-codex-run](https://example.invalid/runs/codex)',
        '[synthetic-eln-run](https://example.invalid/runs/eln)',
      ].every(link => result.record.includes(link))) {
        return { ok: false, diff: 'The acceptance record must link both pregate receipts and both graph run IDs.' };
      }
    }
    return { ok: true };
  },
}];
