import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardianRenewalProof } from './GOAL-CRED-RENEW-GUARDIAN-CALLER-PROOF.js';

for (const mutation of [false, true]) test(`guardian seven-day renewal; caller disabled=${mutation}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-renewal-'));
  try {
    const result = await guardianRenewalProof(root, mutation);
    if (mutation) {
      expect(result.ok).toBe(false);
      expect(result.seen.calls).toEqual([]);
      expect(result.seen.outcomes).toEqual([]);
    } else expect(result.seen).toEqual(result.want);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
