import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './child-harness-timeout-salvage.js';

test('SimKit records timeout salvage, supervisor stop and both fault paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'timeout-salvage-'));
  const steps: string[] = [];
  const events: string[] = [];
  const ctx = {
    universeRoot,
    recorder: {
      step: (name: string) => { steps.push(name); },
      event: (name: string) => { events.push(name); },
    },
  } as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(steps).toEqual(['timeout', 'supervisor-stop', 'push-failure', 'read-failure']);
    expect(events.filter(name => name === 'salvage.draft-pr')).toHaveLength(1);
    expect(events.filter(name => name === 'salvage.envelope')).toHaveLength(4);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 15_000);
