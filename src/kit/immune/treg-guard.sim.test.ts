import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { checkTreatment, type TregContext } from './treg.js';
import type { AntigenSignature, Treatment } from './types.js';

const policy: unknown = parse(readFileSync(
  new URL('../../../graphs/policies/immune.yaml', import.meta.url), 'utf8',
));

const requeue: Treatment = { action: 'requeue', target: 'car-17', undo: 'drop-row', grade: 'auto' };
const context: TregContext = {
  policy,
  owner: 'TRAIN-MANAGER',
  target: { id: 'car-17', classes: [] },
  action: { id: 'requeue', destructive: false },
  priorInWindow: [],
  priorInTick: 0,
};
const kill: Treatment = {
  action: 'kill-exact-pid', target: '4412', undo: 'restart fixture job', grade: 'owner-confirm',
};
const proof = {
  exactTarget: '4412',
  ownership: 'fixture actor claim',
  preSnapshot: 'fixture process snapshot',
  supervisorApproval: 'fixture approval receipt',
};
const processContext: TregContext = {
  ...context,
  target: { id: '4412', classes: [] },
  action: { id: 'kill-exact-pid', destructive: true },
  destructiveProof: proof,
};

describe('ELAN-TREG-GUARD synthetic scenes', () => {
  test('protects in-flight cars using ledger facts for an opaque target', () => {
    const verdict = checkTreatment(requeue, {
      ...context,
      target: { id: 'car-17', classes: ['in-flight-train-car'] },
    });
    expect(verdict).toEqual({ allow: false, stop: false, reason: 'tolerated-target:in-flight-train-car' });
    expect(checkTreatment({ ...requeue, target: 'in-flight-train-car' }, {
      ...context, target: { id: 'in-flight-train-car', classes: [] },
    }).allow).toBe(true);
  });

  test.each([true, false])('requires exact PID proof even with destructive=%s', destructive => {
    const action = { id: 'kill-exact-pid', destructive };
    expect(checkTreatment(kill, {
      ...processContext, action, destructiveProof: { ...proof, ownership: undefined },
    }).reason).toBe('missing-ownership-proof');
    expect(checkTreatment(kill, {
      ...processContext, action, destructiveProof: { ...proof, exactTarget: '4413' },
    }).reason).toBe('missing-exact-target');
    expect(checkTreatment(kill, {
      ...processContext, action, destructiveProof: { ...proof, preSnapshot: ' ' },
    }).reason).toBe('missing-pre-snapshot');
    expect(checkTreatment(kill, {
      ...processContext, action, destructiveProof: { ...proof, supervisorApproval: undefined },
    }).reason).toBe('missing-supervisor-approval');
    expect(checkTreatment(kill, { ...processContext, action }).allow).toBe(true);
  });

  test('rejects pattern targets and pattern kill actions even with supplied proof', () => {
    for (const target of ['44*', '-4412', '0', '4412 4413', '9007199254740993']) {
      expect(checkTreatment({ ...kill, target }, {
        ...processContext,
        target: { id: target, classes: [] },
        destructiveProof: { ...proof, exactTarget: target },
      }).allow).toBe(false);
    }
    expect(checkTreatment({ ...kill, action: 'pkill' }, {
      ...processContext, action: { id: 'pkill', destructive: false },
    }).allow).toBe(false);
  });

  test.each(['killall', 'killall-workers', 'sigkill-worker', 'kill9', 'pkill', 'sigterm_worker', 'terminate-worker', 'reap-worker', 'worker-autokill'])(
    'refuses %s with destructive=false and no proof', action => {
      expect(checkTreatment({ ...kill, action }, {
        ...processContext, action: { id: action, destructive: false }, destructiveProof: undefined,
      }).reason).toBe('kill-requires-exact-pid');
    },
  );

  test('allows the explicit T0 non-kill action IDs', () => {
    for (const action of ['reload-skill', 'skills-sync']) {
      expect(checkTreatment({ ...requeue, action }, {
        ...context, action: { id: action, destructive: false },
      }).allow).toBe(true);
    }
  });

  test('uses policy exceptions without allowing kill actions to be exempted', () => {
    const base = policy as Record<string, unknown>;
    const action = 'reload-skill';
    const treatment = { ...requeue, action };
    const ctx = { ...context, action: { id: action, destructive: false } };
    expect(checkTreatment(treatment, { ...ctx, policy: { ...base, non_kill_actions: [] } }).reason)
      .toBe('kill-requires-exact-pid');
    expect(checkTreatment(treatment, { ...ctx, policy: { ...base, non_kill_actions: ['reload-skill'] } }).allow).toBe(true);
    expect(checkTreatment(requeue, { ...context, policy: { ...base, non_kill_actions: ['worker-autokill'] } }).reason)
      .toBe('invalid-policy');
  });

  test('refuses missing or invalid parsed policies even when the tick limit would fire', () => {
    for (const yaml of [
      '',
      'tolerance: []',
      'tolerance: in-flight-train-car\nstorm: {same_target_same_action_max: 3, treatments_per_tick_max: 10}',
      'tolerance: [1]\nstorm: {same_target_same_action_max: 3, treatments_per_tick_max: 10}',
      'tolerance: []\nstorm: {same_target_same_action_max: 0, treatments_per_tick_max: 10}',
      'tolerance: []\nstorm: {same_target_same_action_max: 3, treatments_per_tick_max: 1.5}',
      'tolerance: []\nstorm: {same_target_same_action_max: "3", treatments_per_tick_max: 10}',
    ]) {
      expect(checkTreatment(requeue, { ...context, policy: parse(yaml), priorInTick: 10 }))
        .toEqual({ allow: false, stop: false, reason: 'invalid-policy' });
    }
    const { policy: _missing, ...withoutPolicy } = context;
    expect(checkTreatment(requeue, withoutPolicy)).toEqual({ allow: false, stop: false, reason: 'invalid-policy' });
  });

  test('refuses unverified target or action facts without emitting a storm signal', () => {
    const overLimit = { ...context, priorInWindow: [requeue, requeue, requeue], priorInTick: 10 };
    expect(checkTreatment(requeue, { ...overLimit, target: { id: 'car-18', classes: [] } }))
      .toEqual({ allow: false, stop: false, reason: 'target-facts-mismatch' });
    expect(checkTreatment(requeue, { ...overLimit, action: { id: 'mark', destructive: false } }))
      .toEqual({ allow: false, stop: false, reason: 'unknown-action' });
  });

  test('requires undo for every treatment grade', () => {
    for (const grade of ['auto', 'owner-confirm', 'signal-only'] as const) {
      expect(checkTreatment({ ...requeue, grade }, context).allow).toBe(true);
      expect(checkTreatment({ ...requeue, grade, undo: '' }, context).reason).toBe('missing-undo');
      expect(checkTreatment({ ...requeue, grade, undo: ' \t\n' }, context).allow).toBe(false);
    }
  });

  test('allows three matching treatments and stops the fourth in the window and returns a COS owner signal', () => {
    const firstWindow = [requeue, { ...requeue, target: 'car-18' }, { ...requeue, action: 'mark' }];
    expect(checkTreatment(requeue, { ...context, priorInWindow: firstWindow }).allow).toBe(true);
    const thirdWindow = [...firstWindow, requeue];
    expect(checkTreatment(requeue, { ...context, priorInWindow: thirdWindow }).allow).toBe(true);
    expect(checkTreatment(requeue, { ...context, priorInWindow: [...thirdWindow, requeue] })).toEqual({
      allow: false, stop: true, reason: 'repeat-limit',
      signal: {
        kind: 'immune-storm', reason: 'repeat-limit', owner: 'TRAIN-MANAGER', target: 'car-17', action: 'requeue',
      },
    });
  });

  test('allows the tenth treatment in a tick and stops the eleventh', () => {
    expect(checkTreatment(requeue, { ...context, priorInTick: 9 }).allow).toBe(true);
    expect(checkTreatment(requeue, { ...context, priorInTick: 10 }).signal?.reason).toBe('tick-limit');
  });

  test('stops immediate re-creation of the same antigen on the same target', () => {
    const antigen: AntigenSignature = {
      zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17',
    };
    const outcome = { treatment: requeue, treatedAntigen: antigen };
    expect(checkTreatment(requeue, {
      ...context, immediateOutcome: { ...outcome, observedAntigen: { ...antigen, target: 'car-18' } },
    }).allow).toBe(true);
    expect(checkTreatment(requeue, {
      ...context, immediateOutcome: { ...outcome, observedAntigen: { ...antigen } },
    }).signal?.reason).toBe('antigen-recreated');
  });
});
