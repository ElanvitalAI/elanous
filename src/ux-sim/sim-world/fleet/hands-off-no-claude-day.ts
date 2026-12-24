// HANDS-OFF-NO-CLAUDE-DAY: partial evidence for the council's overdue action deadline.
import { join } from 'node:path';
import { decideActs, checkActs, readActs, type Board } from '../../../kit/pipeline-council/acts.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-NO-CLAUDE-DAY',
  title: 'Council detects an action not taken within 20 minutes',
  async run(ctx) {
    const p = loadCouncil().policy.acts;
    if (!p) return simWorldFailure('missing acts policy', 'missing acts policy');
    const now = Date.parse('2026-12-24T00:00:00Z');
    const home = join(ctx.universeRoot, 'council');
    const board = { at: new Date(now).toISOString(), verdict: { front: 'land' }, stages: [{ id: 'land', owner: 'FLOW', lever: 'repair', red: true, value: 49, target: 50, queue: 1 }] } as unknown as Board;
    const ordered: string[] = [];
    const io = { said: () => [], order: (stage: string) => { ordered.push(stage); }, value: async () => null, cell: () => ({ id: 'repair', taken: false }) };
    const acts = await decideActs(home, board, p, io, now);
    const early = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 19 * 60_000);
    const due = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 20 * 60_000);
    const repeat = checkActs(home, board, p, { said: () => [], taken: () => false }, now + 20 * 60_000);
    const ok = ordered.join(',') === 'land' && acts.length === 1 && acts[0]?.due === '2026-12-24T00:20:00.000Z' && early.length === 0 && due.length === 1 && due[0]?.result === 'not-run' && repeat.length === 0 && readActs(home).length === 1;
    ctx.recorder.event('deadline', { ordered, due: acts[0]?.due, results: due });
    return ok ? { ok: true } : simWorldFailure('20 minute overdue detection failed', '20 minute overdue detection failed');
  },
}];
