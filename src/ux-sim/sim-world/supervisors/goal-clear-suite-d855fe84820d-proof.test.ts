import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-clear-suite-d855fe84820d-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('CLEAR-SUITE partial proof exercises the isolated scenario', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'clear-suite-proof-'));
  const events: Array<{ name: string; payload: unknown }> = [];
  try {
    const recorder = { event(name: string, payload: unknown) { events.push({ name, payload }); } };
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'clear-suite.dr', payload: {
      bake: 'passed', docsLint: 'passed', archive: 'passed', replMail: 'passed',
      gcDiscovery: 'passed', unreadMirror: 'rejected',
      scope: 'DR, docs lint, archive, REPL mail and GC discovery subset only',
    } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 360_000);
