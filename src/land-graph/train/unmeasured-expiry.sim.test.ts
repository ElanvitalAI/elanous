import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replay } from '../../ux-sim/sim-world/supervisors/heal-fix-unmeasured-train-checks-2612222357.js';

test('queued unmeasured check expires without blocking the next car', async () => {
  const root = mkdtempSync(join(tmpdir(), 'unmeasured-expiry-'));
  try {
    const { events, landed } = await replay(root);
    expect(landed).toEqual([46956]);
    // Source: #53472 requires the initial unmeasured check and a retry after expiry.
    expect(events.filter(e => e.event === 'train.check' && e.verdict === 'unmeasured').length).toBeGreaterThanOrEqual(2);
    const parked = events.find(e => e.event === 'train.parked' && e.pr === 46955)!;
    expect(parked).toMatchObject({ owner: 'GATE-DESK', reasonCode: 'gate-check-queue', until: '2026-12-23T00:03:54.389Z' });
    const wake = events.find(e => e.event === 'train.unpark' && e.why === 'cheap-check wait expired')!;
    expect(Date.parse(String(parked.until)) - Number(parked.time)).toBe(600_000);
    expect(Number(wake.time) - Number(parked.time)).toBe(600_000);
    const retry = events.find(e => e.event === 'train.check' && e.verdict === 'unmeasured' && Number(e.time) >= Number(wake.time));
    expect(retry?.cars).toEqual([46955]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
