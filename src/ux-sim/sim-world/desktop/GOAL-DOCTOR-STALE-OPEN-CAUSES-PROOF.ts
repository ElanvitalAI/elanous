import { appendLedger } from '../../../land-graph/land-graph.js';
import { cycle, ongoingCandidate, verify, type Ports } from '../../../kit/bottleneck-doctor/cycle.js';
import { decide, draft, MINUTE, type Draft } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DOCTOR-STALE-OPEN-CAUSES-PROOF',
  title: 'Recheck old land prescriptions against each refusal class at the observation tick',
  async run({ universeRoot: root, recorder, seed }) {
    const config = loadDoctor();
    const { policy, targets, risk, owners } = config;
    const ratchet = 'land-ratchet', conflict = 'land-merge-conflict';
    const ratchetLimit = policy.refusal_at_least?.[ratchet];
    const conflictLimit = policy.refusal_at_least?.[conflict];
    if (!ratchetLimit || !conflictLimit) return { ok: false, reason: 'missing refusal thresholds', diff: JSON.stringify(policy.refusal_at_least ?? {}) };
    const now = Date.parse('2026-12-18T21:15:00+09:00');
    const read = (at: number) => observe(root, at, config, {
      idle: async () => null, jobKindZeroSuccess: async () => [], env: { NODE_ENV: 'test' },
    });
    const settled: string[] = [];
    const ports: Ports = { prescribe() {}, notice() {}, settle(row) {
      if (row.state === 'verified') settled.push(row.cause_key);
    } };
    // Open pre-migration prescriptions through the real cycle, outside each other's delivery throttle.
    const old: Draft[] = [];
    let at = now - (policy.ongoing_min + policy.due_min + policy.remeasure_min + policy.owner_window_min) * MINUTE;
    for (const cause_key of [ratchet, conflict]) {
      const cause = risk.bottlenecks.find(row => row.id === cause_key)!;
      const bound = targets.landsPerHour;
      const rx = { cause_key, stage: cause.stage, owner: cause.owner, action: cause.knob, score: 1,
        metric: 'lands_per_hour', below: true, bound, verify: `lands_per_hour>=${bound}`,
        due_at: new Date(at + policy.due_min * MINUTE).toISOString() };
      const report = cycle(root, await read(at), rx, rx, policy, ports);
      if (report.outcome !== 'prescribed') return { ok: false, reason: 'legacy setup failed', diff: JSON.stringify(report) };
      old.push(rx);
      at += policy.owner_window_min * MINUTE;
    }
    const check = async (tick: number, lands: number) => {
      const obs = await read(tick);
      const facts = { ...obs, metrics: { lands_per_hour: lands, [ratchet]: obs.metrics[ratchet] ?? null, [conflict]: obs.metrics[conflict] ?? null } };
      verify(root, facts, policy, ports);
      const open = old.filter(rx => ongoingCandidate(root, [rx])).map(rx => rx.cause_key);
      const selected = draft(decide(facts, policy, risk, targets, owners).candidates[0], tick, policy);
      const result = { open, settled: [...settled], selected, metrics: facts.metrics };
      recorder.event('doctor.verify', result);
      return result;
    };
    const missing = await check(now - MINUTE, targets.landsPerHour);
    if (missing.open.length !== old.length) return { ok: false, reason: 'missing ledger closed a cause', diff: JSON.stringify(missing) };

    const refuse = (cls: 'ratchet-preflight' | 'merge-conflict', tick: number) =>
      appendLedger(root, { event: 'refused', cls, at: new Date(tick).toISOString(), mode: 'live', pr: seed, head: cls });
    for (let i = 1; i < ratchetLimit; i++) refuse('ratchet-preflight', now);
    refuse('ratchet-preflight', now + MINUTE);
    for (let i = 0; i < conflictLimit; i++) refuse('merge-conflict', now);
    const low = await check(now, 0);
    if (low.metrics[ratchet] !== ratchetLimit - 1 || low.metrics[conflict] !== conflictLimit
      || low.open.join() !== conflict || low.settled.join() !== ratchet || low.selected?.verify !== `${conflict}<${conflictLimit}`)
      return { ok: false, reason: 'only the conflict at threshold should remain actionable', diff: JSON.stringify(low) };
    const high = await check(now + MINUTE, targets.landsPerHour);
    if (high.open.join() !== conflict || high.settled.join() !== ratchet)
      return { ok: false, reason: 'throughput closed an active conflict', diff: JSON.stringify(high) };
    const expired = await check(now + MINUTE + policy.max_fact_age_min * MINUTE + MINUTE, 0);
    if (expired.open.length || expired.settled.join() !== [ratchet, conflict].join() || old.some(rx => rx.cause_key === expired.selected?.cause_key))
      return { ok: false, reason: 'expired refusals remained actionable', diff: JSON.stringify(expired) };
    return { ok: true };
  },
}];
