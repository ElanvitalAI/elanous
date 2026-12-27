import { expect, test } from 'bun:test';
import type { ScreenFrame } from '../../rtcu/screen-ledger-policy.js';
import { errorDialogDismissal } from './computer-use-error-dialog.js';

const frame: ScreenFrame = { app: 'FixtureApp', width: 10, height: 10, pixels: new Uint8Array(400), regions: [
  { kind: 'window', role: 'dialog', name: 'Connection lost. Please try again.', rect: [0, 0, 6, 6] },
  { kind: 'field', role: 'button', name: 'OK', rect: [2, 2, 4, 4] },
] };

test('only the policy-listed dialog and its named button are dismissed', () => {
  const allowed = errorDialogDismissal(frame);
  expect(allowed, `expected named OK button at (3,3); observed ${JSON.stringify(allowed)}`).toEqual({
    kind: 'dismiss', title: 'Connection lost. Please try again.', x: 3, y: 3,
  });
  const unknown = errorDialogDismissal({ ...frame, regions: [{ ...frame.regions[0]!, name: 'Delete everything?' }, frame.regions[1]!] });
  expect(unknown, `expected unknown dialog blocked; observed ${JSON.stringify(unknown)}`).toEqual({ kind: 'blocked' });
  const wrongButton = errorDialogDismissal({ ...frame, regions: [frame.regions[0]!, { ...frame.regions[1]!, name: 'Cancel' }] });
  expect(wrongButton, `expected wrong button blocked; observed ${JSON.stringify(wrongButton)}`).toEqual({ kind: 'blocked' });
});
