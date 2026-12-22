import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RUN-TO-MOTION-PROOF.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('one browser session yields one redacted motion file', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-run-to-motion-'));
  dirs.push(universeRoot);
  const events: string[] = [];
  const ctx = {
    universeRoot,
    recorder: { event: (name: string) => { events.push(name); } },
  } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['motion']);
}, 240_000);
