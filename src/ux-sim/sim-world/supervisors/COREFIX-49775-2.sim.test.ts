import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './COREFIX-49775-2.js';

test('COREFIX-49775-2: companion recipe CLI gives actionable re-share guidance on unshared, stopped, and mid-step failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corefix-49775-2-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      recorder: { event: (name: string) => events.push(name) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['corefix.49775.2.guidance']);
    const expected = JSON.parse(readFileSync(join(import.meta.dir,
      '../../worlds/expect/supervisors/corefix-49775-2.json'), 'utf8'));
    expect(expected.entries['supervisors/COREFIX-49775-2'].expect).toBe('green');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
