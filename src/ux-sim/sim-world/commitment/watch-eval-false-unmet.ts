// Done when: a completed cell and a merged PR each close their commitment
// on the next sweep, with persisted evidence and without a manual reply.
import { join } from 'node:path';
import { sweepConditions } from '../../../commitment/condition-sweep.js';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { armWaker, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import type { ChecklistStatus } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

type FactEvent =
  | { kind: 'cell-status'; cell: string; status: ChecklistStatus }
  | { kind: 'pr-merged'; pr: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-EVAL-FALSE-UNMET',
  title: 'Satisfied cell and merge watches close commitments automatically',
  async run(ctx) {
    const seat = 'OP';
    const cell = 'SYNTHETIC-CELL';
    const pr = 123;
    const horizonMs = 60_000;
    let clock = Date.parse('2026-12-06T00:00:00Z');
    const now = () => new Date(clock);
    const ledger = new CommitmentLedger({ root: join(ctx.universeRoot, 'commitments'), now });
    const cells = new Map<string, ChecklistStatus>();
    const merged = new Set<number>();
    const notices: string[] = [];
    const deps: SelfTimerDeps = {
      ledger, now, root: join(ctx.universeRoot, 'wakers'),
      emit: (_category, event, data) => ctx.recorder.event(event, data),
      probes: {
        cellStatus: async (id) => {
          const status = cells.get(id);
          return status ? { status } : null;
        },
        prMerged: async (number) => merged.has(number),
        fileExists: async () => false,
        mailReplied: async () => false,
        reviewArrived: async () => false,
      },
      postNotice: async (_seat, body) => { notices.push(body); return notices.length; },
    };
    const inject = (event: FactEvent) => {
      ctx.recorder.event('watch.fact', event);
      if (event.kind === 'cell-status') cells.set(event.cell, event.status);
      else merged.add(event.pr);
    };
    const arm = (condition: string) => {
      const { entry } = ledger.add({ seat, sessionId: condition, text: condition, evidence: 'Synthetic request' });
      armWaker({ seat, commitmentId: entry.id, condition, withinMs: horizonMs, autoClose: true }, deps);
      return entry.id;
    };
    const ids = [arm(`cell-status:${cell}=green`), arm(`pr-merged:${pr}`)];
    const sweep = () => sweepConditions({ staleMs: horizonMs, maxWakes: 2, maxProbes: 2 }, deps);
    const entries = () => ids.map((id) => ledger.get(seat, id));

    inject({ kind: 'cell-status', cell, status: 'yellow' });
    const before = await sweep();
    if (before.counts.pending !== ids.length || entries().some((entry) => entry?.status !== 'open')) {
      return { ok: false, diff: 'Commitments must remain open before their facts arrive' };
    }

    inject({ kind: 'cell-status', cell, status: 'done' });
    inject({ kind: 'pr-merged', pr });
    clock += 3 * horizonMs; // The watcher was offline beyond the stale window.
    const after = await sweep();
    const closed = entries();
    const replay = await sweep();
    ctx.recorder.event('watch.closure', { after: after.rows, closed, replay: replay.rows, notices });
    const expected = [`watch cell-status:${cell}=green: cell ${cell} status=done`, `watch pr-merged:${pr}: PR #${pr} merged`];
    if (closed.some((entry, i) => entry?.status !== 'done' || entry.doneEvidence !== expected[i])) {
      return { ok: false, diff: `Expected both commitments done with evidence, received ${JSON.stringify(closed)}` };
    }
    if (after.counts['stale-satisfied'] !== ids.length || replay.armed !== 0 || notices.length !== 0) {
      return { ok: false, diff: 'Stale satisfied watches must settle once without waking the seat' };
    }
    return { ok: true };
  },
}];
