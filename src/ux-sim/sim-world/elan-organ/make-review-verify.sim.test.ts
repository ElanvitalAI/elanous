import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMakeReviewVerify } from './make-review-verify.js';

test('HETERO-M2-BODY-ADAPTER-5 exercises the review retry and focused-test graph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'make-review-verify-'));
  try {
    expect(await runMakeReviewVerify(root, () => {})).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
