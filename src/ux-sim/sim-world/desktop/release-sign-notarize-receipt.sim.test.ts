import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './release-sign-notarize-receipt.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('desktop/RELEASE-SIGN-NOTARIZE-RECEIPT records verified spctl + stapler receipts and aborts fail-closed on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-release-sign-notarize-'));
  roots.push(root);
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = {
    event(name: string, data: unknown) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({
    world: 'desktop',
    scenarioId: 'RELEASE-SIGN-NOTARIZE-RECEIPT',
    engine: 'legacy',
    seed: 1,
    universeRoot: root,
    random: () => 0,
    device: () => { throw new Error('Unexpected device access'); },
    recorder,
  });
  expect(result).toEqual({ ok: true });
  expect(events.map((e) => e.name)).toContain('release.desktop.live-graph-pass');
  expect(events.map((e) => e.name)).toContain('release.desktop.live-graph-fail');
});
