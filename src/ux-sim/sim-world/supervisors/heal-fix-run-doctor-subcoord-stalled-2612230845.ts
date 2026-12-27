// Real TC observation -> RUN-DOCTOR hook, alongside RELEASE-ROCKET's real tick.
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { createBody, type ReleaseRocketDeps, type RunView } from '../../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-RUN-DOCTOR-SUBCOORD-STALLED-2612230845',
  title: 'A failed sub does not stop another relaunch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const start = Date.parse('2026-12-23T08:45:00.000Z');
    const now = (m: number) => new Date(start + m * 60_000);
    const file = prescriptionsPath(root, 'tc');
    const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };
    await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: now(0), actPort: false, mail,
      stageFacts: () => ({ facts: { greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }),
      stageTargets: () => ({ lands_per_hour: 30, greens_per_hour: 10 }),
      subTicks: () => ({ 'RAIL-CANARY': { ageMin: 87, kpiOk: true, kpiLine: 'canary_fail_to_rollback_minutes 0 min (target ≤ 10)', acted: 0, cadence: 'event', unansweredEventAgeMin: 16, answerByMin: 6 } }) });
    const canary = readRx(file).find(r => r.id.includes(':subcoord:stalled:RAIL-CANARY@'));
    if (!canary || canary.actor !== 'RUN-DOCTOR' || !canary.symptom.includes('silent 16 min')) return simWorldFailure('TC did not observe the 16-minute canary stall', JSON.stringify(canary));
    // Keep the row away from its due boundary so all three failures are exercised.
    const calls: string[] = [];
    const tick = (m: number) => subRxTick({ stateRoot: root, actor: 'RUN-DOCTOR', now: now(m), organIds: ['tc'], repair: () => 'REPAIR-CANARY', levers: { relaunch: r => { calls.push(r.kpi); return r.kpi === 'subcoord_silent:RAIL-CANARY' ? { ok: false, why: 'registry refused' } : { ok: true, why: 'queued' }; } } });
    tick(0); tick(1); tick(2);
    const other = rxRow({ id: 'tc:subcoord:stalled:GATE-DESK@2026-12-23T08:45:00.000Z', elan: 'TC', kpi: 'subcoord_silent:GATE-DESK', symptom: 'another stalled sub', actor: 'RUN-DOCTOR', door: 'relaunch GATE-DESK', due: now(120).toISOString(), verify: 'subcoord_silent:GATE-DESK <= 0', succession: ['TC'] }, now(0), loadElanLedgerPolicy());
    appendRx(file, [other]);
    const result = tick(3);
    if (JSON.stringify(calls) !== JSON.stringify(['subcoord_silent:RAIL-CANARY', 'subcoord_silent:RAIL-CANARY', 'subcoord_silent:RAIL-CANARY', 'subcoord_silent:GATE-DESK'])) return simWorldFailure('unaffected sub relaunch blocked', JSON.stringify({ calls, result }));
    const rows = readRx(file);
    if (rows.find(r => r.id === canary.id)?.status !== 'carded' || rows.find(r => r.id === other.id)?.status !== 'done') return simWorldFailure('failure signal or other relaunch missing', JSON.stringify(rows));
    const card = loadCard('release-rocket');
    const none: RunView = { exists: false, done: false, hardStop: null, steps: {} };
    let rehearsal = none;
    const started: string[] = [];
    const clock = { rehearsalAt: '2026-12-23T08:30:00.000Z', cutAt: '2026-12-23T14:30:00.000Z', publishAt: '2026-12-23T16:30:00.000Z' };
    const deps: ReleaseRocketDeps = {
      readRelease: () => ({ version: '0.4.27', published: false, clock, clockSource: 'schedule', run: none, rehearsal, yellow: [] }),
      startRehearsal: version => { started.push(version); rehearsal = { exists: true, done: false, hardStop: null, steps: { cut: 'would-run' } }; return { ok: true, line: 'rehearsal created' }; },
      archiveRehearsal: () => null, post: () => null,
    };
    const body = createBody({ stateRoot: root, card }, deps);
    const report = await tickAgent(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null }, now(3));
    if (JSON.stringify(started) !== JSON.stringify(['0.4.27']) || !report.acted.includes('start-rehearsal:0.4.27')) return simWorldFailure('release rocket did not start its rehearsal', JSON.stringify({ started, report }));
    ctx.recorder.event('isolated-relaunch', { calls, canary: 'carded', other: 'done', release: report.acted });
    return { ok: true };
  },
}];
