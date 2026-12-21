import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './project-chat-delayed-tasks.js';

for (const scenario of simWorldScenarios) {
  test(`${scenario.id}: ${scenario.title}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'project-delayed-'));
    const events: Array<{ name: string; data: { name: string; ok: boolean; detail?: unknown } }> = [];
    try {
      const outcome = await scenario.run({ universeRoot, recorder: { event: (name: string, data: never) => events.push({ name, data }) } } as never);
      expect({ outcome, failed: events.filter((e) => !e.data.ok).map((e) => e.data) }).toEqual({ outcome: { ok: true }, failed: [] });
      expect(events.length).toBeGreaterThanOrEqual(12);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
