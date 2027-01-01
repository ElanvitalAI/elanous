import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './terminal-new-shell-takes-keys-rest-remaining.js';

test('selected shell preserves split focus and keyboard execution scenes', async () => {
  const universeRoot = await mkdtemp(join(tmpdir(), 'terminal-keys-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      seed: 17, universeRoot,
      recorder: { event: (name: string) => events.push(name) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.filter((name) => name === 'desktop.terminal-selected-focus')).toHaveLength(4);
    expect(events).toContain('desktop.new-shell.keyboard');
  } finally {
    await rm(universeRoot, { recursive: true, force: true });
  }
}, 120000);
