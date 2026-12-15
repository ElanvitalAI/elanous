import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './UX-MAIL-379332.js';

test('mail 379332 runs the registered desktop selection boundary', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ux-mail-379332-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (name: string, data: any) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.name === 'supervisors.mail-boundary')?.data).toEqual({ message: 379332, scene: 'desktop/BROWSER-ASK-ABOUT-SELECTION' });
    expect(events.filter(e => e.name === 'desktop.check').map(e => e.data.pass)).toEqual([true, true, true, true]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
