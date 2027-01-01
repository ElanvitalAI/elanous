import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './what-starts-with-the-pc.js';
type SimWorldContext = Parameters<(typeof simWorldScenarios)[number]['run']>[0];

test('startup inventory is exercised before the unfinished switch is reported', async () => {
  const root = mkdtempSync(join(tmpdir(), 'startup-inventory-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(events).toEqual(['startup.partial-list']);
    expect(result).toEqual({ ok: false, diff: 'Expected confirmed disable and re-enable with restored bytes; observed switching is not implemented.' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: .rules/30-harness/testing-gates.md
}, 30_000);
