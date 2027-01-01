import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { correctionReceipt } from './land-64877-correction-failure.js';

test('correction receipt turns red when its active run state is removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'correction-failure-'));
  try {
    expect(await correctionReceipt(join(root, 'healthy'))).toEqual({ ok: true });
    const broken = await correctionReceipt(join(root, 'removed'), true);
    expect(broken.ok).toBe(false);
    if (!('diff' in broken)) throw new Error('removed run state was accepted');
    expect(broken.diff).toContain('run was removed or unreadable');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: 내부 문서 `SIMKIT`
}, 120_000);
