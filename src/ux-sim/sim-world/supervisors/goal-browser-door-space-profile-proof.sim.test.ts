import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-browser-door-space-profile-proof.js';
import { simWorldScenarios as existingDoor } from '../desktop/desktop-browser-agent-door.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scenario of [...simWorldScenarios, ...existingDoor]) {
  test(scenario.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'browser-door-proof-'));
    try {
      const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      const result = await scenario.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}

test('routing selectors refuse unrelated browser commands', async () => {
  const program = new Command().exitOverride().configureOutput({ writeErr() {} });
  const browser = program.command('browser');
  registerDesktopVerbs(browser, () => {}, () => {}, {});
  let called = false;
  browser.command('unrelated').action(() => { called = true; });
  await expect(program.parseAsync(['node', 'eln', 'browser', '--space', 'Research', 'unrelated'])).rejects.toThrow('apply only to browser tool verbs');
  expect(called).toBe(false);
});
