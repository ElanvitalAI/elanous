import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { reviewNumbers } from '../../../kit/review-loop/fleet.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { collect, finish } from '../../../kit/gate-desk/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { BUTLER_SEAT } from '../../../judge-butler/memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-LEAD-ELASTIC-FLEET-PROOF',
  title: 'REVIEW dispatches queued heads and judge evidence, drains and hands off shortages',
  async run(ctx) {
    const stateRoot = ctx.universeRoot, card = loadCard('review-loop');
    const w = world(stateRoot, 300, 0), now = new Date(w.now());
    const since = new Date(+now - 600 * 60_000).toISOString();
    const queue = [...w.cells.keys()].map(cell => ({ cell, since, lane: 'butler' }));
    const path = join(stateRoot, 'loop-agents/judge-butler');
    mkdirSync(path, { recursive: true });
    const deviceTopics = ['DEVICE-PHONE-1', 'DEVICE-PHONE-2'];
    const save = () => writeFileSync(join(path, 'last-tick.json'), JSON.stringify({ level: 'live', at: now, queue, deviceTopics,
      fleetGoals: queue.map(({cell}, i) => ({ kind: 'sim-scene', params: { cell, world: 'supervisors',
        scene: 'SYNTHETIC', pr: String(43000+i), head: (43000+i).toString(16).padStart(40,'0') } })) }));
    save();
    const starts: number[] = [], policy = loadReviewMixPolicy();
    let rows = Array.from({length: 6}, (_, i) => ({ pr: i+1, head: String(i+1).padStart(40,'0'),
      event: 'decision', cls: 'review-required', at: since }));
    let room = { review: ['body-a','body-b'], judge: ['body-c','body-d'] };
    const deps: ReviewLoopDeps = {
      fleetRoom: () => room, landRows: () => rows, freeSlots: () => 2,
      decide: pr => decideReviewer({ pr, policy, signals: null }), result: () => null,
      alive: () => true, logTail: () => '', release() {}, heartbeat() {}, stop: () => true,
      writeTriage: () => true, post: () => null,
      start(pr, _head, _reviewer, _log, opts) {
        if (opts?.fleetHost) starts.push(pr);
        return { ok: true, token: String(pr), pid: pr };
      },
    };
    const tick = () => withPolicies(card.policies, async () => {
      const body = createReviewLoopBody({ stateRoot, card }, deps);
      const input = { now, card } as BodyCtx;
      const obs = await body.observe(input) as Observation;
      const plan = body.plan(obs, input);
      for (const p of plan) await body.actions[p.action]!.run(p.target ?? '', { ...input, obs, by: 'test' });
      return plan.map(p => p.action);
    });
    await tick();
    const desk = liveDeskStore(stateRoot), jobs = desk.list();
    ctx.recorder.event('review.fleet', { pending: queue.length, jobs: jobs.length, starts });
    if (jobs.length !== 2 || starts.length !== 2) return simWorldFailure('Expected two judge goals and two R1 fleet starts');
    const ready = jobs.map(j => {
      desk.write({ ...j, status: 'running' });
      const receipt = finish(desk, j.key, j.attempt, { rc: 0 }, +now);
      if (receipt?.status !== 'done') throw Error('Missing desk receipt');
      return w.cells.get(receipt.params.cell!)!;
    });
    const signed = await w.tick({ desk: { collect: () => collect(desk, BUTLER_SEAT), submit: () => { throw Error('Duplicate'); } } }, ready);
    for (const id of signed.signed) queue.splice(queue.findIndex(q => q.cell === id), 1);
    save();
    const numbers = reviewNumbers(stateRoot, w.now());
    if (numbers.judge_pending !== 298 || numbers.judge_pending_max !== 300 || numbers.signs_per_hour !== 2 || numbers.fleet_review_goals_success_ratio !== 1 ||
      numbers.review_wait_p50_min !== 600) return simWorldFailure(JSON.stringify(numbers));
    room = { review: [], judge: [] };
    await tick();
    if (!failures(stateRoot).some(r => r.ref === 'judge' && r.evidence?.includes('reserve'))) return simWorldFailure('Missing capacity handoff');
    await tick();
    if (failures(stateRoot).some(r => r.line.startsWith('REVIEW fleet unavailable for device-'))) return simWorldFailure('Device evidence incorrectly entered the repair inbox');
    if (JSON.stringify(JSON.parse(require('node:fs').readFileSync(join(path, 'last-tick.json'), 'utf8')).deviceTopics) !== JSON.stringify(deviceTopics)) return simWorldFailure('Device evidence was hidden');
    queue.length = 0; rows = []; save();
    if ((await tick()).includes('fleet-scale') || desk.list().length !== 2) return simWorldFailure('Did not scale in');
    return { ok: true };
  },
}];
