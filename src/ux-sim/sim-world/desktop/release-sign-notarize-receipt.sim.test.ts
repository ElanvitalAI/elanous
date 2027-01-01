import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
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
    readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    recorder,
  });
  expect(result).toEqual({ ok: true });

  const passEvent = events.find((event) => event.name === 'release.desktop.live-graph-pass');
  expect(passEvent).toBeDefined();
  const pass = passEvent!.data as {
    dmgReceiptRow?: { spctl?: { source?: string; accepted?: boolean }; staplerValidate?: { exitCode?: number } };
    runLedgerCount?: number;
    spctlIndex?: number;
    ghCreateIndex?: number;
  };
  expect(pass.dmgReceiptRow).toMatchObject({
    spctl: { accepted: true, source: 'Notarized Developer ID' },
    staplerValidate: { exitCode: 0 },
  });
  expect(pass.runLedgerCount).toBe(1);
  // source: #59996 — array index 0 is the first valid call; -1 means the call is absent.
  expect(pass.spctlIndex).toBeGreaterThanOrEqual(0);
  expect(pass.ghCreateIndex).toBeGreaterThan(pass.spctlIndex!);

  const failEvent = events.find((event) => event.name === 'release.desktop.live-graph-fail');
  expect(failEvent).toBeDefined();
  const failure = failEvent!.data as { hardStopStep?: string; failCalls?: string[] };
  expect(failure.hardStopStep).toBe('publish');
  expect(failure.failCalls).not.toContain('git push origin');
  expect(failure.failCalls).not.toContain('gh release create');
});
