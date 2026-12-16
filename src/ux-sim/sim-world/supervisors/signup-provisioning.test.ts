import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSignupProvisioning } from './signup-provisioning.js';

for (const seed of [1, 2, 3]) { // SIGNUP-PROVISIONING contract proof_budget
  test(`SIGNUP-PROVISIONING isolated member store, seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'signup-provisioning-'));
    try {
      expect(await runSignupProvisioning(root, seed)).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
