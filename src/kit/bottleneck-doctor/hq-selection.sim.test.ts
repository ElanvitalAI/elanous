import { expect, test } from 'bun:test';
import { decide, type Facts } from './index.js';
import { loadDoctor } from './live.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/bottleneck-doctor-hq-overload-infra.js';
import { cycle, verify } from './cycle.js';
import { draft, MINUTE } from './index.js';
import { loadCouncil } from '../pipeline-council/node.js';
import { evalSignal } from '../pipeline-council/index.js';

const config = loadDoctor();
const at = Date.parse('2026-12-28T08:00:00Z');
const facts: Facts = { at, throughputAt: null, overloadedHosts: ['hq'],
  metrics: { host_load_per_cpu: 1.6, hq_load_per_cpu: 1.6, infra_red_ratio: 0.75, lands_per_hour: 8 },
  risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} } };
const selected = (f: Facts) => decide(f, config.policy, config.risk, config.targets, config.owners).candidates[0];

test('inherited HQ scene passes with the repair ON and OFF', async () => {
  const events: unknown[] = [];
  for (const scene of simWorldScenarios) {
    const outcome = await scene.run({ recorder: { event: (_name: string, value: unknown) => events.push(value) } } as never);
    expect(outcome).toEqual({ ok: true });
  }
  expect(events).toEqual([{ cause: 'hq-overload-infra', owner: 'GUARDIAN' }, { cause: 'lands_per_hour' }]);
});

test('selects HQ overload only with both HQ and infra evidence', () => {
  expect(selected(facts)).toMatchObject({ cause_key: 'hq-overload-infra', owner: 'GUARDIAN' });
  for (const f of [
    { ...facts, metrics: { ...facts.metrics, hq_load_per_cpu: null } },
    { ...facts, metrics: { ...facts.metrics, infra_red_ratio: null } },
    { ...facts, metrics: { ...facts.metrics, infra_red_ratio: 0 } },
    { ...facts, metrics: { ...facts.metrics, hq_load_per_cpu: 0.5 } },
  ]) expect(selected(f)?.cause_key).not.toBe('hq-overload-infra');
  expect(selected({ ...facts, metrics: { ...facts.metrics, main_red_not_car: 2 } })?.stage).toBe('main');
});

test('an unread HQ load cannot verify an open HQ episode from worker load', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'doctor-hq-verify-'));
  try {
    const candidate = selected(facts)!;
    const settled: string[] = [];
    const ports = { prescribe() {}, settle() { settled.push('settled'); }, notice() {}, succeed() { settled.push('succeed'); } };
    cycle(root, facts, candidate, draft(candidate, at, config.policy), config.policy, ports);
    verify(root, { ...facts, at: at + (config.policy.due_min + config.policy.remeasure_min + 1) * MINUTE,
      metrics: { ...facts.metrics, hq_load_per_cpu: null, host_load_per_cpu: 0.2 } }, config.policy, ports);
    expect(settled).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the active council does not diagnose from a stale HQ signal', async () => {
  const signal = loadCouncil().policy.signals.find(row => row.id === 'hq-overload-infra')!;
  const readings = { doctor: { ok: true, value: { at: new Date(at).toISOString(), metrics: { hq_overload_infra: 1 } } } };
  expect(evalSignal(signal, readings, at).red).toBe(true);
  expect(evalSignal(signal, readings, at + 91 * 60_000).red).toBeNull();
});
