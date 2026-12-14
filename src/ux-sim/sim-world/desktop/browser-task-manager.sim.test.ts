import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-task-manager.js';

test('registered task manager scene checks real pane against fake Electron', async () => {
  const root = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/browser-task-manager.yaml'), 'utf8')).toContain('id: BROWSER-TASK-MANAGER');
  const home = mkdtempSync(join(tmpdir(), 'browser-task-manager-'));
  const checks: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: home, recorder: { event: (_: string, data: { name: string }) => checks.push(data.name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(checks).toEqual(['tab strip policy limit dots', 'actual tab rows', 'shared renderer measurement', 'end closes the selected tab']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
