import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createScreenEntryService } from './screen-entry.js';

test('a file created after the guest approval prevents guest dispatch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guest-approval-file-'));
  let runs = 0;
  try {
    const service = createScreenEntryService({ platform: () => 'darwin', stateRoot: () => root,
      askModel: async () => JSON.stringify({ rows: [['Item', 'Total'], ['Apples', '12']] }),
      guest: { worker: { start: async (kind: string) => {
        if (kind === 'prepare') return { ok: true, value: { ok: true, vm: 'vm', name: 'Work PC' } };
        runs++; return { ok: false, message: 'unexpected' };
      } } as never },
    });
    const ctx = { sessionId: 'one', isLocalDesktop: true, isOperator: true };
    const params = { app: 'Excel', say: 'on the virtual PC, write Item Total Apples 12 as a table and save C:\\work\\sales.xlsx' };
    const ready = await service.prepare(ctx, params);
    if (!ready.ok) throw Error(ready.message);
    mkdirSync(dirname(ready.file), { recursive: true });
    writeFileSync(ready.file, 'another file');
    const result = await service.run(ctx, { ...params, approvalId: ready.approvalId, planHash: ready.planHash, rows: ready.cells.rows });
    expect(result).toEqual({ ok: false, reason: 'file_exists', message: 'The output file now exists. Ask again with another file name.' });
    expect(runs).toBe(0);
    expect(readFileSync(ready.file, 'utf8')).toBe('another file');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
