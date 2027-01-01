import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './directive-breach-op-5f72fd7c.js';
type SimWorldContext = Parameters<(typeof simWorldScenarios)[number]['run']>[0];

test('absorbed inactive PR backlog is triaged before OP directive patrol', async () => {
  const root = mkdtempSync(join(tmpdir(), 'directive-5096-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toMatchObject({ ok: true });
    expect(events).toContainEqual({ kind: 'directive:5096:before', data: { inactive: 86, breaches: 1 } });
    expect(events).toContainEqual({ kind: 'directive:5096', data: { inactive: 0, returned: 0, breaches: 0 } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
