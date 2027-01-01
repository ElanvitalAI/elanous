import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PROMISE-KEPT-SERVICE-VERSION-DRIFT-METRIC.js';

test('promise-kept scene proves the shipped metric for seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), `promise-version-drift-${seed}-`));
    try {
      const events: unknown[] = [];
      const ctx = {
        universeRoot: root,
        seed,
        engine: 'legacy',
        recorder: { event: (_kind: string, data: unknown) => events.push(data) },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events[0])).toContain('version drift 1');
      expect(JSON.stringify(events[0])).toContain('version drift 0');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
