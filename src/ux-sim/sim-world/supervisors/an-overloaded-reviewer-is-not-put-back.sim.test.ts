import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './an-overloaded-reviewer-is-not-put-back.js';

test('review loop passes same-head overloads to the product placement door', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overloaded-reviewer-scene-'));
  try {
    const events: string[] = [];
    const context = { universeRoot: root, world: 'supervisors', seed: 1, engine: 'legacy',
      recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toContain('review.overload-placement');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
