import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FLEET-REPAIR-NO-COMMIT-PROOF.js';

test('fleet repair runs the selected brain, handles an empty index and refuses closed PRs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-repair-proof-'));
  try {
    const events = new Map<string, unknown>();
    const ctx = { universeRoot, recorder: {
      event(kind: string, data: unknown) { events.set(kind, data); },
    } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('fleet.boot')).toMatchObject({
      agy: { provider: 'acp:agy', reply: 'one two three' },
      test: { provider: 'test-fake-llm' }, sim: { provider: 'test-fake-llm' },
    });
    expect(events.get('fleet.unchanged')).toMatchObject({
      status: 'unchanged', stage: 'worktree-completed', unchanged: true, delivered: true,
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
