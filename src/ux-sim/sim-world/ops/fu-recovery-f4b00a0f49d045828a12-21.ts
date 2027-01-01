import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { reviewFleet, type Goal } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-F4B00A0F49D045828A12-21',
  title: 'Review escalates a judge shortage only for outstanding fleet evidence',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-21T00:00:00Z');
    const dir = join(root, 'loop-agents/judge-butler');
    mkdirSync(dir, { recursive: true });
    const queue = Array.from({ length: 145 }, (_, i) => ({
      cell: 'CASE-' + i, lane: i ? 'jud' : 'evidence', since: '2026-12-20T20:10:50.583Z',
    }));
    const waits = Array.from({ length: 20 }, () => ({ since: '2026-12-20T22:05:08.692Z' }));
    const goal: Goal = { kind: 'sim-scene', params: { cell: 'CASE-0', world: 'ops',
      scene: 'SAMPLE', pr: '42', head: 'a'.repeat(40) } };
    const tick = async (fleetGoals: Goal[], judge: string[] = []) => {
      writeFileSync(join(dir, 'last-tick.json'), JSON.stringify({ level: 'live', at: new Date(now), queue, fleetGoals }));
      const launched = await reviewFleet(root, now, waits, 0, () => ({ review: ['r1'], judge }))?.act();
      const alerts = failures(root).filter(f => f.ref === 'judge');
      ctx.recorder.event('review.judge', { launched, alerts: alerts[0]?.count ?? 0 });
      return { launched, alert: alerts[0] };
    };
    const empty = await tick([]);
    if (empty.alert) return simWorldFailure(`Empty fleet goals should not require a judge host: expected no alert, observed ${empty.alert.line} (count ${empty.alert.count})`);
    if ((await tick([{ ...goal, params: { ...goal.params, cell: 'CASE-1' } }])).alert)
      return simWorldFailure('JUD-only goals cannot use fleet hosts');
    const shortage = await tick([goal]);
    if (shortage.launched !== 0 || shortage.alert?.line !== 'REVIEW fleet unavailable for judge' || shortage.alert.count !== 1)
      return simWorldFailure('Missing real judge shortage');
    const desk = liveDeskStore(root);
    if ((await tick([goal], ['worker'])).launched !== 1) return simWorldFailure('Available judge did not resume dispatch');
    const [job] = desk.list();
    if (job?.params.cell !== 'CASE-0' || job.status !== 'queued') return simWorldFailure('Wrong evidence job');
    if ((await tick([goal])).alert?.count !== 2) return simWorldFailure('Queued evidence still needs a host');
    desk.write({ ...job, status: 'running', host: 'worker', startedAt: new Date(now).toISOString() });
    if ((await tick([goal])).alert?.count !== 2) return simWorldFailure('Running evidence already has a host');
    if (finish(desk, job.key, job.attempt, { rc: 0 }, now)?.status !== 'done') return simWorldFailure('Missing receipt');
    if ((await tick([goal])).alert?.count !== 2) return simWorldFailure('Completed evidence needs no host');
    return { ok: true };
  },
}];
