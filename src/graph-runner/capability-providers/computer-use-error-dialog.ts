// A bounded recovery on a fresh, in-scope capture; never interpret arbitrary dialog text as approval.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { ScreenFrame } from '../../../apps/desktop/src/computer-use-ledger.js';
import { COMPUTER_USE_POLICY_FILE } from './computer-use-supervisor.js';

export function errorDialogDismissal(frame: ScreenFrame, file: string | URL = COMPUTER_USE_POLICY_FILE) {
  const dialogs = frame.regions.filter(region => region.role === 'dialog');
  if (!dialogs.length) return { kind: 'none' } as const;
  const rules: unknown = parse(readFileSync(file, 'utf8'))?.error_dialog_autoclose;
  if (!Array.isArray(rules)) throw new Error('invalid error dialog policy');
  const allowed = rules.filter((rule): rule is { title: string; button: string } =>
    rule && typeof rule.title === 'string' && rule.title.trim().length > 0 &&
    typeof rule.button === 'string' && rule.button.trim().length > 0);
  const dialog = dialogs[0]!;
  const rule = dialogs.length === 1 && allowed.find(rule => rule.title === dialog.name);
  if (!rule) return { kind: 'blocked' } as const;
  const [left, top, right, bottom] = dialog.rect;
  if (![left, top, right, bottom].every(Number.isFinite) || left < 0 || top < 0 ||
    right > frame.width || bottom > frame.height || left >= right || top >= bottom)
    return { kind: 'blocked' } as const;
  const controls = frame.regions.filter(region => region !== dialog);
  // A single affirmative acknowledgement only: no prompt, second button, or unrelated control.
  const button = controls[0];
  if (controls.length !== 1 || button?.role !== 'button' || button.name !== rule.button)
    return { kind: 'blocked' } as const;
  const [x0, y0, x1, y1] = button.rect;
  if (![x0, y0, x1, y1].every(Number.isFinite) || x0 < left || y0 < top ||
    x1 > right || y1 > bottom || x0 >= x1 || y0 >= y1)
    return { kind: 'blocked' } as const;
  return { kind: 'dismiss', x: (x0 + x1) / 2, y: (y0 + y1) / 2 } as const;
}
