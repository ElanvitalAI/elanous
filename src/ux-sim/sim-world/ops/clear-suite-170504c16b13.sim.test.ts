import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './clear-suite-170504c16b13.js';
import type { SimWorldScenarioContext } from '../types.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('CLEAR-SUITE-170504C16B13 sim-world conformance', () => {
  for (const scenario of simWorldScenarios) {
    test(scenario.title, async () => {
      const universeRoot = mkdtempSync(join(tmpdir(), 'clear-suite-170504c16b13-'));
      temps.push(universeRoot);
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    }, 60_000);
  }
});
