import { expect, test } from 'bun:test';
import { planPrintDialog, validatePrintTarget } from './print-dialog.js';

const dialog = { window: 'Print', buttons: [{ label: 'Print', enabled: true, x: 42, y: 17 }], approved: true };
test('one explicitly approved print action', () => {
  expect(planPrintDialog(dialog)).toEqual({ mode: 'approved', action: { kind: 'click', x: 42, y: 17 }, reason: 'Print action approved.' });
  expect(validatePrintTarget(planPrintDialog(dialog))).toEqual({ allowed: true, action: { kind: 'click', x: 42, y: 17 } });
});
test('unknown, ambiguous, disabled and unapproved screens never produce input', () => {
  for (const observation of [
    { ...dialog, window: 'Other' }, { ...dialog, approved: false },
    { ...dialog, buttons: [...dialog.buttons, ...dialog.buttons] },
    { ...dialog, buttons: [{ ...dialog.buttons[0]!, enabled: false }] },
    { ...dialog, buttons: [{ ...dialog.buttons[0]!, x: NaN }] },
  ]) {
    const plan = planPrintDialog(observation);
    expect(plan.mode).toBe('dry-run');
    expect(plan.action).toBeNull();
    expect(validatePrintTarget(plan).allowed).toBe(false);
  }
});
