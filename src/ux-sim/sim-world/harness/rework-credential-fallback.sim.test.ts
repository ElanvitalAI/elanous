import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './rework-credential-fallback.js';

test('missing Codex credentials route test-universe rework through ACP', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rework-acp-sim-'));
  const events: string[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (name: string) => events.push(name) },
    } as unknown as Parameters<(typeof simWorldScenarios)[number]['run']>[0]);
    expect(outcome).toEqual(expect.objectContaining({ ok: true }));
    expect(events[0]).toBe('implementation-dispatched');
    const credentialFailure = events.indexOf('judge-credentials-unavailable');
    const acpAnswer = events.indexOf('acp-answered');
    expect(events.indexOf('implementation-dispatched')).toBeLessThan(credentialFailure);
    expect(acpAnswer).toBeGreaterThan(credentialFailure);
    expect(events.lastIndexOf('implementation-dispatched')).toBeGreaterThan(acpAnswer);
  } finally {
    rmSync(universeRoot, { force: true, recursive: true });
  }
});
