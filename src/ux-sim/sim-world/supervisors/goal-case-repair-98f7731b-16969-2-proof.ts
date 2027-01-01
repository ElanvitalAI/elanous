// Queue-level review shortage reports only facts available to the queue check.
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-98F7731B-16969-2-PROOF',
  title: 'Review shortage evidence reflects available room facts',
  async run(ctx) {
    const now = Date.parse('2026-12-23T02:00:00Z');
    const waits = [{ since: '2026-12-22T23:00:00Z' }];
    const empty = () => ({ review: [] as string[], judge: [] as string[] });
    const broken = () => { throw new Error('secret-token'); };
    const open = (root: string) => failures(root).filter(f => f.line === 'REVIEW fleet unavailable for review' && f.closed === undefined);
    const root = join(ctx.universeRoot, 'empty');
    for (let i = 0; i < 3; i++) await reviewFleet(root, now + i * 60_000, waits, 2, empty, 2)!.act();
    const rows = open(root), evidence = rows[0]?.evidence ?? '';
    if (rows.length !== 1) return simWorldFailure('Expected exactly one open incident across hot ticks', 'incident-count');
    if (!evidence.includes('Review room capacity: 0') || !evidence.includes('requested bodies 1, free slots 2') || !evidence.includes('Blocked picks 2')) return simWorldFailure('Expected zero capacity and supplied counts', 'empty-room-evidence');
    if (evidence.includes('independent mix candidates') || evidence.includes('remote room after gate reserve')) return simWorldFailure('Unexpected unperformed checks in evidence', 'unperformed-checks');
    const errorRoot = join(ctx.universeRoot, 'error');
    await reviewFleet(errorRoot, now, waits, 0, broken, 2)!.act();
    const error = open(errorRoot)[0]?.evidence ?? '';
    if (!error.includes('Review room capacity: unavailable') || error.includes('secret-token')) return simWorldFailure('Expected unavailable capacity without leaking error', 'lookup-error-evidence');
    ctx.recorder.event('shortage-evidence', { empty: evidence, lookupError: error, incidents: rows.length });
    return { ok: true };
  },
}];
