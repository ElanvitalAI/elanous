import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './UX-MAIL-379332.js';

test('mail 379332 runs the registered desktop selection boundary', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ux-mail-379332-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.name === 'supervisors.mail-boundary')?.data).toEqual({ message: 379332, scene: 'desktop/BROWSER-ASK-ABOUT-SELECTION' });
    const checks = events.filter(e => e.name === 'desktop.check').map(e => e.data);
    // #46770 extends this boundary with privacy and stale-selection guards.
    // Keep every named obligation, while allowing additional checks to extend the scene.
    for (const name of [
      'ask item exists',
      'selection reaches composer script, preferred over link',
      'chip metadata contains only origin, never URL secrets',
      'empty selection falls back to link',
      'stale menu after navigation cannot write',
      'long selection is bounded',
      'password field selection is not sent',
      'no chat: one chip attempt, no text append',
      'cross-origin frame selection is refused',
      'changed selection cannot send the old snapshot',
      'navigation during the guard cancels the chip',
      'same-url reload invalidates the menu',
    ]) expect(checks).toContainEqual({ name, pass: true });
    for (const check of checks) expect(check).toMatchObject({ pass: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
