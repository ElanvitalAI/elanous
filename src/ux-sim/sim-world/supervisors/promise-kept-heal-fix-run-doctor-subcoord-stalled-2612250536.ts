// Replay the landing scene unchanged, then exercise the real shared RUN-DOCTOR hook and registry.
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { liveSubRxTickFor } from '../../../kit/elan-organ/rx-levers-live.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { listFires, openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldScenarios as original } from './heal-fix-run-doctor-subcoord-stalled-2612250536.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HEAL-FIX-RUN-DOCTOR-SUBCOORD-STALLED-2612250536',
  title: 'RUN-DOCTOR uses its wired relaunch without holding the line',
  async run(ctx) {
    const old = await original[0]!.run(ctx);
    if (!old.ok) return old;
    const root = join(ctx.universeRoot, 'live-replay');
    mkdirSync(root, { recursive: true });
    const start = Date.parse('2026-12-25T05:36:00.000Z');
    const now = (m: number) => new Date(start + m * 60_000);
    const db = openTriggerRegistry(root);
    try { registerTrigger(db, readTriggerDecl('graphs/triggers/gate-desk-agent.yaml', process.cwd()), { now: now(0) }); }
    finally { db.close(); }
    const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };
    await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: now(0), actPort: false, mail,
      stageFacts: () => ({ facts: { greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }),
      stageTargets: () => ({ lands_per_hour: 30, greens_per_hour: 10 }),
      subTicks: () => ({ 'JUDGE-BUTLER': { ageMin: 87, kpiOk: true, kpiLine: 'judge_queue_median_wait 100 s (target <= 240)', acted: 0, cadence: 'event', unansweredEventAgeMin: 18, answerByMin: 6 } }),
    });
    const file = prescriptionsPath(root, 'tc');
    const butler = readRx(file).find(r => r.id.includes(':subcoord:stalled:JUDGE-BUTLER@'));
    if (!butler || butler.actor !== 'RUN-DOCTOR' || !butler.symptom.includes('silent 18 min')) return simWorldFailure('expected observed 18-minute RUN-DOCTOR prescription', JSON.stringify(butler));
    // The registry has no JUDGE-BUTLER trigger: three genuine refusals, not a fake lever.
    const repairs: string[] = [];
    const tick = (m: number) => liveSubRxTickFor(root, 'run-doctor', now(m), (cause, evidence) => { repairs.push(`${cause}: ${evidence}`); return 'REPAIR-JUDGE-BUTLER'; });
    const attempts = [tick(0), tick(1), tick(2)];
    if (attempts.some(x => x.why || x.result?.held.length !== 1)) return simWorldFailure('expected three held registry refusals', JSON.stringify(attempts));
    const other = rxRow({ id: 'tc:subcoord:stalled:GATE-DESK@2026-12-25T05:36:00.000Z', elan: 'TC', kpi: 'subcoord_silent:GATE-DESK', symptom: 'another stalled sub', actor: 'RUN-DOCTOR', door: 'relaunch GATE-DESK', due: now(120).toISOString(), verify: 'subcoord_silent:GATE-DESK <= 0', succession: ['TC'] }, now(0), loadElanLedgerPolicy());
    appendRx(file, [other]);
    const result = tick(3);
    const rows = readRx(file);
    const registry = openTriggerRegistry(root);
    let fires;
    try { fires = listFires(registry, 'gate-desk-agent'); } finally { registry.close(); }
    const log = readFileSync(join(root, 'elan', 'rx-levers', 'RUN-DOCTOR.jsonl'), 'utf8');
    const observed = { result, rows, fires, repairs, log };
    if (result.why || rows.find(r => r.id === butler.id)?.status !== 'carded' || rows.find(r => r.id === other.id)?.status !== 'done' || repairs.length !== 1 || !fires.some(f => f.reason?.includes(other.id)) || (log.match(/"result":"failed"/g) ?? []).length !== 3 || !log.includes('not registered')) return simWorldFailure('expected three failed relaunches, one repair signal, and GATE-DESK queued and done without intervention', JSON.stringify(observed));
    // A later tick must not repeat either the repair signal or the successful queued relaunch.
    const repeated = tick(4);
    const afterRepeat = readRx(file);
    const repeatRegistry = openTriggerRegistry(root);
    let repeatFires;
    try { repeatFires = listFires(repeatRegistry, 'gate-desk-agent'); } finally { repeatRegistry.close(); }
    if (repeated.why || repairs.length !== 1 || afterRepeat.find(r => r.id === butler.id)?.status !== 'carded' || afterRepeat.find(r => r.id === other.id)?.status !== 'done' || repeatFires.filter(f => f.reason?.includes(other.id)).length !== 1) return simWorldFailure('expected later tick to retain isolation without duplicating repair or queued relaunch', JSON.stringify({ repeated, afterRepeat, repeatFires, repairs }));
    ctx.recorder.event('live-isolated-relaunch', observed);
    return { ok: true };
  },
}];
