// 출처: PLACE-SPENDS-ITS-TIME-ON-PLACING (12-28): a round of 90 s spent 60 to 80 s on writing start commits and sending saved work.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeRound } from './PLACE-SPENDS-ITS-TIME-ON-PLACING.js';

test('slow trees and slow transfers do not hold the round, and a failed check still stops its goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'place-fast-'));
  try {
    const r = await placeRound(root);
    expect(r.started.map(s => s.goal).sort()).toEqual(r.good);
    expect(r.started.every(s => s.workThere)).toBe(true);
    expect(r.bad.why).toContain('scene must import a targeted entry point');
    expect(r.started.map(s => s.goal)).not.toContain(r.bad.id);   // its place is given back: PREPARED-AFTER-THE-PLACE-IS-TAKEN
    expect([r.lost.status, r.lostSaved]).toEqual(['verified', true]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
