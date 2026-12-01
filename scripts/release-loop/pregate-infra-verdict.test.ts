import { describe, expect, test } from 'bun:test';
import {
  assignSimScenariosToHosts,
  classifyPregateFocusedVerdict,
  loadPregateInfraVerdictPolicy,
  selectSimEligibleHosts,
} from './pregate-infra-verdict.js';

describe('PREGATE-INFRA-ERROR-NOT-REGRESSION', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadPregateInfraVerdictPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.infraOutcomeKinds).toEqual(['sandbox-failed', 'infra-error', 'unmeasured']);
    expect(policy.simRequiredCapabilities).toEqual(['network-isolation']);
    expect(policy.infraVerdictCode).toBe('UNMEASURED_HOST_DEFECT');
  });

  test('classifies sandbox-failed and infra-error as UNMEASURED_HOST_DEFECT, never FOCUSED_NEW_FAILURE', () => {
    const report = classifyPregateFocusedVerdict([
      { scenarioId: 'sim-a', hostId: 'runner-alpha', outcome: 'pass' },
      {
        scenarioId: 'sim-b',
        hostId: 'runner-no-netns',
        outcome: 'sandbox-failed',
        hostDefectCode: 'netns_unavailable',
      },
      {
        scenarioId: 'sim-c',
        hostId: 'runner-no-netns',
        outcome: 'infra-error',
        hostDefectCode: 'container_runtime_down',
      },
    ]);

    expect(report.verdict).toBe('UNMEASURED_HOST_DEFECT');
    expect(report.verdictKo).toBe('미측정·호스트 결함');
    expect(report.isRegression).toBe(false);
    expect(report.unmeasuredHostDefect).toBe(true);
    expect(report.infraDefectIds).toEqual(['sim-b', 'sim-c']);
    expect(report.affectedHosts).toEqual(['runner-no-netns']);
  });

  test('preserves FOCUSED_NEW_FAILURE when a real regression occurs alongside an infra defect', () => {
    const report = classifyPregateFocusedVerdict([
      { scenarioId: 'sim-a', hostId: 'runner-alpha', outcome: 'fail' },
      { scenarioId: 'sim-b', hostId: 'runner-no-netns', outcome: 'sandbox-failed' },
    ]);

    expect(report.verdict).toBe('FOCUSED_NEW_FAILURE');
    expect(report.isRegression).toBe(true);
    expect(report.unmeasuredHostDefect).toBe(true);
    expect(report.regressionIds).toEqual(['sim-a']);
    expect(report.infraDefectIds).toEqual(['sim-b']);
  });

  test('assigns zero sim scenarios to hosts missing network-isolation capability and fails closed when none qualify', () => {
    const hosts = [
      { hostId: 'runner-no-isolation', capabilities: ['bun', 'tsc'], healthy: true },
      { hostId: 'runner-unhealthy', capabilities: ['bun', 'network-isolation'], healthy: false },
      { hostId: 'runner-capable-1', capabilities: ['bun', 'network-isolation'], healthy: true },
      { hostId: 'runner-capable-2', capabilities: ['bun', 'network-isolation'], healthy: true },
    ];

    const sel = selectSimEligibleHosts(hosts);
    expect(sel.eligibleHosts).toEqual(['runner-capable-1', 'runner-capable-2']);
    expect(sel.excludedHosts).toEqual([
      {
        hostId: 'runner-no-isolation',
        reason: 'missing_capability',
        missingCapabilities: ['network-isolation'],
      },
      {
        hostId: 'runner-unhealthy',
        reason: 'unhealthy',
        missingCapabilities: [],
      },
    ]);

    const assigned = assignSimScenariosToHosts(['s1', 's2', 's3'], hosts);
    expect(assigned.ok).toBe(true);
    expect(assigned.assignments.some((a) => a.hostId === 'runner-no-isolation')).toBe(false);
    expect(assigned.assignments.map((a) => a.hostId)).toEqual([
      'runner-capable-1',
      'runner-capable-2',
      'runner-capable-1',
    ]);

    const noneCapable = assignSimScenariosToHosts(['s1'], [
      { hostId: 'runner-no-isolation', capabilities: ['bun'], healthy: true },
    ]);
    expect(noneCapable.ok).toBe(false);
    expect(noneCapable.reasonCode).toBe('no_capable_sim_host');
    expect(noneCapable.assignments).toEqual([]);
  });
});
