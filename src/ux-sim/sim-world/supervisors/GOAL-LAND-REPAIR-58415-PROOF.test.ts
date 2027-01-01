import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../fleet/github-calling-tests-zero.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fleet scene executes the release check and all five main checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-58415-proof-'));
  const events: Array<{ name: string; status: unknown }> = [];
  try {
    const ctx = {
      universeRoot,
      recorder: { event: (name: string, data?: { status?: unknown }) => events.push({ name, status: data?.status }) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { name: 'repair-event-offline-test', status: 0 },
      { name: 'tdd-ledger-offline-test', status: 0 },
      { name: 'prior-draft-offline-test', status: 0 },
      { name: 'preflight-ledger-offline-test', status: 0 },
      { name: 'failure-notify-offline-test', status: 0 },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('fleet proof can be repeated in the same universe without losing checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-58415-repeat-'));
  const events: Array<{ name: string; status: unknown }> = [];
  try {
    const ctx = {
      universeRoot,
      recorder: { event: (name: string, data?: { status?: unknown }) => events.push({ name, status: data?.status }) },
    } as unknown as SimWorldScenarioContext;
    for (let run = 0; run < 2; run++) {
      events.length = 0;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events).toEqual([
        { name: 'repair-event-offline-test', status: 0 },
        { name: 'tdd-ledger-offline-test', status: 0 },
        { name: 'prior-draft-offline-test', status: 0 },
        { name: 'preflight-ledger-offline-test', status: 0 },
        { name: 'failure-notify-offline-test', status: 0 },
      ]);
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
