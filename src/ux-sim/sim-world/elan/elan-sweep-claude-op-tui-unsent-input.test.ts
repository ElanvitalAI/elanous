import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './elan-sweep-claude-op-tui-unsent-input.js';
import type { SimWorldScenarioContext } from '../types.js';

test('a queued submission leaves no duplicate draft in the composer or patrol ledger', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tui-unsent-scene-'));
  try {
    const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
    const ctx = {
      universeRoot: root,
      recorder: { event: (kind: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events.find(event => event.kind === 'recurrence')?.data).toMatchObject({ submissionMeasured: true, composer: '❯ ' });
    expect(events.find(event => event.kind === 'patrol')?.data?.rows).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000); // source: src/tui/entry-queue-wake.test.ts
