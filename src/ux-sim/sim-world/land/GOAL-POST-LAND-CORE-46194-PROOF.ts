import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cycle, doctorHome, verify } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { evalSignal, foldTable, minutesLine } from '../../../kit/pipeline-council/index.js';
import { loadCouncil } from '../../../kit/pipeline-council/node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-46194-PROOF',
  title: 'Unmeasured test-run data is not treated as healthy or failed',
  async run({ universeRoot, recorder }) {
    const config = loadDoctor();
    const at = Date.parse('2026-12-14T00:16:00Z');
    const facts: Facts = { at, throughputAt: null, overloadedHosts: [],
      risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} },
      metrics: { test_run_queued: 148, test_run_running: 0, test_run_oldest_wait: 44, test_run_queued_not_running: 0 } };
    const diagnose = (metrics: Facts['metrics']) => diagnoseBottleneck({ ...facts, metrics }, config).prescription;
    const rx = diagnose(facts.metrics);
    if (!rx) return { ok: false, diff: 'expected initial test-run prescription' };
    const events: string[] = [];
    const ports = { prescribe() {}, settle() { events.push('settle'); }, notice() {}, succeed() { events.push('succeed'); } };
    cycle(universeRoot, facts, rx, rx, config.policy, ports);
    events.length = 0;
    verify(universeRoot, { ...facts, at: at + (config.policy.due_min + config.policy.remeasure_min + 1) * MINUTE,
      metrics: { ...facts.metrics, test_run_queued: null } }, config.policy, ports);
    const state = JSON.parse(readFileSync(join(doctorHome(universeRoot), 'state.json'), 'utf8'));
    recorder.event('doctor.unmeasured-verification', { failures: state.episodes[0]?.failures, events });
    if (state.episodes[0]?.failures !== 0 || events.length !== 0) return { ok: false, diff: 'unmeasured queue caused failure or succession' };

    for (const missing of ['test_run_oldest_wait', 'test_run_running'] as const) {
      const other = diagnose({ review_tick_health: 58, test_run_queued: 3, test_run_oldest_wait: 44,
        test_run_running: 0, test_run_queued_not_running: 20, [missing]: null });
      recorder.event('doctor.unmeasured-condition', { missing, reason: other?.cause_reason });
      if (!other?.cause_reason?.includes('미측정')) return { ok: false, diff: `missing ${missing} was not disclosed` };
    }

    const { policy, owners } = loadCouncil();
    const readings = { doctor: { ok: true, value: { metrics: { greens_per_hour: 12, 'target:greens_per_hour': 10 } } },
      job_capacity: { ok: true, value: { last: { at: new Date(at - (config.policy.max_fact_age_min + 1) * MINUTE).toISOString(),
        lanes: [{ lane: 'test-run', queued: 148, running: 0, oldestAgeMin: 44 }] } } } };
    const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
    const signal = verdicts.find(v => v.id === 'test_run_oldest_wait');
    const stage = foldTable(policy, verdicts, owners).find(row => row.id === signal?.stage);
    const line = stage ? minutesLine([stage]) : '';
    recorder.event('council.expired-capacity', { signal: signal?.id, state: stage?.state, unmeasured: stage?.unmeasured, line });
    if (!signal || !stage || !stage.unmeasured.includes(signal.id) || stage.state === 'green' || !line.includes(signal.id))
      return { ok: false, diff: 'expired test-run capacity was hidden or reported green' };
    return { ok: true };
  },
}];
