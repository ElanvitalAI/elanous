import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RUN-TO-MOTION-PROOF.js';

test('one browser session yields one redacted motion file', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-run-to-motion-'));
  const events: string[] = [];
  const ctx = {
    universeRoot,
    recorder: { event: (name: string) => { events.push(name); } },
  } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['motion']);
});
