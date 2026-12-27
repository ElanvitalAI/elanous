// A bounded recovery on a fresh, in-scope capture; never interpret arbitrary dialog text as approval.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { FrameRegion, Rect, ScreenFrame } from '../../rtcu/screen-ledger-policy.js';
import { COMPUTER_USE_POLICY_FILE } from './computer-use-supervisor.js';

const validRect = ([x0, y0, x1, y1]: Rect, bx0: number, by0: number, bx1: number, by1: number) =>
  [x0, y0, x1, y1].every(Number.isFinite) && x0 >= bx0 && y0 >= by0 && x1 <= bx1 && y1 <= by1 && x0 < x1 && y0 < y1;

const rectsOverlap = (a: Rect, b: Rect) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

const layerOf = (r: FrameRegion) => (typeof r.zIndex === 'number' && Number.isFinite(r.zIndex) ? r.zIndex : 0);

export function errorDialogDismissal(frame: ScreenFrame, file: string | URL = COMPUTER_USE_POLICY_FILE) {
  const indexed = frame.regions.map((region, order) => ({ region, order }));
  const dialogEntries = indexed.filter(({ region }) => region.role === 'dialog');
  if (!dialogEntries.length) return { kind: 'none' } as const;
  const parsed = parse(readFileSync(file, 'utf8'));
  const rules: unknown = parsed?.error_dialog_autoclose;
  if (!Array.isArray(rules)) throw new Error('invalid error dialog policy');
  const rawMaxStack: unknown = parsed?.error_dialog_max_stack;
  if (rawMaxStack !== undefined && (typeof rawMaxStack !== 'number' || !Number.isFinite(rawMaxStack)))
    throw new Error('invalid error dialog policy');
  const maxStack = rawMaxStack === undefined ? 4 : Math.max(1, Math.min(16, Math.trunc(rawMaxStack)));
  if (dialogEntries.length > maxStack) return { kind: 'blocked' } as const;
  const allowed = rules.filter((rule): rule is { title: string; button: string } =>
    rule && typeof rule.title === 'string' && rule.title.trim().length > 0 &&
    typeof rule.button === 'string' && rule.button.trim().length > 0);
  // Inspect only the topmost modal in stack order (explicit zIndex ascending, tie-break by paint order).
  const orderedDialogs = [...dialogEntries].sort((a, b) => layerOf(a.region) - layerOf(b.region) || a.order - b.order);
  const topEntry = orderedDialogs.at(-1)!;
  const dialog = topEntry.region;
  if (dialog.app !== undefined && dialog.app !== frame.app) return { kind: 'blocked' } as const;
  if (frame.windowId !== undefined && dialog.windowId !== undefined && dialog.windowId !== frame.windowId)
    return { kind: 'blocked' } as const;
  const rule = allowed.find(r => r.title === dialog.name);
  if (!rule) return { kind: 'blocked' } as const;
  const [left, top, right, bottom] = dialog.rect;
  if (!validRect(dialog.rect, 0, 0, frame.width, frame.height)) return { kind: 'blocked' } as const;
  const controls = dialogEntries.length === 1
    ? frame.regions.filter(region => region !== dialog)
    : indexed.filter(({ region, order }) => {
      if (region.role === 'dialog') return false;
      if (!validRect(region.rect, left, top, right, bottom)) return false;
      if (dialog.windowId !== undefined && region.windowId !== undefined && region.windowId !== dialog.windowId)
        return false;
      const layerDifference = layerOf(region) - layerOf(dialog);
      return layerDifference > 0 || (layerDifference === 0 && order > topEntry.order);
    }).map(({ region }) => region);
  // A single affirmative acknowledgement only: no prompt, second button, or unrelated control.
  const button = controls[0];
  if (controls.length !== 1 || button?.role !== 'button' || button.name !== rule.button)
    return { kind: 'blocked' } as const;
  if (!validRect(button.rect, left, top, right, bottom)) return { kind: 'blocked' } as const;
  if (frame.regions.some(r => r !== dialog && r !== button &&
    (r.kind === 'vault' || r.role?.toLowerCase() === 'password') && rectsOverlap(r.rect, button.rect)))
    return { kind: 'blocked' } as const;
  const [x0, y0, x1, y1] = button.rect;
  return { kind: 'dismiss', title: rule.title, x: (x0 + x1) / 2, y: (y0 + y1) / 2 } as const;
}
