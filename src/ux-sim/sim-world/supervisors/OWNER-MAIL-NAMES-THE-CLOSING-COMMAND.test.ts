import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ownerMailClosingCases } from './OWNER-MAIL-NAMES-THE-CLOSING-COMMAND.js';
import { closeFailure, failures, submitFailure } from '../../../kit/failure-inbox/index.js';

test('owner request and closure preserve the handed-over owner after registry changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'owner-mail-'));
  try {
    const result = await ownerMailClosingCases(root);
    expect(result.routed).toEqual([{ owner: 'OWNER-ORIGINAL', status: 'routed' }, { owner: 'OWNER-ORIGINAL', status: 'routed' }]);
    expect(result.body).toContain(result.command);
    expect(result.closed).toEqual([
      { owner: 'OWNER-ORIGINAL', status: 'closed', proof: 'PR merged #123' },
      { owner: 'OWNER-ORIGINAL', status: 'closed', proof: 'PR merged #123' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('missing receipt does not close a loop failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'owner-mail-missing-'));
  try {
    const row = await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-missing' }, root, 1);
    await expect(closeFailure(row.id, `test green ${join(root, 'missing')}`, root, 2)).rejects.toThrow('Unreadable test receipt');
    expect(failures(root).find(r => r.id === row.id)?.closed).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
