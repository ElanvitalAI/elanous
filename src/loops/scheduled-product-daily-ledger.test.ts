import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openScheduledDailyLedger, scheduledDailyCostLedger } from './scheduled-product-daily-ledger.js';
import type { CostLedger, CostReceipt } from '../kit/provider-pick/resolve.js';

test('shared reservations survive reopen, preserve unknown costs, and follow the local day', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daily-cost-'));
  let date = new Date(2026, 0, 1, 23, 59);
  const episode: CostLedger = { reserve: async () => {}, finish: async () => {} };
  const ledger = scheduledDailyCostLedger(episode, dir, () => date, () => 1);
  const row = (callId: string, estimate: number) => ({ callId, estimate } as CostReceipt);
  try {
    await ledger.reserve(row('one', 0.6));
    await ledger.finish('one', null, '');
    await expect(ledger.reserve(row('two', 0.5))).rejects.toThrow();
    let daily = openScheduledDailyLedger(dir, () => date);
    expect(daily.spent()).toBe(0.6); daily.close();
    date = new Date(2026, 0, 2, 0, 1);
    await ledger.reserve(row('three', 0.5));
    await ledger.finish('three', 0.2, 'clip');
    daily = openScheduledDailyLedger(dir, () => date);
    expect(daily.spent()).toBe(0.2); daily.close();
    date = new Date(2026, 0, 1, 23, 59);
    daily = openScheduledDailyLedger(dir, () => date);
    expect(daily.spent()).toBe(0.6); daily.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('damaged shared record and missing authorization refuse the adapter reservation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daily-corrupt-'));
  let called = 0;
  const episode: CostLedger = { reserve: async () => { called++; }, finish: async () => {} };
  try {
    const row = { callId: 'one', estimate: 0.1 } as CostReceipt;
    await expect(scheduledDailyCostLedger(episode, dir, () => new Date(), () => undefined).reserve(row)).rejects.toThrow();
    writeFileSync(join(dir, 'scheduled-product-daily.sqlite'), 'broken');
    await expect(scheduledDailyCostLedger(episode, dir, () => new Date(), () => 1).reserve(row)).rejects.toThrow();
    expect(called).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
