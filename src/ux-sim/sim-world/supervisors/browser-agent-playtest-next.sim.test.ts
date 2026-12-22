import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-agent-playtest-next.js';
import expectations from '../../worlds/expect/supervisors/browser-agent-playtest-next.json';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'playtest-next-'));
  try {
    expect(expectations.entries[`supervisors/${scene.id}` as keyof typeof expectations.entries].expect).toBe('green');
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
