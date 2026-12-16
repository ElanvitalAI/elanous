import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-ask-about-selection.js';

test('registered scene exercises real page-menu action and stale guard', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/browser-ask-about-selection.yaml'), 'utf8')).toContain('id: BROWSER-ASK-ABOUT-SELECTION');
  const home = mkdtempSync(join(tmpdir(), 'browser-ask-selection-'));
  const checks: Array<{name: string; pass: boolean}> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: {name: string; pass: boolean}) => checks.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(checks).toEqual([
      { name: 'ask item exists', pass: true },
      { name: 'selection reaches composer script, preferred over link', pass: true },
      { name: 'chip metadata contains only origin, never URL secrets', pass: true },
      { name: 'empty selection falls back to link', pass: true },
      { name: 'stale menu after navigation cannot write', pass: true },
      { name: 'long selection is bounded', pass: true },
      { name: 'password field selection is not sent', pass: true },
      { name: 'no chat: one chip attempt, no text append', pass: true },
      { name: 'cross-origin frame selection is refused', pass: true },
      { name: 'changed selection cannot send the old snapshot', pass: true },
      { name: 'navigation during the guard cancels the chip', pass: true },
      { name: 'same-url reload invalidates the menu', pass: true },
    ]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
