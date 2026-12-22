import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStewardPolicy } from '../../../kit/trigger-steward/live.js';
import { parseStewardPolicy } from '../../../kit/trigger-steward/index.js';
import { openTriggerRegistry, listTriggers, registerTrigger } from '../../../loops/trigger-registry.js';
import { driftHealProof } from './GOAL-IMMUNE-TRIGGER-STEWARD-DRIFT-HEAL-PROOF.js';

for (const variant of ['drift', 'disabled', 'owner', 'invalid']) {
  test(`trigger steward real cycle: ${variant}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'steward-heal-'));
    try {
      const r = await driftHealProof(root, variant !== 'disabled', variant);
      expect(r).toMatchObject({ drift: 1, lag: 1, prescribed: true, causeCard: true, repeat: 0, owner: 'SIM-OWNER', stage: 'live' });
      if (variant === 'drift') {
        expect(r).toMatchObject({ updated: true, resolved: 1, cron: '*/30 * * * *', treatments: ['updated'] });
      } else {
        expect(r.updated).toBe(false);
        expect(r.resolved).toBe(0);
        expect(r.treatments).toEqual(variant === 'disabled' ? [] : ['handoff']);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('a stale treatment cannot overwrite a concurrent registry update', async () => {
  const root = mkdtempSync(join(tmpdir(), 'steward-cas-'));
  try {
    await driftHealProof(root);
    const db = openTriggerRegistry(join(root, 'state'));
    try {
      const row = listTriggers(db)[0]!;
      expect(() => registerTrigger(db, { ...row, cron: '*/10 * * * *' },
        { update: true, expectedLiveSha: 'obsolete-observation' })).toThrow('changed since drift observation');
      expect(listTriggers(db)[0]!.declSha).toBe(row.declSha);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repair budget is policy-owned and clamped on read', () => {
  expect(loadStewardPolicy().repairMaxPerCycle).toBe(1);
  expect(parseStewardPolicy('schema: 1\nprescriptions: { repair_max_per_cycle: 1000 }').repairMaxPerCycle).toBe(8);
  expect(parseStewardPolicy('schema: 1\nprescriptions: { repair_max_per_cycle: -1 }').repairMaxPerCycle).toBe(0);
});
