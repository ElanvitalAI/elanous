import { expect, test } from 'bun:test';
import { probeCentralSupplyBaseline, simWorldScenarios } from './elan-body-brain-central-supply.js';

test('ELAN-BODY-BRAIN-CENTRAL-SUPPLY-1 records origin/main RED for the completion event and GREEN for an out-of-condition input', () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['ELAN-BODY-BRAIN-CENTRAL-SUPPLY']);
  const verdicts = [1, 2, 3].map((seed) => probeCentralSupplyBaseline(seed));
  console.log(JSON.stringify({ baselineVerdict: verdicts[0] }));
  for (const verdict of verdicts) {
    expect(verdict.cell).toBe('ELAN-BODY-BRAIN-CENTRAL-SUPPLY-1');
    expect(verdict.saturatedSeats).toBe(3);
    expect(verdict.steps.every((step) => step.action === 'propose-provider-switch' || step.action === 'resume-llm' || step.action === 'propose-brain-handoff')).toBe(true);
    expect(verdict.reservedShareKept).toBe(false);
    expect(verdict.switchedInsideTick).toBe(false);
    expect(verdict.billedPath).toBe(0);
    expect(verdict.c1Verdict).toBe('red');
    expect(verdict.e1OutOfConditionUnchanged).toBe(true);
    expect(verdict.e1Verdict).toBe('green');
    expect(verdict.baseline).toBe('RED');
  }
});
