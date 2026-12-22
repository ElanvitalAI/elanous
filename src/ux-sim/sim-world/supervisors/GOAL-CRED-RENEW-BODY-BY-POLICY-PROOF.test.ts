import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveRenewalBody } from './GOAL-CRED-RENEW-BODY-BY-POLICY-PROOF.js';

test('policy reordering changes the live renewal body; unavailable bodies hand off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'renew-body-proof-'));
  try { await proveRenewalBody(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
