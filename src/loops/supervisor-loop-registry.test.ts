import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import {
  findSupervisorLoopByRef,
  loadSupervisorLoopYamls,
  simulateSupervisorLoopTick,
} from './supervisor-loop-registry.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

describe('SUPERVISOR-LOOP-YAMLS', () => {
  test('materializes all 6 supervisor loop YAMLs under graphs/loops/ with valid D1/D2/D3 policies, triggers, knowledgePacks, and supervisionGraph', () => {
    const all = loadSupervisorLoopYamls(REPO_ROOT);
    const ids = all.map((item) => item.id);
    for (const expectedRef of [
      'loop:run-supervisor@1',
      'loop:run-doctor@1',
      'loop:autopsy@1',
      'loop:review-guard@1',
      'loop:train-manager@1',
      'loop:dispatch@1',
      'loop:rla@1',
    ]) {
      expect(ids).toContain(expectedRef);
    }

    for (const shortName of [
      'run-supervisor',
      'run-doctor',
      'autopsy',
      'review-guard',
      'train-manager',
      'dispatch',
    ]) {
      const byShort = findSupervisorLoopByRef(shortName, REPO_ROOT);
      const byFull = findSupervisorLoopByRef(`loop:${shortName}@1`, REPO_ROOT);
      expect(byShort).not.toBeNull();
      expect(byFull).toEqual(byShort);
      expect(byShort!.path).toBe(`graphs/loops/${shortName}.loop.yaml`);
      expect(byShort!.policy.d1.length > 0).toBe(true);
      expect(byShort!.policy.d2.length > 0).toBe(true);
      expect(byShort!.policy.d3.length > 0).toBe(true);
      expect(byShort!.knowledgePacks.length > 0).toBe(true);
      expect(byShort!.supervisionGraph.startsWith('graphs/')).toBe(true);
    }
  });

  test('executes simulated supervision ticks with D1 auto-execute, D2 coordinator escalation, D3 human escalation, and fail-closed refusals', () => {
    const fixedNow = '2026-12-02T00:00:00.000Z';

    // D1 auto-execute on matching trigger
    const d1Tick = simulateSupervisorLoopTick({
      ref: 'loop:run-supervisor@1',
      event: 'run.stalled',
      action: 'checkpoint',
      root: REPO_ROOT,
      now: fixedNow,
    });
    expect(d1Tick).toMatchObject({
      ref: 'loop:run-supervisor@1',
      matchedTrigger: true,
      decisionTier: 'D1',
      outcome: 'auto-execute',
      supervisionGraph: 'graphs/triggers/run-supervisor-agent.yaml',
      at: fixedNow,
    });

    // D2 coordinator escalation
    const d2Tick = simulateSupervisorLoopTick({
      ref: 'loop:review-guard@1',
      event: 'review.cap-reached',
      action: 'issue-waiver-card',
      root: REPO_ROOT,
      now: fixedNow,
    });
    expect(d2Tick).toMatchObject({
      ref: 'loop:review-guard@1',
      matchedTrigger: true,
      decisionTier: 'D2',
      outcome: 'escalate-coordinator',
    });

    // D3 human approval escalation
    const d3Tick = simulateSupervisorLoopTick({
      ref: 'loop:train-manager@1',
      event: 'pr.merge-conflict',
      action: 'emergency-stop',
      root: REPO_ROOT,
      now: fixedNow,
    });
    expect(d3Tick).toMatchObject({
      ref: 'loop:train-manager@1',
      matchedTrigger: true,
      decisionTier: 'D3',
      outcome: 'escalate-human',
    });

    // Unmatched trigger is ignored cleanly
    const ignoredTick = simulateSupervisorLoopTick({
      ref: 'loop:autopsy@1',
      event: 'unrelated.signal',
      action: 'classify-failure',
      root: REPO_ROOT,
      now: fixedNow,
    });
    expect(ignoredTick).toMatchObject({
      matchedTrigger: false,
      decisionTier: 'refused',
      outcome: 'ignored',
    });

    // Undeclared action is refused fail-closed
    const refusedTick = simulateSupervisorLoopTick({
      ref: 'loop:dispatch@1',
      event: 'cell.ready',
      action: 'force-push-main',
      root: REPO_ROOT,
      now: fixedNow,
    });
    expect(refusedTick).toMatchObject({
      matchedTrigger: true,
      decisionTier: 'refused',
      outcome: 'refused',
    });
  });
});
