import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-project-new-terminal.js';

test('DESKTOP-PROJECT-NEW-TERMINAL: a project row adds one picker pane to that project · limit and empty untouched', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'project-new-terminal-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'desktop.project-new-terminal.check').length).toBe(4);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
