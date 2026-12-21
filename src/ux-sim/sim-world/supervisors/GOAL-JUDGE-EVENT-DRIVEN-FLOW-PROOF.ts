import { decisionFlow, decideReady } from '../../../kit/judge-queue/flow.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-EVENT-DRIVEN-FLOW-PROOF',
  title: 'A last receipt releases its own decision without waiting for the sweep',
  async run(ctx) {
    const w = world(ctx.universeRoot, 60, 0);
    const limit = opsNumber('judge-butler-shards.yaml#judge_wait_target_min', ctx.universeRoot) * 60_000;
    const rows = [...w.facts.values()];
    const facts = new Set<number>(), evidence = new Set<number>();
    const last = new Map<string, number>(), delays: number[] = [], errors: unknown[] = [];
    const ids = [...w.cells.keys()];
    let stale = true;
    const flow = decisionFlow(e => [e.cell!], async request => {
      const { cell } = request;
      const f = rows[ids.indexOf(cell)]!;
      await decideReady(request, {
        version: '0.4.23', now: new Date(w.now()), cells: [w.cells.get(cell)!], holds: [], blocks: [], hands: [],
        prFacts: new Map([[f.pr, !evidence.has(f.pr) ? { ...f, receipt: null } : stale ? { ...f, landedHead: null } : f]]),
      }, {
        ...w.ports, pendingFacts: pr => !facts.has(pr),
        judgeCriterion: async input => {
          w.advance(1000);
          return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
            id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'focused receipt',
          })) };
        },
        sign(...args) {
          w.ports.sign(...args);
          delays.push(w.now() - (last.get(cell) ?? -Infinity));
        },
      });
    }, e => errors.push(e));
    const start = w.now();
    for (const [i, cell] of ids.entries()) {
      const pr = rows[i]!.pr;
      w.advance(start + i * 30_000 - w.now());
      flow.push({ kind: 'opened', cell, pr });
      flow.push({ kind: 'head', cell, pr });
      flow.push({ kind: 'ledger', cell, pr });
      (i % 2 ? facts : evidence).add(pr);
      flow.push({ kind: i % 2 ? 'facts' : 'evidence', cell, pr });
      await flow.idle();
      if (w.writes.length !== i) return simWorldFailure('Signed before both receipts');

      (i % 2 ? evidence : facts).add(pr);
      if (stale) {
        flow.push({ kind: 'head', cell, pr });
        await flow.idle();
        if (w.writes.length) return simWorldFailure('Signed with an unknown landed head');
        stale = false;
      }
      last.set(cell, w.now());
      const kind = i % 2 ? 'evidence' : 'facts';
      flow.push({ kind, cell, pr });
      flow.push({ kind, cell, pr });
      await flow.idle();
      if (w.writes[i] !== cell) return simWorldFailure('No signature before next arrival: ' + cell + ' ' + errors);
    }
    for (const cell of ids) flow.push({ kind: 'evidence', cell });
    await flow.idle();
    ctx.recorder.event('judge.flow', { writes: w.writes.length, worstMs: Math.max(...delays), limit });
    if (errors.length || w.writes.length !== 60 || new Set(w.writes).size !== 60 || delays.some(ms => ms > limit))
      return simWorldFailure('Duplicate, late or failed decision: ' + errors);
    return { ok: true };
  },
}];
